import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { hashMemoryDocumentContent, replaceCanonicalMemoryDocumentById } from "../dist/core/canonical/markdown-store.js";
import { writeUniqueMarkdownFile } from "../dist/app/writing/filesystem.js";
import { MemoryDocumentPreconditionError, updateMemoryDocument } from "../dist/app/local-memory/index.js";

const id = "mem_61000000-0000-4000-8000-000000000001";
const original = `---\nid: ${id}\ntype: note\ntitle: Original\n---\nOriginal bytes.\n`;
async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "jumpybrain-publication-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "notes");
  await fs.mkdir(dir);
  const file = path.join(dir, "original.md");
  await fs.writeFile(file, original);
  return { root, dir, file, ifMatch: hashMemoryDocumentContent(original) };
}

// Exercise real filesystem operations with a deterministic interleaving after
// staged bytes have been written/fsynced, rather than timing-dependent polling.
function atStageSync(t, callback) {
  const open = fs.open;
  let fired = false;
  t.mock.method(fs, "open", async (...args) => {
    const handle = await open(...args);
    if (String(args[0]).endsWith(".tmp") && !fired) {
      fired = true;
      const sync = handle.sync.bind(handle);
      handle.sync = async () => { await sync(); await callback(String(args[0])); };
    }
    return handle;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
}
async function assertClean(dir, expected = ["original.md"]) {
  assert.deepEqual((await fs.readdir(dir)).sort(), expected.sort());
}

test("core rejects stale ifMatch before staging", async t => {
  const f = await fixture(t);
  await assert.rejects(replaceCanonicalMemoryDocumentById(f.root, id, "Changed", { ifMatch: "sha256:stale" }), error => {
    assert.equal(error.code, "precondition_failed");
    assert.deepEqual(error.details, { id, file: "notes/original.md", currentContentHash: f.ifMatch });
    return true;
  });
  assert.equal(await fs.readFile(f.file, "utf8"), original);
  await assertClean(f.dir);
});

test("app publication rechecks a revision changed during staging and retains public error semantics", async t => {
  const f = await fixture(t);
  const concurrent = original.replace("Original bytes.", "External revision.");
  atStageSync(t, () => fs.writeFile(f.file, concurrent));
  await assert.rejects(updateMemoryDocument(f.root, id, "Must not win", { ifMatch: f.ifMatch }), error => {
    assert.ok(error instanceof MemoryDocumentPreconditionError);
    assert.equal(error.code, "precondition_failed");
    assert.equal(error.message, "Document content hash is stale. Re-read the document before retrying the update.");
    assert.equal(error.details.currentContentHash, hashMemoryDocumentContent(concurrent));
    return true;
  });
  assert.equal(await fs.readFile(f.file, "utf8"), concurrent);
  await assertClean(f.dir);
});

for (const change of ["identical-inode-replacement", "symlink", "hardlink", "directory-symlink"]) {
  test(`canonical publication rejects ${change} introduced during staging`, async t => {
    const f = await fixture(t);
    const other = path.join(f.root, "other.md");
    await fs.writeFile(other, original);
    atStageSync(t, async () => {
      if (change === "identical-inode-replacement") {
        await fs.rename(other, f.file);
      } else if (change === "symlink") {
        await fs.unlink(f.file);
        await fs.symlink(other, f.file);
      } else if (change === "hardlink") {
        await fs.link(f.file, path.join(f.root, "alias.md"));
      } else {
        const moved = path.join(f.root, "moved");
        await fs.rename(f.dir, moved);
        await fs.symlink(moved, f.dir);
      }
    });
    await assert.rejects(replaceCanonicalMemoryDocumentById(f.root, id, "Must not win", { ifMatch: f.ifMatch }), { code: "precondition_failed" });
    assert.equal(await fs.readFile(f.file, "utf8"), original);
    await assertClean(f.dir);
  });
}

test("cooperating updates sharing one token have exactly one winner", async t => {
  const f = await fixture(t);
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) =>
    updateMemoryDocument(f.root, id, `Revision ${i}`, { ifMatch: f.ifMatch })));
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  for (const result of results.filter(result => result.status === "rejected")) assert.equal(result.reason.code, "precondition_failed");
  const winner = results.find(result => result.status === "fulfilled").value;
  assert.equal(hashMemoryDocumentContent(await fs.readFile(f.file)), winner.newContentHash);
  await assertClean(f.dir);
});

test("creation publishes only complete staged bytes and never overwrites a late collision", async t => {
  const f = await fixture(t);
  const target = path.join(f.dir, "new.md");
  const content = "Complete Markdown\n".repeat(10000);
  atStageSync(t, async temporary => {
    await assert.rejects(fs.lstat(target), { code: "ENOENT" });
    assert.equal(await fs.readFile(temporary, "utf8"), content);
    await fs.writeFile(target, "Concurrent creation");
  });
  const written = await writeUniqueMarkdownFile(f.dir, "new", content);
  assert.notEqual(written, target);
  assert.match(path.basename(written), /^new-\d+-1\.md$/);
  assert.equal(await fs.readFile(written, "utf8"), content);
  assert.equal((await fs.lstat(written)).nlink, 1);
  assert.equal(await fs.readFile(target, "utf8"), "Concurrent creation");
  await assertClean(f.dir, ["original.md", "new.md", path.basename(written)]);
});

for (const writer of ["create", "replace"]) {
  test(`${writer} cleans staging on fsync failure without visible partial Markdown`, async t => {
    const f = await fixture(t);
    atStageSync(t, async () => { throw Object.assign(new Error("Injected fsync failure"), { code: "EIO" }); });
    const action = writer === "create" ? writeUniqueMarkdownFile(f.dir, "new", "Never published") :
      replaceCanonicalMemoryDocumentById(f.root, id, "Never published", { ifMatch: f.ifMatch });
    await assert.rejects(action, { code: "EIO" });
    assert.equal(await fs.readFile(f.file, "utf8"), original);
    await assertClean(f.dir);
  });
}

for (const change of ['content', 'identity', 'hardlink', 'symlink', 'directory-symlink', 'special-file']) {
  test(`deletion rechecks ${change} after acquiring its cooperating lock`, async t => {
    const { deleteCanonicalMemoryDocumentById } = await import('../dist/core/canonical/markdown-store.js');
    const f = await fixture(t);
    const open = fs.open;
    let fired = false;
    t.mock.method(fs, 'open', async (...args) => {
      const handle = await open(...args);
      if (String(args[0]).endsWith('.replace.lock') && !fired) {
        fired = true;
        if (change === 'content') await fs.writeFile(f.file, original.replace('Original bytes.', 'Intervening revision.'));
        if (change === 'identity') await fs.writeFile(f.file, original.replace(id, 'mem_61000000-0000-4000-8000-000000000002'));
        if (change === 'hardlink') await fs.link(f.file, path.join(f.root, 'alias.md'));
        if (change === 'symlink') {
          await fs.rename(f.file, path.join(f.root, 'outside.md'));
          await fs.symlink(path.join(f.root, 'outside.md'), f.file);
        }
        if (change === 'directory-symlink') {
          await fs.rename(f.dir, path.join(f.root, 'moved'));
          await fs.symlink(path.join(f.root, 'moved'), f.dir);
        }
        if (change === 'special-file') {
          await fs.unlink(f.file);
          const fifo = spawnSync('mkfifo', [f.file], { encoding: 'utf8' });
          assert.equal(fifo.status, 0, fifo.stderr);
        }
      }
      return handle;
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    await assert.rejects(deleteCanonicalMemoryDocumentById(f.root, id, { ifMatch: f.ifMatch, apply: true }), { code: 'precondition_failed' });
    assert.equal(fired, true);
    const retained = await fs.lstat(f.file);
    if (change === 'special-file') assert.ok(retained.isFIFO());
    else if (change === 'content') assert.match(await fs.readFile(f.file, 'utf8'), /Intervening revision/);
    else assert.ok(retained.isFile() || retained.isSymbolicLink());
  });
}
