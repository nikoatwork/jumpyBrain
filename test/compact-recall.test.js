import fs from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { compactSearchMemory as searchCompact } from "../dist/app/local-memory/compact.js";
// These fixed/legacy-manifest fixtures exercise source verification, not automatic maintenance.
const compactSearchMemory = (root, query, limit, options = {}) => searchCompact(root, query, limit, { ...options, refresh: false });
import { compactWrittenDate, excerptMatchesSource, packCompactRecall, serializeCompactRecall } from "../dist/core/retrieval-policy/compact.js";
import { expandCanonicalMemoryDocument } from "../dist/core/canonical/expansion.js";
import { hashMemoryDocumentContent, readMarkdownDocuments } from "../dist/core/canonical/markdown-store.js";
import { manifestPath } from "../dist/adapters/qmd/qmd-driver.js";
import { installFakeQmd } from "./fake-qmd-helper.js";

const envelope = { query: "approval", depth: "normal", readiness: { freshness: "fresh", modes: ["lexical"], embedding: "disabled" }, retrieval: { status: "complete", warnings: [] } };
const id = "mem_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const passage = (text = "Approved only in sandbox. NOT approved for production.") => ({
  filePath: "notes/trial.md", pathBasis: "canonical_root", startLine: 1, endLine: 2, text,
  scope: "excerpt", partial: true, date: { basis: "unknown" }, expansion: { available: false, reason: "missing_id" },
});
const bytes = (packet) => Buffer.byteLength(serializeCompactRecall(packet), "utf8");

test("compact budgets include LF, JSON escaping, Unicode, all passages and diagnostics", () => {
  const candidates = Array.from({ length: 8 }, (_, i) => ({ passages: [passage(`${i}: ` + '🐙 \" \\ \n '.repeat(18)), passage("Only in sandbox; NOT approved for production.")], omittedPassages: 2 }));
  for (const maxBytes of [1024, 1600, 8192, 65536]) {
    for (const diagnostics of [false, true]) {
      const packet = packCompactRecall(envelope, candidates, { maxBytes, diagnostics });
      assert.ok(bytes(packet) <= maxBytes);
      assert.equal(serializeCompactRecall(packet), JSON.stringify(packet) + "\n");
      assert.deepEqual(packet, packCompactRecall(envelope, candidates, { maxBytes, diagnostics }));
      assert.equal(packet.omitted.passages, 32 - packet.passages.length);
      assert.equal(Boolean(packet.diagnostics), diagnostics);
      for (const returned of packet.passages) assert.ok(candidates.some(c => c.passages.some(p => p.text === returned.text)), "never slice a qualification or Unicode code point to fit");
    }
  }
});

test("minimum/empty/default caps, invalid budgets and an oversized required envelope", () => {
  for (const maxBytes of [1024, 65536, undefined]) {
    const packet = packCompactRecall(envelope, [], { maxBytes });
    assert.equal(packet.maxBytes, maxBytes ?? 8192);
    assert.deepEqual(packet.omitted, { results: 0, passages: 0 });
    assert.ok(bytes(packet) <= packet.maxBytes);
    assert.equal(packet.partial, true);
  }
  for (const maxBytes of [0, 1023, 65537, 1024.1, NaN, Infinity, null, "8192"]) {
    assert.throws(() => packCompactRecall(envelope, [], { maxBytes }), { code: "invalid_budget" });
  }
  for (const largeEnvelope of [{ ...envelope, query: "🦋".repeat(500) }, { ...envelope, retrieval: { status: "partial", warnings: ["x".repeat(2000)] } }]) {
    assert.throws(() => packCompactRecall(largeEnvelope, [], { maxBytes: 1024 }), { code: "budget_too_small" });
  }
});

test("whole passage packing skips oversized evidence, preserves later evidence order and omission counts", () => {
  const packet = packCompactRecall(envelope, [
    { passages: [passage("x".repeat(3000)), passage("Second passage: provisional; NEVER use unattended.")], omittedPassages: 3 },
    { passages: [passage("Third passage.")] },
  ], { maxBytes: 1100 });
  assert.deepEqual(packet.passages.map(p => p.text), ["Second passage: provisional; NEVER use unattended.", "Third passage."]);
  assert.deepEqual(packet.omitted, { results: 0, passages: 4 });
});

test("written dates match human formatting validation/precedence without event-date inference", () => {
  assert.deepEqual(compactWrittenDate({ created_at: "2024-02-29", createdAt: "2025-01-01", date: "2020-01-01" }), { basis: "written", value: "2024-02-29", field: "created_at" });
  assert.deepEqual(compactWrittenDate({ created_at: "2023-02-29", createdAt: "2025-01-01T12:00:00Z" }), { basis: "written", value: "2025-01-01T12:00:00Z", field: "createdAt" });
  for (const created_at of ["2025-02-30", "2025-01-01\n", "2025-01-01T12:00:00", "0000-01-01", 20250101]) assert.deepEqual(compactWrittenDate({ created_at }), { basis: "unknown" });
  assert.deepEqual(compactWrittenDate({ date: "2020-01-01", updated_at: "2025-01-01" }), { basis: "unknown" });
});

test("source verification respects exact coordinates, existing markers, and long-line excerpts", () => {
  assert.ok(excerptMatchesSource("Allowed in sandbox. NOT production.", 2, 3, "# Rule\nAllowed in sandbox.\nNOT production.\n"));
  assert.ok(!excerptMatchesSource("Allowed in sandbox.", 2, 3, "# Rule\nAllowed in sandbox.\nNOT production.\n"));
  assert.ok(!excerptMatchesSource("Allowed in sandbox. NOT production.", 1, 2, "# Rule\nAllowed in sandbox.\nNOT production.\n"));
  assert.ok(excerptMatchesSource("… Trial only … [partial excerpt; expand source] [ancestor context omitted; expand source]", 1, 1, "Start Trial only more context"));
  assert.ok(!excerptMatchesSource("Trial only … [partial excerpt; expand source]", 1, 1, "Start Trial only more context"));
  assert.ok(!excerptMatchesSource("Trial only", 1, 10, "Trial only"));
});

async function fixture(t, files, rows) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jumpy-compact-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
  const documents = await readMarkdownDocuments(root);
  const manifest = manifestPath(root);
  await mkdir(path.dirname(manifest), { recursive: true });
  await writeFile(manifest, JSON.stringify({ version: 1, root, generatedAt: new Date(0).toISOString(), qmdCollection: "jumpybrain", documents }));
  const { bin } = await installFakeQmd(root);
  await writeFile(bin, `#!${process.execPath}\nconsole.log(JSON.stringify(${JSON.stringify(rows.map(row => ({ score: 0.5, ...row, file: `qmd://jumpybrain/${row.file}` })))}));\n`);
  await chmod(bin, 0o755);
  const prior = process.env.JUMPYBRAIN_QMD_BIN;
  process.env.JUMPYBRAIN_QMD_BIN = bin;
  t.after(() => { if (prior === undefined) delete process.env.JUMPYBRAIN_QMD_BIN; else process.env.JUMPYBRAIN_QMD_BIN = prior; });
  return root;
}
const note = (documentId, body, extra = "") => `---\n${documentId ? `id: ${documentId}\n` : ""}type: note\n${extra}---\n${body}\n`;

test("app returns source-backed canonical expansion tokens, qualifications, and separate QMD diagnostics", async t => {
  const file = "notes/trial.md";
  const content = note(id, "# Trial\nCalibration is provisional.\nNOT approved for production.\n# Independent\nCalibration requires two observers.", "created_at: 2024-02-29\n");
  const root = await fixture(t, { [file]: content }, [
    { file, line: 7, snippet: "@@ -6,3 @@\n# Trial\nCalibration is provisional.\nNOT approved for production." },
    { file, line: 10, snippet: "@@ -9,2 @@\n# Independent\nCalibration requires two observers." },
  ]);
  const packet = await compactSearchMemory(root, "calibration", 5, { diagnostics: true });
  assert.equal(packet.kind, "recall");
  assert.equal(packet.passages.length, 2);
  assert.notEqual(packet.readiness.freshness, "fresh");
  assert.equal(packet.retrieval.status, "partial");
  assert.match(packet.passages[0].text, /NOT approved/);
  for (const p of packet.passages) {
    assert.equal(p.documentId, id);
    assert.notEqual(p.diagnostics.hitId, id);
    assert.equal(p.expansion.available, true);
    assert.equal(p.expansion.expectedContentHash, hashMemoryDocumentContent(content));
    assert.equal(p.filePath, file);
    assert.equal(p.date.basis, "written");
    const expanded = await expandCanonicalMemoryDocument(root, p.expansion);
    assert.equal(expanded.startLine, p.startLine);
    assert.equal(expanded.endLine, p.endLine);
    assert.equal(expanded.contentHash, p.expansion.expectedContentHash);
  }
  assert.equal(await readFile(path.join(root, file), "utf8"), content);
  assert.ok(bytes(packet) <= packet.maxBytes);
});


test("compact written dates follow verified current source metadata rather than a stale manifest", async t => {
  const file = "notes/current-date.md";
  const content = note(id, "Calibration is provisional.", "created_at: 2024-01-01\n");
  const root = await fixture(t, { [file]: content }, [{ file, line: 6, snippet: "Calibration is provisional." }]);
  const updated = content.replace("2024-01-01", "2025-02-02");
  await writeFile(path.join(root, file), updated);
  const packet = await compactSearchMemory(root, "calibration", 5);
  assert.equal(packet.passages[0].date.value, "2025-02-02");
  assert.equal(packet.passages[0].expansion.available, true);
  assert.equal(packet.passages[0].expansion.expectedContentHash, hashMemoryDocumentContent(updated));
});

test("a repaired current excerpt receives the current hash; later edits require refreshed expansion", async t => {
  const file = "notes/current.md";
  const root = await fixture(t, { [file]: note(id, "Calibration is approved.") }, [{ file, line: 5, snippet: "Calibration is approved." }]);
  const current = note(id, "Calibration is NOT approved.");
  await writeFile(path.join(root, file), current);
  const packet = await compactSearchMemory(root, "calibration", 5);
  const p = packet.passages[0];
  assert.match(p.text, /NOT approved/);
  assert.equal(p.expansion.expectedContentHash, hashMemoryDocumentContent(current));
  await writeFile(path.join(root, file), note(id, "Calibration requires a new trial."));
  await assert.rejects(expandCanonicalMemoryDocument(root, p.expansion), { code: "precondition_failed" });
});

