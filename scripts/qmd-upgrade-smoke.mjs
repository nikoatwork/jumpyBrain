#!/usr/bin/env node
/** Opt-in only; never imported by npm test. Build dist first (npm run build).
 * JUMPYBRAIN_SMOKE_OLD_QMD_BIN=/abs/qmd-2.8.3/node_modules/.bin/qmd \
 * JUMPYBRAIN_QMD_BIN=/abs/qmd-2.9.0/node_modules/.bin/qmd \
 * JUMPYBRAIN_SMOKE_MODEL=/abs/embeddinggemma.gguf node scripts/qmd-upgrade-smoke.mjs
 *
 * An existing brain indexed with the transitional QMD 2.8.3 engine keeps its
 * smart-search results and vectors after the engine moves to 2.9.0, whether the
 * first 2.9.0 operation is a search or an index; going back to 2.8.3 afterwards
 * fails with one clear message. Disposable roots, provisioned engines and model
 * only; network access is refused. One JSON report.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const oldBin = process.env.JUMPYBRAIN_SMOKE_OLD_QMD_BIN;
const newBin = process.env.JUMPYBRAIN_QMD_BIN;
const model = process.env.JUMPYBRAIN_SMOKE_MODEL;
assert.ok([oldBin, newBin, model].every(value => value && path.isAbsolute(value)),
  "Set absolute JUMPYBRAIN_SMOKE_OLD_QMD_BIN (2.8.3), JUMPYBRAIN_QMD_BIN (2.9.0) and JUMPYBRAIN_SMOKE_MODEL; provision them first.");
assert.ok((await stat(model)).isFile(), "Model must already exist locally.");
const qmd = await import("../dist/adapters/qmd/qmd-cli.js");
const engine = bin => { process.env.JUMPYBRAIN_QMD_BIN = bin; return qmd.resolveQmdEngine(); };
assert.equal(engine(oldBin).version, "2.8.3");
assert.equal(engine(newBin).version, qmd.SUPPORTED_QMD_VERSION);
const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), "jb-qmd-upgrade-")));
const report = { from: "2.8.3", to: qmd.SUPPORTED_QMD_VERSION, node: process.version, platform: `${process.platform}/${process.arch}`, model: path.basename(model), steps: [] };
const savedNodeOptions = process.env.NODE_OPTIONS;
try {
  // Refuse network in every child (CLI queries and index workers).
  const guard = path.join(temporary, "offline-guard.mjs");
  await writeFile(guard, `
    import http from "node:http"; import https from "node:https"; import { syncBuiltinESMExports } from "node:module";
    const denied = () => { throw new Error("Smoke forbids network access"); };
    globalThis.fetch = denied; http.request = http.get = https.request = https.get = denied; syncBuiltinESMExports();
  `);
  process.env.NODE_OPTIONS = `${savedNodeOptions ?? ""} --import=${pathToFileURL(guard).href}`.trim();
  process.env.JUMPYBRAIN_QMD_EMBED = "";
  process.env.QMD_EMBED_MODEL = "";
  const local = await import("../dist/app/local-memory/index.js");
  const policy = { mode: "semantic", model };
  const query = "physician recommends workouts for high blood pressure";
  const step = async (name, operation) => {
    const started = performance.now();
    const result = await operation();
    report.steps.push({ name, ms: Math.round(performance.now() - started), ...(result?.work ? { work: result.work } : {}) });
    return result;
  };
  const work = (result, expected, name) => assert.deepEqual(result.work, { added: 0, updated: 0, unchanged: 0, removed: 0, embedded: 0, ...expected }, name);
  async function brain(name) {
    const root = path.join(temporary, name);
    await mkdir(root);
    await writeFile(path.join(root, "heart.md"), "---\ntitle: Clinic note\n---\nThe cardiologist prescribed daily aerobic exercise to strengthen cardiac health and lower hypertension.\n");
    await writeFile(path.join(root, "copper.md"), "---\ntitle: Circuit note\n---\nCopper circuits transmit electrical signals through insulated wires.\n");
    await writeFile(path.join(root, "garden.md"), "---\ntitle: Garden\ndream: true\n---\nTomatoes need full sun and regular watering.\n");
    return root;
  }
  const manifest = async root => JSON.parse(await readFile(path.join(root, ".jumpybrain/index.json"), "utf8"));
  const layout = root => {
    const Database = createRequire(qmd.resolveQmdSdk())("better-sqlite3");
    const db = new Database(qmd.databasePath(root), { readonly: true, fileMustExist: true });
    try {
      const table = name => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
      return { legacy: table("vectors_vec"), partitioned: table("vectors_by_collection"),
        chunks: db.prepare("SELECT COUNT(*) AS n FROM content_vectors").get().n,
        rows: table("vector_rows") ? db.prepare("SELECT COUNT(*) AS n FROM vector_rows").get().n : 0 };
    } finally { db.close(); }
  };
  const files = result => result.results.map(row => row.provenance.file).sort();
  const semanticEdges = graph => graph.edges.filter(edge => edge.kind === "semantic-link").map(edge => [edge.source, edge.target]);

  // 1. Search is the first 2.9.0 operation: QMD converts the vectors in place.
  const a = await brain("search-first");
  engine(oldBin);
  work(await step("old-index", () => local.indexMemory(a, { indexing: policy })), { added: 3, embedded: 3 }, "old-index");
  assert.equal((await manifest(a)).qmdVersion, "2.8.3");
  const before = layout(a);
  assert.deepEqual([before.legacy, before.partitioned], [true, false]);
  const oldSearch = await step("old-search", () => local.searchMemory(a, query, 10));
  assert.equal(oldSearch.retrieval.status, "complete");
  assert.ok(files(oldSearch).includes("heart.md"));
  const oldGraph = await local.graphMemory(a, { includeSnippets: false });
  assert.equal(oldGraph.semantic.state, "ready");
  engine(newBin);
  const newGraphLegacy = await step("new-graph-before-conversion", () => local.graphMemory(a, { includeSnippets: false }));
  assert.equal(newGraphLegacy.semantic.state, "ready", "2.9.0 reads 2.8.3 vectors before any conversion");
  assert.deepEqual(semanticEdges(newGraphLegacy), semanticEdges(oldGraph));
  const newSearch = await step("new-search-converts", () => local.searchMemory(a, query, 10));
  assert.equal(newSearch.retrieval.status, "complete", JSON.stringify(newSearch.retrieval));
  assert.deepEqual(files(newSearch), files(oldSearch));
  const converted = layout(a);
  assert.deepEqual([converted.legacy, converted.partitioned], [false, true]);
  assert.equal(converted.chunks, before.chunks, "existing vectors are kept");
  assert.equal(converted.rows, before.chunks + 1, "one partition row per chunk and collection (garden is also a dream)");
  // The converting search recorded 2.9.0, so 2.8.3 is refused before it could miss the vectors.
  engine(oldBin);
  await assert.rejects(local.searchMemory(a, query, 10), /last written by QMD 2\.9\.0.*selects QMD 2\.8\.3/s);
  engine(newBin);
  work(await step("new-index-reuses-vectors", () => local.indexMemory(a)), { unchanged: 3 }, "new-index");
  assert.equal((await manifest(a)).qmdVersion, qmd.SUPPORTED_QMD_VERSION);
  const newGraph = await step("new-graph", () => local.graphMemory(a, { includeSnippets: false }));
  assert.equal(newGraph.semantic.state, "ready");
  assert.deepEqual(semanticEdges(newGraph), semanticEdges(oldGraph));
  await writeFile(path.join(a, "lantern.md"), "Lanterns light the trail at night.\n");
  work(await step("new-add", () => local.indexMemory(a)), { added: 1, unchanged: 3, embedded: 1 }, "new-add");
  // 2. Going back to the older engine fails clearly and changes nothing.
  engine(oldBin);
  const committed = await manifest(a);
  await writeFile(path.join(a, "late.md"), "Written while the old engine is selected.\n");
  await assert.rejects(local.indexMemory(a), /last written by QMD 2\.9\.0.*selects QMD 2\.8\.3.*Rerun the jumpyBrain installer/s);
  await assert.rejects(local.searchMemory(a, query, 10, { refresh: false }), /last written by QMD 2\.9\.0.*selects QMD 2\.8\.3/s);
  assert.deepEqual(await manifest(a), committed);
  report.downgrade = "refused with installer guidance";

  // 3. Index is the first 2.9.0 operation: the conversion runs in the index worker.
  const b = await brain("index-first");
  engine(oldBin);
  work(await step("old-index-b", () => local.indexMemory(b, { indexing: policy })), { added: 3, embedded: 3 }, "old-index-b");
  const chunks = layout(b).chunks;
  engine(newBin);
  work(await step("new-index-first", () => local.indexMemory(b)), { unchanged: 3 }, "new-index-first");
  assert.deepEqual({ ...layout(b), rows: undefined }, { legacy: false, partitioned: true, chunks, rows: undefined });
  const searched = await step("new-search-b", () => local.searchMemory(b, query, 10));
  assert.equal(searched.retrieval.status, "complete");
  assert.ok(files(searched).includes("heart.md"));
  report.ok = true;
} catch (error) {
  report.ok = false;
  report.error = error?.stack ?? String(error);
  process.exitCode = 1;
} finally {
  if (savedNodeOptions === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = savedNodeOptions;
  await rm(temporary, { recursive: true, force: true });
  console.log(JSON.stringify(report, null, 2));
}
