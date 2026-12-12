import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_EXPANSION_MAX_BYTES,
  expandCanonicalMemoryDocument,
  hashMemoryDocumentContent,
  readCanonicalMemoryDocumentById,
  serializeExpansion,
} from "../dist/core/canonical/index.js";
import { expandMemoryDocument } from "../dist/app/local-memory/expansion.js";
import { expandServerMemoryDocument } from "../dist/app/server-memory/expansion.js";
import { initializeMemoryRoot } from "../dist/core/memory-root/index.js";

const id = "mem_81000000-0000-4000-8000-000000000001";
const missingId = "mem_81000000-0000-4000-8000-000000000002";
const header = `---\nid: ${id}\n---\n`;

async function fixture(t, body = "# Scope\nEvidence, but only in staging.\n", relative = "notes/evidence.md") {
  const root = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-expand-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const content = header + body;
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  return { root, file, content, options: { id, expectedContentHash: hashMemoryDocumentContent(content) } };
}

async function rejectsCode(promise, code) {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code);
    return true;
  });
}

function verifyPacket(result, content, maxBytes = DEFAULT_EXPANSION_MAX_BYTES) {
  const lines = content.split(/(?<=\n)/u);
  assert.equal(result.version, 1);
  assert.equal(result.kind, "expansion");
  assert.equal(result.id, id);
  assert.equal(result.contentHash, hashMemoryDocumentContent(content));
  assert.equal(result.text, lines.slice(result.startLine - 1, result.endLine).join(""));
  assert.equal(result.totalLines, lines.length);
  assert.equal(result.partial, result.endLine < result.requestedEndLine);
  assert.equal(result.omittedLines, result.requestedEndLine - result.endLine);
  assert.equal(result.continuationLine, result.partial ? result.endLine + 1 : undefined);
  assert.equal(result.maxBytes, maxBytes);
  assert.equal(serializeExpansion(result), JSON.stringify(result) + "\n");
  assert.ok(Buffer.byteLength(serializeExpansion(result), "utf8") <= maxBytes);
  assert.equal(path.isAbsolute(result.filePath), false);
  assert.equal(Object.hasOwn(result, "root"), false);
}

test("expansion returns exact independent line evidence and leaves canonical files unchanged", async t => {
  const { root, file, content, options } = await fixture(t);
  const before = await readdir(path.join(root, "notes"));
  const result = await expandCanonicalMemoryDocument(root, { ...options, startLine: 5, endLine: 5 });
  verifyPacket(result, content);
  assert.equal(result.text, "Evidence, but only in staging.\n");
  assert.equal(result.scope, "lines");
  assert.equal(result.startLine, 5);
  assert.equal(result.endLine, 5);
  assert.equal(result.partial, false); // Complete requested scope, not a claim of whole-document context.
  assert.equal(await readFile(file, "utf8"), content);
  assert.deepEqual(await readdir(path.join(root, "notes")), before);
  assert.equal((await readdir(root)).includes(".jumpybrain"), false);
});

test("bounded continuation can reconstruct the requested section without gaps or changed citations", async t => {
  const body = "# A\n" + Array.from({ length: 80 }, (_, i) => `Fact ${i}; caveat ${i}.\n`).join("") + "# B\nUnrelated.\n";
  const { root, content, options } = await fixture(t, body);
  const first = await expandCanonicalMemoryDocument(root, { ...options, sectionLine: 20, maxBytes: 1024 });
  assert.equal(first.scope, "section");
  assert.equal(first.requestedStartLine, 4);
  assert.equal(first.requestedEndLine, 84);
  assert.equal(first.partial, true);
  let current = first;
  let text = first.text;
  while (current.continuationLine !== undefined) {
    const next = await expandCanonicalMemoryDocument(root, { ...options, startLine: current.continuationLine,
      endLine: first.requestedEndLine, maxBytes: 1024 });
    verifyPacket(next, content, 1024);
    assert.equal(next.startLine, current.endLine + 1);
    text += next.text;
    current = next;
  }
  assert.equal(text, body.slice(0, body.indexOf("# B")));
});

test("section expansion uses nested ATX/setext headings, ignores fences, and bounds preamble", async t => {
  const bodyLines = ["Preamble", "# A", "A qualifier", "## B", "B detail", "```md", "# Not a heading", "```", "B tail", "## C", "C detail", "Top", "===", "Top detail"];
  const { root, content, options } = await fixture(t, bodyLines.join("\n") + "\n");
  for (const [sectionLine, start, end] of [[4, 4, 4], [5, 5, 14], [8, 7, 12], [10, 7, 12], [13, 13, 14], [16, 15, 17]]) {
    const result = await expandCanonicalMemoryDocument(root, { ...options, sectionLine });
    verifyPacket(result, content);
    assert.equal(result.startLine, start);
    assert.equal(result.endLine, end);
  }
});

test("stale hashes require explicit refresh rather than returning shifted evidence", async t => {
  const { root, file, content, options } = await fixture(t);
  await writeFile(file, content.replace("# Scope", "New line\n# Scope"));
  await assert.rejects(expandCanonicalMemoryDocument(root, { ...options, startLine: 5, endLine: 5 }), error => {
    assert.equal(error.code, "precondition_failed");
    assert.match(error.message, /Refresh recall or re-read/);
    return true;
  });
  await rejectsCode(expandCanonicalMemoryDocument(root, { ...options, expectedContentHash: "sha256:" + "0".repeat(64) }), "precondition_failed");
});

test("local and server wrappers return identical bounded packets at the editor root without index/state writes", async t => {
  const { root, file, content, options } = await fixture(t, "# Scope\n" + "evidence with qualification\n".repeat(100));
  await initializeMemoryRoot(root);
  const configFile = path.join(root, "jumpybrain.json");
  const config = JSON.parse(await readFile(configFile, "utf8"));
  await mkdir(path.join(root, "retrieval-only"));
  await writeFile(configFile, JSON.stringify({ ...config, indexRoot: "retrieval-only" }));
  const filesBefore = await readdir(root, { recursive: true });
  const local = await expandMemoryDocument(root, { ...options, sectionLine: 5, maxBytes: 1024 });
  const remote = await expandServerMemoryDocument({ root, ...options, sectionLine: 5, maxBytes: 1024 });
  assert.deepEqual(remote, local);
  verifyPacket(remote, content, 1024);
  assert.ok(!serializeExpansion(remote).includes(root));
  assert.equal(await readFile(file, "utf8"), content);
  assert.deepEqual(await readdir(root, { recursive: true }), filesBefore);
  assert.equal((await readCanonicalMemoryDocumentById(root, id)).content, content, "whole-document editing reads remain unchanged");
});

for (const change of ["symlink", "directory-symlink", "inode-replacement", "changed-id"]) {
  test(`guarded expansion rejects ${change} introduced between scan/stat and source open`, async t => {
    const { root, file, content, options } = await fixture(t);
    const open = fs.open;
    const replacement = path.join(root, "replacement.md");
    await writeFile(replacement, content);
    let fired = false;
    t.mock.method(fs, "open", async (...args) => {
      if (!fired && path.basename(String(args[0])) === "evidence.md" && args[1] === (constants.O_RDONLY | constants.O_NOFOLLOW)) {
        fired = true;
        if (change === "symlink") {
          await fs.unlink(file);
          await fs.symlink(replacement, file);
        } else if (change === "directory-symlink") {
          await fs.rename(path.join(root, "notes"), path.join(root, "moved"));
          await fs.symlink(path.join(root, "moved"), path.join(root, "notes"));
        } else if (change === "inode-replacement") {
          await fs.rename(replacement, file);
        } else {
          await writeFile(file, content.replace(id, missingId));
        }
      }
      return open(...args);
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    await rejectsCode(expandCanonicalMemoryDocument(root, options), "precondition_failed");
    assert.equal(fired, true);
  });
}
