import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { parseFrontmatter } from "../dist/core/frontmatter.js";
import { mergeMemoryDocumentUpdate } from "../dist/core/writing/index.js";
import { updateServerMemoryDocument } from "../dist/app/server-memory/index.js";
import { stopRootBackend } from "../dist/app/backend-host/index.js";
import { localBackendCall } from "../dist/cli/local-transport.js";
import { initializeMemoryRoot } from "../dist/runtime/index.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(repoRoot, "dist/cli.js");

function cli(args, { input, succeed = true } = {}) {
  const result = spawnSync(process.execPath, [cliPath, ...args], { cwd: repoRoot, encoding: "utf8", env: { ...process.env, JUMPYBRAIN_QMD_BIN: "" }, input });
  assert.equal(result.status === 0, succeed, `args: ${args.join(" ")}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  return result;
}

/** Disposable initialized brain; its root backend is stopped afterwards. */
async function brain(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-titles-"));
  const root = path.join(dir, "memory");
  t.after(async () => {
    if (existsSync(root)) await stopRootBackend(root);
    await rm(dir, { recursive: true, force: true });
  });
  cli(["init", "--root", root]);
  return root;
}

const frontmatterOf = async (root, file) => parseFrontmatter(await readFile(path.join(root, file), "utf8")).frontmatter;
const id = (n) => `mem_71000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function existingPage({ title = "Habit log", tags = ["habits"], extra = "" } = {}) {
  return [
    "---",
    `id: "${id(1)}"`,
    'type: "page"',
    ...(title === null ? [] : [`title: ${JSON.stringify(title)}`]),
    'source: "jumpybrain-remember"',
    'created_at: "2026-12-18T10:22:03.000Z"',
    'updated_at: "2026-12-18T10:22:03.000Z"',
    'confidence: "user-reviewed"',
    `tags: ${JSON.stringify(tags)}`,
    ...(extra ? [extra] : []),
    "---",
    "18–31 December: one line a day.",
    "",
  ].join("\n");
}

// --- Cause: a body-only update drops the title (and other editable metadata) ---

test("a body-only update keeps title, tags and other editable metadata", () => {
  const merged = mergeMemoryDocumentUpdate(existingPage({ extra: 'aliases: ["habits page"]' }), "18–31 December: two lines a day.\n", { updatedAt: "2026-12-18T10:33:16.000Z" });
  const { frontmatter, body } = parseFrontmatter(merged.content);
  assert.equal(frontmatter.title, "Habit log");
  assert.deepEqual(frontmatter.tags, ["habits"]);
  assert.deepEqual(frontmatter.aliases, ["habits page"]);
  assert.equal(frontmatter.updated_at, "2026-12-18T10:33:16.000Z");
  assert.equal(body, "18–31 December: two lines a day.\n");
});

test("an update whose frontmatter omits or blanks the title keeps the existing title", () => {
  for (const header of ['tags: ["new"]', 'title: ""\ntags: ["new"]', 'title: "   "\ntags: ["new"]', "title: 42\ntags: [\"new\"]"]) {
    const merged = mergeMemoryDocumentUpdate(existingPage(), `---\n${header}\n---\nNew body.\n`);
    const { frontmatter } = parseFrontmatter(merged.content);
    assert.equal(frontmatter.title, "Habit log", header);
    assert.deepEqual(frontmatter.tags, ["new"], "submitted frontmatter still replaces other editable metadata");
  }
  const renamed = parseFrontmatter(mergeMemoryDocumentUpdate(existingPage(), '---\ntitle: "Daily habits"\n---\nNew body.\n').content).frontmatter;
  assert.equal(renamed.title, "Daily habits");
  // A titleless legacy file stays titleless on a body edit; repair is explicit.
  const legacy = parseFrontmatter(mergeMemoryDocumentUpdate(existingPage({ title: null }), "Body only.\n").content).frontmatter;
  assert.equal(legacy.title, undefined);
});

test("hosted update route keeps the title of a body-only submission", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-titles-server-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await initializeMemoryRoot(dir);
  await mkdir(path.join(dir, "pages"), { recursive: true });
  await writeFile(path.join(dir, "pages/habit-log.md"), existingPage());
  const before = await readFile(path.join(dir, "pages/habit-log.md"), "utf8");
  const { createHash } = await import("node:crypto");
  const ifMatch = `sha256:${createHash("sha256").update(before).digest("hex")}`;
  await updateServerMemoryDocument({ root: dir, id: id(1), content: "Edited body.\n", ifMatch });
  const after = await frontmatterOf(dir, "pages/habit-log.md");
  assert.equal(after.title, "Habit log");
  assert.deepEqual(after.tags, ["habits"]);
});

test("CLI: show --json | jq .body | update keeps the page title through the root backend", async (t) => {
  const root = await brain(t);
  const created = JSON.parse(cli(["remember", "--root", root, "--type", "page", "--title", "Habit log", "--tag", "habits", "--actor", "agent", "--actor-name", "Codex", "--json"],
    { input: "18–31 December: one line a day.\n" }).stdout);
  const shown = JSON.parse(cli(["show", "--root", root, "--id", created.id, "--json"]).stdout);
  cli(["update", "--root", root, "--id", created.id, "--if-match", shown.contentHash, "--actor", "agent", "--actor-name", "Codex"],
    { input: `${shown.body}\nOne more line.\n` });
  const after = await frontmatterOf(root, created.file);
  assert.equal(after.title, "Habit log");
  assert.deepEqual(after.tags, ["habits"]);
  assert.match(await readFile(path.join(root, created.file), "utf8"), /One more line\./);
  // An identical body-only submission is an exact no-op, not a metadata rewrite.
  const again = JSON.parse(cli(["show", "--root", root, "--id", created.id, "--json"]).stdout);
  const noop = JSON.parse(cli(["update", "--root", root, "--id", created.id, "--if-match", again.contentHash, "--json"], { input: again.body }).stdout);
  assert.equal(noop.unchanged, true);
});

test("older client against this daemon: a raw body-only update RPC keeps the title", async (t) => {
  const root = await brain(t);
  const created = JSON.parse(cli(["remember", "--root", root, "--type", "page", "--title", "Focus and calm", "--json"], { input: "## From optionality to focus\n\nText.\n" }).stdout);
  const shown = JSON.parse(cli(["show", "--root", root, "--id", created.id, "--json"]).stdout);
  // v0.3.35 sends stdin verbatim; no client-side frontmatter.
  await localBackendCall(root, "updateMemoryDocument", [created.id, `${shown.body}More.\n`, { ifMatch: shown.contentHash }]);
  assert.equal((await frontmatterOf(root, created.file)).title, "Focus and calm");
});

test("CLI update refuses body-only stdin against a stale hash before writing", async (t) => {
  const root = await brain(t);
  const created = JSON.parse(cli(["remember", "--root", root, "--type", "page", "--title", "Stale check", "--json"], { input: "One.\n" }).stdout);
  const stale = "sha256:" + "0".repeat(64);
  const failed = cli(["update", "--root", root, "--id", created.id, "--if-match", stale], { input: "Two.\n", succeed: false });
  assert.match(failed.stderr, /stale/i);
  assert.match(await readFile(path.join(root, created.file), "utf8"), /One\./);
});

// --- Default title when none is given ---

test("derivation: opening heading, first words, dated fallback; safe, bounded, no trailing punctuation", async () => {
  const { deriveDocumentTitle, distinctDocumentTitle, titleFromSlug, writerFileNameSlug, DERIVED_TITLE_MAX_LENGTH } = await import("../dist/core/document-title.js");
  const derive = (body, options) => deriveDocumentTitle(body, options);
  assert.deepEqual(derive("## From optionality to focus ##\n\nText."), { title: "From optionality to focus", source: "heading" });
  assert.deepEqual(derive("\n\n# **Plan** for [Q1](x.md) / `beta`:\nBody"), { title: "Plan for Q1 beta", source: "heading" });
  // Text opening: first sentence, at most eight words; a later heading does not win.
  assert.deepEqual(derive("18–31 December: one line a day, every day, no matter what.\n\n### 18 December\n"), { title: "18–31 December: one line a day, every day", source: "text" });
  assert.deepEqual(derive("Done. Next we ship."), { title: "Done", source: "text" });
  assert.deepEqual(derive("- [ ] Call [[Bank|the bank]] about #fees!!!\n"), { title: "Call the bank about fees", source: "text" });
  assert.deepEqual(derive("> Quote | with pipes\\and slashes…"), { title: "Quote with pipes and slashes", source: "text" });
  // Code, rules and comments are skipped.
  assert.equal(derive("```js\nconst a = 1;\n```\n---\n<!-- note -->\nReal start here\n").title, "Real start here");
  // Length bound at a word boundary.
  const long = derive(`# ${"Supercalifragilistic ".repeat(6)}end`).title;
  assert.ok(long.length <= DERIVED_TITLE_MAX_LENGTH, long);
  assert.doesNotMatch(long, /\s$/);
  assert.equal(derive(`# ${"x".repeat(200)}`).title.length, DERIVED_TITLE_MAX_LENGTH);
  // Fallback: dated, by type.
  assert.deepEqual(derive("```\ncode only\n```\n", { type: "page", date: "2026-12-18T10:22:03.000Z" }), { title: "Untitled page 2026-12-18", source: "fallback" });
  assert.equal(derive("   \n", { date: "2026-01-02" }).title, "Untitled note 2026-01-02");
  // Collision: distinct by normalized title.
  assert.equal(distinctDocumentTitle("Habit log", new Set(["habit log", "habit log (2)"])), "Habit log (3)");
  assert.equal(distinctDocumentTitle("Habit log", new Set(["other"])), "Habit log");
  // Writer file names.
  assert.equal(writerFileNameSlug("2026-12-18-habit-log.md"), "habit-log");
  assert.equal(writerFileNameSlug("2026-12-18-team-sync-0e017b05.md"), "team-sync");
  assert.equal(writerFileNameSlug("2026-12-18-habit-log-1766053323000-1.md"), "habit-log");
  assert.equal(writerFileNameSlug("2026-12-18-untitled-memory.md"), undefined);
  assert.equal(writerFileNameSlug("Journal 2021.md"), undefined);
  assert.equal(titleFromSlug("focus-and-calm"), "Focus and calm");
  assert.equal(titleFromSlug("open-tasks-2026-09-30"), "Open tasks 2026-09-30");
  assert.equal(titleFromSlug("q3_plan-18-31-december"), "Q3 plan 18-31 december");
});

test("CLI remember without --title derives a distinct title, warns, and never merges into a same-title page", async (t) => {
  const root = await brain(t);
  const first = JSON.parse(cli(["remember", "--root", root, "--type", "page", "--title", "Habit log", "--json"], { input: "Original page.\n" }).stdout);
  const derived = cli(["remember", "--root", root, "--type", "page", "--json"], { input: "# Habit log\n\nA second page.\n" });
  const result = JSON.parse(derived.stdout);
  assert.equal(result.title, "Habit log (2)");
  assert.equal(result.titleDerived, true);
  assert.equal(result.addedToExisting, undefined);
  assert.notEqual(result.id, first.id);
  assert.match(result.warning, /No --title given, so titled it "Habit log \(2\)"/);
  assert.equal(derived.stderr, "");
  assert.equal((await frontmatterOf(root, result.file)).title, "Habit log (2)");
  assert.doesNotMatch(await readFile(path.join(root, first.file), "utf8"), /A second page/);
  // Body text opening; an explicitly given title still merges as before.
  const plain = cli(["remember", "--root", root, "--type", "note"], { input: "Call the bank about the fee tomorrow morning before ten.\n" });
  assert.match(plain.stderr, /^Warning: No --title given, so titled it "Call the bank about the fee tomorrow morning" from its text\./m);
  const merged = JSON.parse(cli(["remember", "--root", root, "--type", "page", "--title", "habit log", "--json"], { input: "Added text.\n" }).stdout);
  assert.equal(merged.addedToExisting, true);
  assert.equal(merged.id, first.id);
});

test("hosted creation without a title derives a distinct one and skips same-title merge", async (t) => {
  const { writeServerMemoryWithIdempotency } = await import("../dist/app/server-memory/index.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-titles-hosted-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await initializeMemoryRoot(dir);
  const write = async (key, draft) => (await writeServerMemoryWithIdempotency({ root: dir, key, method: "POST", path: "/notes", body: draft, write: { kind: "note", draft } })).result;
  const first = await write("k1", { type: "page", title: "Focus and calm", body: "One." });
  const second = await write("k2", { type: "page", body: "## Focus and calm\n\nTwo." });
  assert.equal(second.title, "Focus and calm (2)");
  assert.equal(second.titleDerived, true);
  assert.notEqual(second.id, first.id);
  assert.equal((await frontmatterOf(dir, second.file)).title, "Focus and calm (2)");
  assert.doesNotMatch(await readFile(path.join(dir, first.file), "utf8"), /Two\./);
});

// --- Repair for existing titleless documents ---

test("process --mode ensure-titles previews by default, applies with --apply, and is idempotent", async (t) => {
  const root = await brain(t);
  const header = (fields) => `---\n${Object.entries(fields).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n---\n`;
  const base = { type: "page", source: "jumpybrain-remember", created_at: "2026-12-18T10:22:03.000Z", updated_at: "2026-12-18T10:33:16.000Z", confidence: "user-reviewed" };
  const files = {
    // Lost title recovered from the writer file name.
    "pages/2026-12-18-focus-and-calm.md": header({ creator_kind: "agent", id: id(11), ...base }) + "## From optionality to focus\n\nText.\n",
    // File name matches the opening heading: heading wins (exact case/punctuation).
    "notes/2026-09-30-open-tasks-2026-09-30.md": header({ id: id(12), ...base, type: "note" }) + "# Open tasks 2026-09-30\n\n- [ ] One\n",
    // Not a writer file name: normal derivation; collides with an existing title.
    "pages/Hand made.md": header({ id: id(13), ...base }) + "Taken title. More.\n",
    "pages/taken.md": header({ id: id(14), title: "Taken title", ...base }) + "Body.\n",
    // Skipped: no id; multi-line YAML; no frontmatter at all is ignored.
    "pages/no-id.md": header({ type: "page" }) + "No id here.\n",
    "pages/yaml.md": `---\nid: "${id(15)}"\ntags:\n  - a\n---\nYaml body.\n`,
    "notes/plain.md": "Plain Markdown without frontmatter.\n",
  };
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
  const preview = JSON.parse(cli(["process", "--root", root, "--mode", "ensure-titles", "--json"]).stdout);
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.titles.map(({ file, title, source }) => [file, title, source]), [
    ["notes/2026-09-30-open-tasks-2026-09-30.md", "Open tasks 2026-09-30", "heading"],
    ["pages/2026-12-18-focus-and-calm.md", "Focus and calm", "file-name"],
    ["pages/Hand made.md", "Taken title (2)", "text"],
  ]);
  assert.ok(preview.summary.some(line => line.startsWith("pages/no-id.md: skipped")));
  assert.ok(preview.summary.some(line => line.startsWith("pages/yaml.md: skipped")));
  for (const [file, content] of Object.entries(files)) assert.equal(await readFile(path.join(root, file), "utf8"), content, `preview wrote ${file}`);

  const human = cli(["process", "--root", root, "--mode", "ensure-titles"]).stdout;
  assert.match(human, /pages\/2026-12-18-focus-and-calm\.md: "Focus and calm" \(from file name\)/);
  assert.match(human, /Re-run with --apply/);

  const applied = JSON.parse(cli(["process", "--root", root, "--mode", "ensure-titles", "--apply", "--json"]).stdout);
  assert.equal(applied.applied, true);
  assert.equal(applied.modifiedCount, 3);
  const focus = await readFile(path.join(root, "pages/2026-12-18-focus-and-calm.md"), "utf8");
  assert.equal(parseFrontmatter(focus).frontmatter.title, "Focus and calm");
  assert.equal(parseFrontmatter(focus).frontmatter.creator_kind, "agent");
  assert.equal(parseFrontmatter(focus).body, "## From optionality to focus\n\nText.\n");
  assert.equal((await frontmatterOf(root, "pages/Hand made.md")).title, "Taken title (2)");
  assert.equal(await readFile(path.join(root, "pages/yaml.md"), "utf8"), files["pages/yaml.md"]);
  assert.equal(await readFile(path.join(root, "notes/plain.md"), "utf8"), files["notes/plain.md"]);

  const again = JSON.parse(cli(["process", "--root", root, "--mode", "ensure-titles", "--apply", "--json"]).stdout);
  assert.equal(again.modifiedCount, 0);
  assert.deepEqual(again.titles, []);
  assert.deepEqual(JSON.parse(cli(["process", "--root", root, "--mode", "ensure-titles", "--preview", "--json"]).stdout).titles, []);
  cli(["process", "--root", root, "--mode", "ensure-titles", "--preview", "--apply"], { succeed: false });
});
