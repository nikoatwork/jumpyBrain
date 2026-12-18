import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { listSameTitlePageGroups, mergeSameTitlePages } from "../dist/app/page-merge/index.js";
import { planPageMerge } from "../dist/core/writing/index.js";
import { rewriteCanonicalLinkDestinations, resolveCanonicalMemoryDocumentByTitle } from "../dist/core/canonical/index.js";
import { parseFrontmatter } from "../dist/core/frontmatter.js";
import { rememberMemory } from "../dist/app/writing/local-writer.js";
import { writeServerMemoryWithIdempotency } from "../dist/app/server-memory/index.js";
import { routeRequest } from "../dist/adapters/http-server/routes.js";
import { HTTP_MEMORY_ROUTES } from "../dist/adapters/http-protocol.js";
import { callBackend, backendCallMutates } from "../dist/app/backend-rpc.js";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";

const id = (n) => `mem_70000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-page-merge-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function page(root, file, fields, body = "") {
  const absolute = path.join(root, file);
  await mkdir(path.dirname(absolute), { recursive: true });
  const header = Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join("\n");
  await writeFile(absolute, `---\n${header}\n---\n${body}`);
}
const read = (root, file) => readFile(path.join(root, file), "utf8");
async function exists(root, file) { try { await read(root, file); return true; } catch { return false; } }
async function trashFiles(root) {
  const found = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const next = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(next); else found.push(path.relative(root, next));
    }
  }
  await walk(path.join(root, ".trash"));
  return found.sort();
}

async function entrepreneurBrain(root) {
  await page(root, "pages/entrepreneur.md", { id: id(1), title: "Entrepreneur", type: "page", created_at: "2026-01-02T10:00:00.000Z", tags: ["people"], aliases: ["founder"] }, "Started companies.\n");
  await page(root, "notes/meetings/entrepreneur.md", { id: id(2), title: "entrepreneur", type: "note", created_at: "2026-03-01T10:00:00.000Z", tags: ["people", "meeting"], related: id(9), source: "agent" },
    "# entrepreneur\n\nMet at the [fair](../../pages/fair.md) and ![logo](logo.png).\n");
  await page(root, "notes/empty.md", { id: id(3), title: "ENTREPRENEUR ", type: "note" }, "");
  await page(root, "pages/fair.md", { id: id(4), title: "Fair", type: "page" }, "Saw [[Entrepreneur]], [[notes/meetings/entrepreneur]], [the note](../notes/meetings/entrepreneur.md#intro) and [[mem_70000000-0000-4000-8000-000000000003|empty]].\n\n```\n[[notes/meetings/entrepreneur]]\n```\n");
  await page(root, "decisions/hire.md", { id: id(5), title: "Hire", type: "decision", supersedes: [id(2), id(8)] }, "Plain.\n");
}

test("planner keeps every body and unions frontmatter; oldest page survives", () => {
  const plan = planPageMerge([
    { id: id(2), file: "notes/b.md", content: `---\nid: "${id(2)}"\ntitle: "x"\ncreated_at: "2026-02-01"\ntags: ["b"]\nextra: "kept"\n---\nSecond body\n` },
    { id: id(1), file: "pages/a.md", content: `---\nid: "${id(1)}"\ntitle: "X"\ncreated_at: "2026-01-01"\ntags: ["a"]\n---\nFirst body\n` },
    { id: id(3), file: "notes/c.md", content: `---\nid: "${id(3)}"\ntitle: "X"\n---\nFirst body\n` },
  ], "x");
  assert.equal(plan.survivor.id, id(1));
  assert.equal(plan.title, "X");
  assert.deepEqual(plan.removed.map((item) => item.id), [id(2), id(3)], "undated pages sort last");
  const parsed = parseFrontmatter(plan.content);
  assert.deepEqual(parsed.frontmatter.tags, ["a", "b"]);
  assert.equal(parsed.frontmatter.extra, "kept");
  assert.equal(parsed.frontmatter.id, id(1));
  assert.equal(parsed.body.trim(), "First body\n\n---\n\nSecond body", "a body already contained is not repeated");
});

test("link rewriting leaves fenced code, labels and fragments intact", () => {
  const body = "a [[x|label]] b [t](../x.md#h \"title\") c ![i](x.png)\n```\n[[x]]\n```\n[ref]: ../x.md\n";
  const out = rewriteCanonicalLinkDestinations(body, (link) => link.target.includes("x") && !link.embed ? (link.kind === "wiki-link" ? "Y" : "../y.md#h") : undefined);
  assert.equal(out, "a [[Y|label]] b [t](../y.md#h \"title\") c ![i](x.png)\n```\n[[x]]\n```\n[ref]: ../y.md#h\n");
});

test("merge combines same-title pages, redirects path links and keeps removed files in .trash", async (t) => {
  const root = await fixture(t);
  await entrepreneurBrain(root);
  assert.deepEqual((await resolveCanonicalMemoryDocumentByTitle(root, "entrepreneur")).status, "ambiguous");
  const groups = await listSameTitlePageGroups(root);
  assert.deepEqual(groups.groups.map((group) => [group.title, group.pages.map((p) => p.file)]),
    [["Entrepreneur", ["pages/entrepreneur.md", "notes/meetings/entrepreneur.md", "notes/empty.md"]]]);

  const before = await read(root, "pages/fair.md");
  const preview = await mergeSameTitlePages(root, { title: "entrepreneur" });
  assert.equal(preview.status, "preview");
  assert.equal(preview.id, id(1));
  assert.deepEqual(preview.redirected.sort(), ["decisions/hire.md", "pages/fair.md"]);
  assert.equal(await read(root, "pages/fair.md"), before, "preview writes nothing");

  const settled = [];
  const result = await mergeSameTitlePages(root, { title: "entrepreneur", apply: true, now: () => new Date("2026-12-18T09:00:00.000Z"),
    actor: { kind: "human", name: "Tester" }, beforeDocumentWrite: async (documentId) => { settled.push(documentId); } });
  assert.equal(result.status, "merged");
  assert.equal(result.file, "pages/entrepreneur.md");
  assert.deepEqual(result.removed.map((item) => item.retainedAs), [
    ".trash/merged-pages/2026-12-18T09-00-00-000Z/notes/meetings/entrepreneur.md",
    ".trash/merged-pages/2026-12-18T09-00-00-000Z/notes/empty.md",
  ]);
  assert.ok([id(1), id(2), id(3), id(4), id(5)].every((value) => settled.includes(value)), "every rewritten or retired page is settled first");

  const merged = parseFrontmatter(await read(root, "pages/entrepreneur.md"));
  assert.equal(merged.frontmatter.title, "Entrepreneur");
  assert.equal(merged.frontmatter.id, id(1));
  assert.equal(merged.frontmatter.type, "page");
  assert.deepEqual(merged.frontmatter.tags, ["people", "meeting"]);
  assert.deepEqual(merged.frontmatter.aliases, ["founder"]);
  assert.equal(merged.frontmatter.related, id(9), "keys only another page had are copied");
  assert.equal(merged.frontmatter.source, undefined, "a removed page's own protected metadata is not copied");
  assert.equal(merged.frontmatter.last_editor_name, "Tester");
  assert.equal(merged.body.trim(), "Started companies.\n\n---\n\nMet at the [fair](fair.md) and ![logo](../notes/meetings/logo.png).",
    "the repeated title heading is dropped and relative links are rebased to the survivor's folder");

  assert.equal(await exists(root, "notes/meetings/entrepreneur.md"), false);
  assert.equal(await exists(root, "notes/empty.md"), false);
  assert.deepEqual(await trashFiles(root), [".trash/merged-pages/2026-12-18T09-00-00-000Z/notes/empty.md", ".trash/merged-pages/2026-12-18T09-00-00-000Z/notes/meetings/entrepreneur.md"]);
  assert.match(await read(root, ".trash/merged-pages/2026-12-18T09-00-00-000Z/notes/meetings/entrepreneur.md"), /Met at the \[fair\]\(\.\.\/\.\.\/pages\/fair\.md\)/, "retired bytes are exact");

  const fair = parseFrontmatter(await read(root, "pages/fair.md")).body;
  assert.equal(fair, "Saw [[Entrepreneur]], [[Entrepreneur]], [the note](entrepreneur.md#intro) and [[Entrepreneur|empty]].\n\n```\n[[notes/meetings/entrepreneur]]\n```\n");
  assert.deepEqual(parseFrontmatter(await read(root, "decisions/hire.md")).frontmatter.supersedes, [id(1), id(8)]);
  assert.deepEqual(await resolveCanonicalMemoryDocumentByTitle(root, "entrepreneur"), { status: "found", id: id(1) });
  assert.deepEqual((await listSameTitlePageGroups(root)).groups, []);
});

test("a renamed page joins the group; the survivor can take the existing title", async (t) => {
  const root = await fixture(t);
  await page(root, "notes/founder.md", { id: id(1), title: "Founder notes", type: "note", created_at: "2025-01-01T00:00:00.000Z" }, "Older notes.\n");
  await page(root, "pages/entrepreneur.md", { id: id(2), title: "Entrepreneur", type: "page", created_at: "2026-01-01T00:00:00.000Z" }, "Newer page.\n");
  const result = await mergeSameTitlePages(root, { title: "entrepreneur", include: [id(1)], apply: true });
  assert.equal(result.status, "merged");
  assert.equal(result.id, id(1), "the oldest page survives even when it is the one being renamed");
  const merged = parseFrontmatter(await read(root, "notes/founder.md"));
  assert.equal(merged.frontmatter.title, "Entrepreneur", "the existing page's title is kept");
  assert.equal(merged.body.trim(), "Older notes.\n\n---\n\nNewer page.");
  assert.equal(await exists(root, "pages/entrepreneur.md"), false);
});

test("merge refuses ID-less duplicates", async (t) => {
  const root = await fixture(t);
  await page(root, "pages/a.md", { id: id(1), title: "Topic", created_at: "2026-01-01" }, "A\n");
  await page(root, "pages/b.md", { title: "Topic" }, "B\n");
  assert.deepEqual(await mergeSameTitlePages(root, { title: "Topic", apply: true }), { status: "unmergeable", title: "Topic", reason: "missing_id", files: ["pages/b.md"] });
  assert.equal(await read(root, "pages/b.md"), `---\ntitle: "Topic"\n---\nB\n`);
});

test("a concurrent edit to a duplicate stops its retirement; nothing is lost and a rerun finishes", async (t) => {
  const root = await fixture(t);
  await page(root, "pages/a.md", { id: id(1), title: "Topic", created_at: "2026-01-01" }, "A\n");
  await page(root, "pages/b.md", { id: id(2), title: "Topic", created_at: "2026-02-01" }, "B\n");
  await page(root, "notes/linker.md", { id: id(3), title: "Linker" }, "See [b](../pages/b.md).\n");
  let redirectCalls = 0;
  await assert.rejects(mergeSameTitlePages(root, { title: "Topic", apply: true, beforeDocumentWrite: async (documentId) => {
    // Settling the linking page happens after the plan was read: an outside writer edits the duplicate.
    if (documentId === id(3) && ++redirectCalls === 1) await writeFile(path.join(root, "pages/b.md"), `---\nid: "${id(2)}"\ntitle: "Topic"\ncreated_at: "2026-02-01"\n---\nB edited\n`);
  } }), (error) => error.code === "precondition_failed");
  assert.match(await read(root, "pages/a.md"), /A\n\n---\n\nB\n/);
  assert.match(await read(root, "pages/b.md"), /B edited/, "the changed duplicate stays in place");
  const rerun = await mergeSameTitlePages(root, { title: "Topic", apply: true });
  assert.equal(rerun.status, "merged");
  assert.equal(parseFrontmatter(await read(root, "pages/a.md")).body.trim(), "A\n\n---\n\nB\n\n---\n\nB edited");
  assert.equal(parseFrontmatter(await read(root, "notes/linker.md")).body.trim(), "See [b](../pages/a.md).");
});

test("a page draft for an existing title extends that page, locally and hosted; other types still create", async (t) => {
  const root = await fixture(t);
  const first = await rememberMemory(root, { type: "page", title: "Entrepreneur", body: "Started companies.", tags: ["people"] });
  const again = await rememberMemory(root, { type: "page", title: "entrepreneur ", body: "# entrepreneur\n\nMet at the fair.", tags: ["met"] });
  assert.equal(again.id, first.id);
  assert.equal(again.addedToExisting, true);
  const page = parseFrontmatter(await read(root, first.file));
  assert.equal(page.body.trim(), "Started companies.\n\n---\n\nMet at the fair.");
  assert.deepEqual(page.frontmatter.tags, ["people", "met"]);
  const repeat = await rememberMemory(root, { type: "page", title: "Entrepreneur", body: "Met at the fair." });
  assert.equal(parseFrontmatter(await read(root, repeat.file)).body.trim(), "Started companies.\n\n---\n\nMet at the fair.", "text already on the page is not added twice");
  const note = await rememberMemory(root, { type: "note", title: "Entrepreneur", body: "A separate note." });
  assert.notEqual(note.id, first.id, "only pages follow one title, one page");

  // Hosted creation, with two existing same-title pages: merged first, then extended.
  const hosted = await fixture(t);
  await page2(hosted);
  const settled = [];
  const written = await writeServerMemoryWithIdempotency({ root: hosted, key: "k1", method: "POST", path: "/memories/all/notes", body: { type: "page", title: "Topic", body: "Third" },
    write: { kind: "note", draft: { type: "page", title: "Topic", body: "Third" } }, beforeDocumentWrite: async (documentId) => { settled.push(documentId); } });
  assert.equal(written.result.addedToExisting, true);
  assert.equal(written.result.mergedPages, 2);
  assert.equal(written.result.id, id(1));
  assert.equal(parseFrontmatter(await read(hosted, "pages/a.md")).body.trim(), "A\n\n---\n\nB\n\n---\n\nThird");
  assert.ok(settled.includes(id(1)) && settled.includes(id(2)));
});
async function page2(root) {
  await page(root, "pages/a.md", { id: id(1), title: "Topic", created_at: "2026-01-01" }, "A\n");
  await page(root, "pages/b.md", { id: id(2), title: "Topic", created_at: "2026-02-01" }, "B\n");
}

test("board cards for a retired page point at the survivor", async (t) => {
  const root = await fixture(t);
  await page2(root);
  await mkdir(path.join(root, "boards"), { recursive: true });
  const board = { schemaVersion: 1, id: "11111111-2222-4333-8444-555555555555", name: "Work", archived: false,
    columns: [{ name: "Now", pages: [id(2)] }, { name: "Next", pages: [id(1)] }, { name: "Later", pages: [] }] };
  await writeFile(path.join(root, "boards", `${board.id}.json`), JSON.stringify(board));
  const result = await mergeSameTitlePages(root, { title: "Topic", apply: true });
  assert.deepEqual(result.boards, ["Work"]);
  const saved = JSON.parse(await read(root, `boards/${board.id}.json`));
  assert.deepEqual(saved.columns.map((column) => column.pages), [[id(1)], [], []], "the survivor keeps its first card only");
});

test("HTTP merge-pages lists, previews and applies through the live-session hooks", async (t) => {
  const root = await fixture(t);
  await page2(root);
  const calls = [];
  const collaboration = {
    async beforeLegacyWrite(documentId) { calls.push(["before", documentId]); },
    async notifyCanonicalWrite(documentId) { calls.push(["notify", documentId ?? "*"]); },
  };
  let writes = 0;
  const server = createServer((request, response) => {
    routeRequest({ request, response, root, apiKeys: ["synthetic-secret"], collaboration,
      logger: { info() {}, warn() {}, error() {} },
      enqueueWrite: (operation) => { writes++; return operation(); },
      indexRunner: { indexNow() {} },
    }).catch(() => { response.statusCode = 599; response.end(); });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}${HTTP_MEMORY_ROUTES.mergePages}`;
  const headers = { Authorization: "Bearer synthetic-secret", "Content-Type": "application/json" };

  const listed = await (await fetch(url, { headers })).json();
  assert.deepEqual(listed.groups.map((group) => group.pages.map((p) => p.file)), [["pages/a.md", "pages/b.md"]]);
  const preview = await (await fetch(url, { method: "POST", headers, body: JSON.stringify({ title: "topic" }) })).json();
  assert.equal(preview.status, "preview");
  assert.equal(writes, 0, "a preview never enters the write queue");
  assert.equal((await fetch(url, { method: "POST", headers, body: JSON.stringify({ title: "topic", path: "x" }) })).status, 400);

  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify({ title: "topic", apply: true, actor: { kind: "human", name: "Ana" } }) });
  const merged = await response.json();
  assert.equal(response.status, 200);
  assert.equal(merged.status, "merged");
  assert.equal(merged.root, undefined, "no server paths in the packet");
  assert.equal(writes, 1);
  assert.deepEqual(calls, [["before", id(1)], ["before", id(2)], ["notify", "*"]]);
  assert.equal(await exists(root, "pages/b.md"), false);

  // A live session with an edit in flight refuses; nothing changes.
  const other = await fixture(t);
  await page2(other);
  collaboration.beforeLegacyWrite = async () => { throw Object.assign(new Error("busy"), { code: "live_edits_pending" }); };
  const refused = await routeRequestOnce(other, collaboration, { title: "Topic", apply: true });
  assert.equal(refused.status, 409);
  assert.equal(await exists(other, "pages/b.md"), true);
});
async function routeRequestOnce(root, collaboration, body) {
  const server = createServer((request, response) => {
    routeRequest({ request, response, root, apiKeys: ["k"], collaboration, logger: { info() {}, warn() {}, error() {} }, enqueueWrite: (operation) => operation(), indexRunner: { indexNow() {} } })
      .catch(() => { response.statusCode = 599; response.end(); });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await fetch(`http://127.0.0.1:${server.address().port}${HTTP_MEMORY_ROUTES.mergePages}`, { method: "POST", headers: { Authorization: "Bearer k", "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } finally { await new Promise((resolve) => server.close(resolve)); }
}

test("the root backend injects the live hook for merges and page creation; JSON cannot supply one", async (t) => {
  const root = await fixture(t);
  await page2(root);
  const settled = [];
  const hook = async (documentId) => { settled.push(documentId); };
  const preview = await callBackend(root, "mergeSameTitlePages", [{ title: "Topic", beforeDocumentWrite: "not a function" }], undefined, undefined, undefined, hook);
  assert.equal(preview.status, "preview");
  const result = await callBackend(root, "mergeSameTitlePages", [{ title: "Topic", apply: true }], undefined, undefined, undefined, hook);
  assert.equal(result.status, "merged");
  assert.deepEqual(settled, [id(1), id(2)]);
  const added = await callBackend(root, "rememberMemory", [{ type: "page", title: "Topic", body: "C" }], undefined, undefined, undefined, hook);
  assert.equal(added.addedToExisting, true);
  assert.deepEqual(settled, [id(1), id(2), id(1)]);
  assert.equal(backendCallMutates("mergeSameTitlePages"), true);
  assert.equal(backendCallMutates("listSameTitlePageGroups"), false);
});

test("CLI merge-pages lists and previews without writing; flags are strict; read-only mode allows only previews", async (t) => {
  const root = await fixture(t);
  await page2(root);
  const cli = (args, env = {}) => spawnSync(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname), "../dist/cli.js"), ...args], { encoding: "utf8", env: { ...process.env, JUMPYBRAIN_MEMORY_ROOT: "", ...env } });
  const listed = cli(["merge-pages", "--root", root, "--json"]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout).groups[0].pages.map((p) => p.file), ["pages/a.md", "pages/b.md"]);
  const human = cli(["merge-pages", "--root", root]);
  assert.match(human.stdout, /Topic \(2 pages\)\n {2}keep {3}pages\/a\.md\n {2}merge  pages\/b\.md/);
  const preview = cli(["merge-pages", "--root", root, "--title", "topic", "--json"], { JUMPYBRAIN_READ_ONLY_COMMANDS: "1" });
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).status, "preview");
  assert.equal(await exists(root, "pages/b.md"), true);
  const blocked = cli(["merge-pages", "--root", root, "--title", "topic", "--apply"], { JUMPYBRAIN_READ_ONLY_COMMANDS: "1" });
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /read-only command mode/);
  assert.match(cli(["merge-pages", "--root", root, "--apply"]).stderr, /--apply needs --title <title> or --all/);
  assert.match(cli(["merge-pages", "--root", root, "--title", "x", "--all"]).stderr, /either --title <title> or --all/);
  assert.match(cli(["merge-pages", "--root", root, "--force"]).stderr, /Unknown merge-pages flag --force/);
  assert.match(cli(["merge-pages", "--help"]).stdout, /List, preview or merge pages that share a title/);
});
