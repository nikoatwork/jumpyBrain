import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { initializeMemoryRoot, processMemory } from "../dist/index.js";

const ID = /^id: "mem_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"$/m;

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-processing-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await initializeMemoryRoot(root);
  const write = async (relativePath, frontmatter, body) => {
    const file = path.join(root, relativePath);
    await mkdir(path.dirname(file), { recursive: true });
    const metadata = Object.entries({ updated_at: "2026-01-01T00:00:00.000Z", ...frontmatter }).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join("\n");
    await writeFile(file, ["---", metadata, "---", "", body, ""].join("\n"));
  };
  return { root, write, read: relativePath => readFile(path.join(root, relativePath), "utf8") };
}

test("processing lint reports stale pages, duplicate titles, and missing conflict targets as derived support state", async t => {
  const { root, write, read } = await fixture(t);
  await write("pages/api-contract.md", { type: "page", title: "API contract", topic: "api contract" },
    "# API contract\n\n## Source memories\n- `decisions/api-contract.md` — API contract (decision)");
  await write("decisions/api-contract.md", { type: "decision", title: "API contract", updated_at: "2026-01-03T00:00:00.000Z" },
    "# API contract\n\nThe API contract changed after the page was synthesized.");
  await write("findings/api-contract-copy.md", { type: "finding", title: "API contract", updated_at: "2026-01-04T00:00:00.000Z", conflicts_with: ["decisions/missing-api.md"] },
    "# API contract\n\nDuplicate title and missing conflict target fixture.");

  const result = await processMemory(root, { mode: "lint", topic: "api contract", apply: true });
  assert.equal(result.mode, "lint");
  assert.equal(result.applied, true);
  assert.match(result.files[0], /^\.jumpybrain\/reports\/lint-/);
  const report = await read(result.files[0]);
  assert.match(report, /Page `pages\/api-contract\.md` may be stale: 2 newer related source memories found/);
  assert.match(report, /Possible duplicate api contract:[\s\S]*`decisions\/api-contract\.md`[\s\S]*`findings\/api-contract-copy\.md`/);
  assert.match(report, /declares a conflict with missing target `decisions\/missing-api\.md`/);
});

test("processing synthesize stamps a valid ID on new topical pages and preserves an existing page ID", async t => {
  const { root, write, read } = await fixture(t);
  await write("decisions/alpha-pages.md", { type: "decision", title: "Alpha pages" }, "# Alpha pages\n\nAlpha pages should be synthesized.");
  assert.deepEqual((await processMemory(root, { mode: "synthesize", topic: "alpha pages", apply: true })).files, ["pages/alpha-pages.md"]);
  const created = await read("pages/alpha-pages.md");
  assert.match(created, ID);
  assert.match(created, /^type: "page"$/m);

  const existingId = "mem_00000000-0000-0000-0000-000000000123";
  await write("pages/stable-pages.md", { id: existingId, type: "page", title: "Old stable pages", source: "jumpybrain-process", topic: "stable pages", created_at: "2026-01-01T00:00:00.000Z" },
    "# Old stable pages\n\nOld synthesized body.");
  await write("decisions/stable-pages.md", { type: "decision", title: "Stable pages", updated_at: "2026-01-02T00:00:00.000Z" }, "# Stable pages\n\nStable pages should retain IDs when regenerated.");
  assert.deepEqual((await processMemory(root, { mode: "synthesize", topic: "stable pages", apply: true })).files, ["pages/stable-pages.md"]);
  const page = await read("pages/stable-pages.md");
  assert.match(page, new RegExp(`^id: "${existingId}"$`, "m"));
  assert.match(page, /Stable pages should retain IDs when regenerated/);
});

test("processing ensure-ids stamps only missing IDs in canonical buckets", async t => {
  const { root, write, read } = await fixture(t);
  const buckets = ["decisions", "findings", "notes", "pages", "preferences", "sessions"];
  for (const bucket of buckets) await write(`${bucket}/missing-id.md`, { type: bucket === "sessions" ? "session" : bucket.slice(0, -1), title: `Missing ${bucket}` }, `# Missing ${bucket}\n\nBody for ${bucket}.`);
  await write("notes/already-id.md", { id: "mem_00000000-0000-0000-0000-000000000999", type: "note", title: "Already IDed" }, "# Already IDed\n\nByte-identical.");
  await write("archive/not-canonical.md", { type: "note", title: "Archive" }, "# Archive\n\nNot a canonical bucket.");
  const existingBefore = await read("notes/already-id.md");

  const result = await processMemory(root, { mode: "ensure-ids", apply: true });
  assert.equal(result.mode, "ensure-ids");
  assert.equal(result.modifiedCount, 6);
  assert.deepEqual(result.files, buckets.map(bucket => `${bucket}/missing-id.md`));
  assert.match(result.summary.join("\n"), /Modified count: 6/);
  for (const relative of result.files) {
    const markdown = await read(relative);
    assert.match(markdown, ID);
    assert.doesNotMatch(markdown, /updated_at: "2026-01-01T00:00:00.000Z"/);
    assert.match(markdown, /Body for/);
  }
  assert.equal(await read("notes/already-id.md"), existingBefore);
  assert.doesNotMatch(await read("archive/not-canonical.md"), /^id: /m);
});

test("processing lint writes a no-findings support report for clean scoped memory", async t => {
  const { root, write, read } = await fixture(t);
  await write("decisions/clean-memory.md", { type: "decision", title: "Clean memory" }, "# Clean memory\n\nNo deterministic lint problems here.");
  const result = await processMemory(root, { mode: "lint", topic: "clean memory", apply: true });
  const report = await read(result.files[0]);
  assert.match(result.files[0], /^\.jumpybrain\/reports\//);
  assert.match(report, /No deterministic lint findings found/);
  assert.equal(result.issueCount, 0);
  assert.deepEqual(result.issues, []);
  assert.match(result.summary[0], /with 0 findings/);
  assert.deepEqual(result.scope, { total: 1, eligible: 1, inspected: 1, candidateDocuments: 1, topic: "clean memory", since: undefined, sinceTime: undefined, limit: 100 });
  const second = await processMemory(root, { mode: "lint", topic: "clean memory", apply: true });
  assert.notEqual(second.runId, result.runId);
  assert.notEqual(second.files[0], result.files[0]);
  assert.equal(await read(result.files[0]), report);
});
