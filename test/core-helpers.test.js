import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { normalizeQmdLookupPath, qmdVirtualPathToRelative } from "../dist/adapters/qmd/qmd-cli.js";
import { normalizeRelative, parseFrontmatter } from "../dist/core/canonical/markdown-store.js";
import { renderMarkdownDocument, slug } from "../dist/core/writing/markdown-file.js";
import { generateMemoryDocumentId, isValidMemoryDocumentId } from "../dist/core/writing/metadata.js";
import { validateWrapupBody, WRAPUP_REQUIRED_SECTIONS } from "../dist/core/writing/wrapup-policy.js";
import { depthPolicyFor, normalizeRetrievalDepth, RETRIEVAL_DEPTHS } from "../dist/core/retrieval-policy/index.js";
import { assertProperty, fc, safeFrontmatterKey, safeScalarString } from "./property-helpers.js";

test("rendered supported frontmatter parses back with current coercions; unfenced content is body-only", () => {
  const value = fc.oneof(safeScalarString, fc.integer({ min: -1_000_000, max: 1_000_000 }), fc.boolean(), fc.array(safeScalarString, { maxLength: 5 }));
  assertProperty(fc.property(fc.dictionary(safeFrontmatterKey, value, { maxKeys: 8 }), fc.string({ maxLength: 300 }), (fields, body) => {
    const parsed = parseFrontmatter(renderMarkdownDocument(Object.entries(fields), body));
    assert.deepEqual(parsed.frontmatter, { ...fields });
    assert.equal(parsed.body, body.trimEnd() ? `\n${body.trimEnd()}\n` : "");
    assert.equal(parsed.bodyStartLine, Object.keys(fields).length + 3);
  }));
  for (const content of ["", "# Title\nbody", "---\nno closing fence", " ---x\n---"]) {
    const { frontmatter, body, bodyStartLine } = parseFrontmatter(content);
    assert.deepEqual({ frontmatter, body, bodyStartLine }, { frontmatter: {}, body: content, bodyStartLine: 1 });
  }
});

test("memory document IDs are lowercase mem_<uuid>", () => {
  const id = generateMemoryDocumentId();
  assert.match(id, /^mem_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(isValidMemoryDocumentId(id), true);
  for (const bad of [id.toUpperCase(), id.replace(/^mem_/, ""), `mem_${"0".repeat(32)}`]) assert.equal(isValidMemoryDocumentId(bad), false);
});

test("slug is bounded, lowercase and filesystem-safe, with a fallback for unsluggable input", () => {
  assert.equal(slug("Hello World_v1.2!", "fb"), "hello-world_v1.2");
  assert.ok(slug("x".repeat(200), "fb").length <= 80);
  for (const value of ["", "   \t", "!@#$/\\", "é💾"]) assert.equal(slug(value, "fb"), "fb");
  const root = path.join(path.sep, "tmp", "jumpybrain-root");
  assert.equal(normalizeRelative(root, path.join(root, "notes", "a", "b.md")), "notes/a/b.md");
});

test("QMD virtual paths decode only the jumpyBrain collection; lookup paths are normalized", () => {
  assert.equal(qmdVirtualPathToRelative(`qmd://jumpybrain/${encodeURIComponent("notes/A b.md")}`), "notes/A b.md");
  for (const prefix of ["", "qmd://other/", "file://", "qmd://jumpybrainx/"]) assert.equal(qmdVirtualPathToRelative(`${prefix}notes%2Fa.md`), undefined);
  assert.equal(normalizeQmdLookupPath("Sessions/Answer_ShareGPT_5Lzox6N_0.md"), "sessions/answer-sharegpt-5lzox6n-0.md");
});

test("wrapup validation names missing and empty required sections", () => {
  const body = (skip, empty) => WRAPUP_REQUIRED_SECTIONS.filter(s => s !== skip).map(s => `## ${s}\n${s === empty ? "   " : "- Present"}`).join("\n\n");
  assert.deepEqual(validateWrapupBody(body()), { valid: true, missingSections: [], emptySections: [] });
  for (const section of WRAPUP_REQUIRED_SECTIONS) {
    assert.deepEqual(validateWrapupBody(body(section)), { valid: false, missingSections: [section], emptySections: [] });
    assert.deepEqual(validateWrapupBody(body(undefined, section)), { valid: false, missingSections: [], emptySections: [section] });
  }
});

test("retrieval depth policy: documented depths only, type beats bucket, shallow shaping and neutral normal depth", () => {
  const doc = (relativePath, frontmatter = {}) => ({ absolutePath: `/tmp/${relativePath}`, relativePath, frontmatter, bodyStartLine: 1 });
  for (const depth of RETRIEVAL_DEPTHS) assert.equal(normalizeRetrievalDepth(depth), depth);
  for (const depth of ["sideways", "DEEP", " "]) assert.throws(() => normalizeRetrievalDepth(depth), /Use one of: shallow, normal, deep/);
  assert.equal(depthPolicyFor(doc("sessions/a.md", { type: "DECISION" }), "normal").bucket, "decision");
  for (const bucket of ["pages", "decisions", "sessions", "misc"]) assert.equal(depthPolicyFor(doc(`${bucket}/a.md`), "normal").boost, 0);
  assert.equal(depthPolicyFor(doc("pages/a.md"), "shallow").boost, 0.8);
  assert.equal(depthPolicyFor(doc("sessions/a.md"), "shallow").boost, -0.35);
  assert.ok(depthPolicyFor(doc("decisions/a.md"), "shallow").boost > -0.35);
  assert.equal(depthPolicyFor(doc("sessions/a.md"), "deep").boost, 0.04);
  assert.equal(depthPolicyFor(doc("pages/a.md"), "deep").boost, 0.02);
});
