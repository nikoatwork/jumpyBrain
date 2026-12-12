import assert from "node:assert/strict";
import { installFakeQmd } from "./fake-qmd-helper.js";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { initializeMemoryRoot, processMemory } from "../dist/index.js";
import { hashMemoryDocumentContent, parseFrontmatter, readMarkdownDocuments } from "../dist/core/canonical/markdown-store.js";
import { buildQmdIndex } from "../dist/adapters/qmd/index.js";

const id = "mem_00000000-0000-0000-0000-000000000321";
async function fixture(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-process-safe-"));
  try {
    await initializeMemoryRoot(root);
    const write = async (file, body, metadata = {}) => {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      const text = `---\n${Object.entries({ type: "note", updated_at: "2026-02-01", ...metadata }).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join("\n")}\n---\n\n${body}\n`;
      await writeFile(path.join(root, file), text);
      return text;
    };
    await write("notes/quartz.md", "# Quartz ledger\n\n## Import header\nRecorded by the fictional office at noon.\n\n## Retry mechanism\nQuartz ledger deduplicates retries with a durable invoice key.\n\nThis applies only to the test cluster; production remains unverified.", { title: "Quartz ledger" });
    await run(root, write);
  } finally { await rm(root, { recursive: true, force: true }); }
}
const synthesize = (root, extra = {}) => processMemory(root, { mode: "synthesize", topic: "quartz ledger", apply: true, ...extra });

test("synthesis refuses human and dream collisions without changing a byte", () => fixture(async (root, write) => {
  for (const metadata of [{}, { source: "human" }, { source: "jumpybrain-process", dream: true }, { source: "jumpybrain-process", confidence: "user-reviewed" }, { source: "jumpybrain-process", topic: "another topic" }]) {
    const before = await write("pages/quartz-ledger.md", "# Human page\n\nPreserve me.", { id, type: "page", topic: "quartz ledger", ...metadata });
    await assert.rejects(synthesize(root), /Refusing to overwrite/);
    assert.equal(await readFile(path.join(root, "pages/quartz-ledger.md"), "utf8"), before);
  }
}));

test("synthesis uses structural excerpts, retains qualifications, preserves metadata and is byte-stable on rerun", () => fixture(async (root, write) => {
  await write("pages/quartz-ledger.md", "# Old map\n\nOld generated body.", {
    id, type: "page", topic: "quartz ledger", title: "Preserved custom title", source: "jumpybrain-process",
    created_at: "2020-01-01", date: "2018-04-05", dream: false, dream_window: "2018-04",
    dream_sources: ["notes/historical.md"], tags: ["custom"], custom_owner: "fictional", review: "recommended", confidence: "agent-drafted",
  });
  const first = await synthesize(root);
  assert.equal(first.modifiedCount, 1);
  const content = await readFile(path.join(root, "pages/quartz-ledger.md"), "utf8");
  assert.match(content, /extractive source map, not reviewed synthesis/);
  assert.match(content, /durable invoice key/);
  assert.match(content, /production remains unverified/);
  assert.doesNotMatch(content, /\*\*Quartz ledger\*\*: Recorded/);
  assert.doesNotMatch(content, /Current understanding/);
  assert.match(content, /\[Original source\]\(\.\.\/notes\/quartz.md\) — lines \d+-\d+/);
  const parsed = parseFrontmatter(content);
  assert.equal(parsed.frontmatter.id, id);
  assert.equal(parsed.frontmatter.title, "Preserved custom title");
  assert.equal(parsed.frontmatter.created_at, "2020-01-01");
  assert.equal(parsed.frontmatter.date, "2018-04-05");
  assert.equal(parsed.frontmatter.dream, false);
  assert.equal(parsed.frontmatter.dream_window, "2018-04");
  assert.deepEqual(parsed.frontmatter.dream_sources, ["notes/historical.md"]);
  assert.notEqual(parsed.frontmatter.updated_at, "2026-02-01");
  assert.equal(parsed.frontmatter.custom_owner, "fictional");
  assert.deepEqual(parsed.frontmatter.tags, ["custom"]);
  assert.equal(parsed.frontmatter.review, "recommended");
  const rerun = await synthesize(root, { ifMatch: hashMemoryDocumentContent(content) });
  assert.equal(rerun.applied, false);
  assert.equal(rerun.modifiedCount, 0);
  assert.deepEqual(rerun.files, []);
  assert.equal(await readFile(path.join(root, "pages/quartz-ledger.md"), "utf8"), content);
}));

test("new maps do not repeat their title as an H1, and legacy maps with it are not rewritten", () => fixture(async (root) => {
  const first = await synthesize(root);
  const file = path.join(root, first.files[0]);
  const created = parseFrontmatter(await readFile(file, "utf8"));
  assert.equal(created.frontmatter.title, "quartz ledger");
  assert.doesNotMatch(created.body, /^# /m, "the topic title is frontmatter only");
  assert.match(created.body.trimStart(), /^This is a deterministic extractive source map/);
  // A map written before this rule opened with `# <topic>`; an unchanged rerun must not touch it.
  const legacy = (await readFile(file, "utf8")).replace("---\n\nThis is a deterministic", "---\n\n# quartz ledger\n\nThis is a deterministic");
  assert.match(parseFrontmatter(legacy).body, /^\s*# quartz ledger\n/);
  await writeFile(file, legacy);
  const rerun = await synthesize(root, { ifMatch: hashMemoryDocumentContent(legacy) });
  assert.equal(rerun.applied, false);
  assert.equal(await readFile(file, "utf8"), legacy);
}));

test("synthesis refuses stale hash on existing or absent destination", () => fixture(async (root) => {
  await assert.rejects(synthesize(root, { ifMatch: "sha256:stale" }), /hash is stale/);
  await synthesize(root);
  const before = await readFile(path.join(root, "pages/quartz-ledger.md"), "utf8");
  await assert.rejects(synthesize(root, { ifMatch: "sha256:stale" }), /hash is stale/);
  assert.equal(await readFile(path.join(root, "pages/quartz-ledger.md"), "utf8"), before);
}));

async function fakeIndex(root, rows, script = "") {
  const { bin: binary } = await installFakeQmd(root);
  await writeFile(binary, `#!${process.execPath}\nconst fs = require('node:fs');\nconst args = process.argv.slice(2);\nif (['search', 'query'].includes(args[0])) { ${script}\nconst collection = args[args.indexOf('-c') + 1];\nconsole.log(JSON.stringify(${JSON.stringify(rows)}.map(row => ({...row, file: 'qmd://' + collection + '/' + row.file}))));\n} else console.log('[]');\n`);
  await chmod(binary, 0o755);
  process.env.JUMPYBRAIN_QMD_BIN = binary;
  process.env.JUMPYBRAIN_QMD_EMBED = "0";
  await buildQmdIndex(root, await readMarkdownDocuments(root));
}
async function withQmd(run) {
  const saved = { JUMPYBRAIN_QMD_BIN: process.env.JUMPYBRAIN_QMD_BIN, JUMPYBRAIN_QMD_EMBED: process.env.JUMPYBRAIN_QMD_EMBED };
  try { await run(); } finally { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
}

test("direct and QMD-expanded synthesis both enforce since and exclude dream primary sources", () => withQmd(() => fixture(async (root, write) => {
  await write("notes/old.md", "# Old quartz ledger\n\nQuartz ledger obsolete mechanism.", { updated_at: "2020-01-01" });
  await write("notes/dream.md", "# Quartz ledger dream\n\nQuartz ledger dream-only claim.", { dream: true });
  // These contain only one topic token, so QMD (not direct all-token selection) adds them.
  await write("notes/qmd-current.md", "# Related\n\nLedger has a recent bounded mechanism.", { updated_at: "2026-02-01" });
  await write("notes/qmd-old.md", "# Related\n\nLedger has an obsolete backend mechanism.", { updated_at: "2020-01-01" });
  await write("notes/qmd-dream.md", "# Related\n\nLedger has a dreamed backend mechanism.", { dream: true });
  const files = ["notes/old.md", "notes/dream.md", "notes/qmd-old.md", "notes/qmd-dream.md", "notes/qmd-current.md"];
  await fakeIndex(root, files.map(file => ({ file, score: 0.99, line: 8, snippet: "quartz ledger mechanism" })));
  await synthesize(root, { since: "2025-01-01", limit: 2 });
  const content = await readFile(path.join(root, "pages/quartz-ledger.md"), "utf8");
  assert.match(content, /recent bounded mechanism/);
  assert.doesNotMatch(content, /obsolete|dream-only|dreamed backend/);
  assert.match(content, /notes\/quartz.md/);
  assert.doesNotMatch(content, /notes\/old.md|notes\/dream.md|notes\/qmd-old.md|notes\/qmd-dream.md/);
})));

test("structural citations retain late qualifications, dates and declared conflicts without reconciling them", () => fixture(async (root, write) => {
  const file = "decisions/qualified.md";
  await write(file, `# Quartz ledger\n\n## Trial\n- Quartz ledger retries use a durable key. ${"The trial was monitored. ".repeat(12)}\n  - As of 2021-02-03 this is sandbox-only; production remains uncertain.\n  - This conflicts with the earlier rollout claim.`, {
    date: "2021-02-03", created_at: "2022-01-01", updated_at: "2026-04-01", confidence: "agent-drafted", conflicts_with: ["notes/quartz.md"],
  });
  // CRLF sources still need actual canonical line numbers, including frontmatter.
  const original = (await readFile(path.join(root, file), "utf8")).replaceAll("\n", "\r\n");
  await writeFile(path.join(root, file), original);
  await synthesize(root);
  const content = await readFile(path.join(root, "pages/quartz-ledger.md"), "utf8");
  assert.match(content, /As of 2021-02-03 this is sandbox-only; production remains uncertain/);
  assert.match(content, /This conflicts with the earlier rollout claim/);
  assert.match(content, /conflicts_with: ` \["notes\/quartz.md"\] `/);
  assert.match(content, /Source dates \(verbatim metadata, not inferred event times\)/);
  const citation = content.match(/> ([^\n]+)\n\n\[Original source\]\(\.\.\/decisions\/qualified.md\) — lines (\d+)-(\d+)/);
  assert.ok(citation);
  assert.ok(citation[1].length <= 1000);
  assert.equal(citation[1], original.split(/\r?\n/).slice(Number(citation[2]) - 1, Number(citation[3])).join(" ").replace(/\s+/g, " ").trim());
  assert.match(content, /\[Original source\]\(\.\.\/notes\/quartz.md\)/, "contrary sources remain independently cited");
}));

