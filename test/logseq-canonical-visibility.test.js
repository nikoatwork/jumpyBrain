import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { migrateLogseq } from "../dist/app/migration/index.js";
import { listMarkdownFiles, listCanonicalMemoryMarkdownFiles, readCanonicalMemoryDocumentById } from "../dist/core/canonical/index.js";

const excludedNames = [
  "golden-plan.md", "answer_session_ids.md", "nested/golden-folder/plan.md",
  ...["build", "dist", "logs", "reports", "node_modules"].map(dir => `nested/${dir}/deeper/imported.md`),
  "logs/build/reports/dist/node_modules/imported.md",
];

async function fixture(t) {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "jumpy-logseq-visibility-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  return { base, source: path.join(base, "source"), root: path.join(base, "memory") };
}

async function put(root, relative, content) {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

async function assertLists(root, expected) {
  for (const list of [listMarkdownFiles, listCanonicalMemoryMarkdownFiles]) {
    assert.deepEqual((await list(root)).map(file => path.relative(root, file).split(path.sep).join("/")).sort(), [...expected].sort());
  }
}

test("canonical scanners and ID reads include excluded Logseq names without a manifest", async t => {
  const { source, root } = await fixture(t);
  for (const bucket of ["pages", "journals"]) {
    for (const name of excludedNames) await put(source, `${bucket}/${name}`, "- Synthetic imported memory\n");
  }
  const result = await migrateLogseq(source, root, { apply: true });
  assert.equal(result.created, excludedNames.length * 2);
  // Visibility comes from canonical Markdown alone, not migration ownership or derived state.
  await rm(path.join(root, result.manifest));
  await rm(path.join(root, ".jumpybrain"), { recursive: true, force: true });
  await assertLists(root, result.entries.map(entry => entry.outputPath));
  for (const entry of result.entries) {
    const document = await readCanonicalMemoryDocumentById(root, entry.id);
    assert.equal(document.file, entry.outputPath);
    assert.equal(document.type, entry.type);
    assert.equal(document.content, await readFile(path.join(root, entry.outputPath), "utf8"));
  }
});
