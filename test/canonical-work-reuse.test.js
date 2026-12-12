import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as canonical from "../dist/core/canonical/index.js";
import { initializeMemoryRoot } from "../dist/runtime/index.js";
const ids = [1, 2, 3].map(n => `mem_10000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "jb-work-reuse-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await initializeMemoryRoot(root);
  for (let i = 0; i < ids.length; i++) await fs.writeFile(path.join(root, "notes", `${i}.md`), `---\nid: ${ids[i]}\ntitle: Item ${i}\n---\nOriginal ${i}\n`);
  return root;
}
function counters(t, root) {
  const counts = { discovery: 0, reads: 0, opens: 0 };
  const readdir = fs.readdir, readFile = fs.readFile, open = fs.open;
  t.mock.method(fs, "readdir", async (...args) => { if (args[0] === path.join(root, "notes")) counts.discovery++; return readdir(...args); });
  t.mock.method(fs, "readFile", async (...args) => { if (String(args[0]).endsWith(".md")) counts.reads++; return readFile(...args); });
  t.mock.method(fs, "open", async (...args) => { if (String(args[0]).endsWith(".md")) counts.opens++; return open(...args); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return counts;
}
test("multi-ID discovery scans once, guards current bytes, and retains global duplicate errors", async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, "pages", "duplicate.md"), `---\nid: ${ids[2]}\n---\nduplicate\n`);
  const counts = counters(t, root);
  const discovery = await canonical.discoverCanonicalMemoryDocumentsById(root, ids);
  for (const id of ids.slice(0, 2)) assert.equal((await discovery.read(id, { guarded: true })).id, id);
  await assert.rejects(discovery.read(ids[2], { guarded: true }), { code: "duplicate_id" });
  await assert.rejects(discovery.read("invalid"), { code: "invalid_id" });
  await assert.rejects(discovery.read("mem_10000000-0000-4000-8000-000000000099"), { code: "missing_id" });
  assert.equal(counts.discovery, 1);
  assert.equal(counts.reads, 0, "discovery should not read whole document bodies");
  assert.equal(counts.opens, 6, "four metadata reads plus two guarded document reads");
  await fs.writeFile(path.join(root, "notes", "0.md"), `---\nid: ${ids[1]}\n---\nchanged identity\n`);
  await assert.rejects(discovery.read(ids[0], { guarded: true }), { code: "precondition_failed" });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(canonical.discoverCanonicalMemoryDocumentsById(root, ids, controller.signal), { name: "AbortError" });
});

test("canonical snapshot rejects cancellation and changes during the content read", async t => {
  const root = await fixture(t);
  const file = path.join(root, "notes/0.md");
  const controller = new AbortController(); controller.abort();
  await assert.rejects(canonical.readCanonicalMarkdownSnapshot(root, file, controller.signal), { name: "AbortError" });
  const readFile = fs.readFile;
  t.mock.method(fs, "readFile", async (...args) => {
    const bytes = await readFile(...args);
    if (args[0] === file) await fs.writeFile(file, "changed while reading and now longer\n");
    return bytes;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  await assert.rejects(canonical.readCanonicalMarkdownSnapshot(root, file), /changed during snapshot/);
});
