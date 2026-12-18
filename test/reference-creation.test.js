import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
const { outputFiles } = await build({
  entryPoints: [new URL("../src/adapters/http-server/reference-creation.ts", import.meta.url).pathname],
  bundle: true, format: "esm", platform: "node", write: false,
});
const { createReferenceCreation, completedReferenceTitles } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));
const id = "mem_12345678-1234-1234-1234-123456789abc";
const active = (source, title) => { const start = source.indexOf(`[[${title}]]`); return [{ start, end: start + title.length + 4, title }]; };
test("completion detection requires an edit within active reference text", () => {
  const after = "Before [[New title]] after";
  assert.deepEqual(completedReferenceTitles("Before [[New title] after", after, active(after, "New title")), ["New title"]);
  assert.deepEqual(completedReferenceTitles("Before [[Old title]] after", after, active(after, "New title")), ["New title"]);
  assert.deepEqual(completedReferenceTitles("Before [[New title]] after", after, active(after, "New title")), []);
  assert.deepEqual(completedReferenceTitles("Before [[New title]] after", "X" + after, active("X" + after, "New title")), []);
  assert.deepEqual(completedReferenceTitles("`code\n[[New title]]", "code\n[[New title]]", active("code\n[[New title]]", "New title")), []);
});
function setup(overrides = {}) {
  const calls = [], changes = [], created = [];
  let session = "document-a", enabled = true;
  const controller = createReferenceCreation({ getSession: () => session, isEnabled: () => enabled,
    ensure: async (title) => { calls.push(title); return { status: "found", id, created: true }; },
    onChange: (state) => changes.push(structuredClone(state)), onCreated: (result, title) => created.push(title), ...overrides });
  return { controller, calls, changes, created, session: (value) => { session = value; }, enabled: (value) => { enabled = value; } };
}
test("only newly queued references confirmed in the saved and current source create pages", async () => {
  const { controller, calls, created } = setup();
  await controller.saved("[[Old unresolved]]");
  assert.deepEqual(calls, []);
  controller.completed(["New", "New", "bad/title"]);
  assert.equal(controller.hasPending(), true);
  assert.deepEqual(calls, []);
  assert.equal(await controller.saved("[[New]]", "[[New]] and later edits"), false);
  assert.deepEqual(calls, []);
  assert.equal(await controller.saved("[[New]] and later edits"), true);
  assert.deepEqual(calls, ["New"]);
  assert.deepEqual(created, ["New"]);
  assert.equal(controller.hasPending(), false);
  await controller.saved("[[New]]");
  assert.deepEqual(calls, ["New"]);
});
test("source save failure, removed references, code and escaped refs cannot authorize creation", async () => {
  const { controller, calls } = setup();
  controller.completed(["Removed", "Code", "Escaped"]);
  assert.equal(await controller.settle(), false);
  assert.equal(await controller.saved("[[Removed]]\n`[[Code]]`\n\\[[Escaped]]", "`[[Code]]`\n\\[[Escaped]]"), true);
  assert.deepEqual(calls, []);
});
test("a title several pages share needs no creation and never blocks saving or leaving", async () => {
  const { controller, created } = setup({ ensure: async () => ({ status: "ambiguous" }) });
  controller.completed(["Title"]);
  assert.equal(await controller.saved("[[Title]]"), true);
  assert.equal(controller.state.errors.length, 0); assert.equal(controller.hasPending(), false); assert.deepEqual(created, []);
});
test("unopenable/unconfirmed results remain visible, and reuse never reports a new page", async () => {
  for (const status of ["unopenable", "missing"]) {
    const { controller, created } = setup({ ensure: async () => ({ status }) });
    controller.completed(["Title"]);
    assert.equal(await controller.saved("[[Title]]"), false);
    assert.equal(controller.state.errors.length, 1); assert.deepEqual(created, []);
  }
  const { controller, created } = setup({ ensure: async () => ({ status: "found", id, created: false }) });
  controller.completed(["Title"]); await controller.saved("[[Title]]");
  assert.deepEqual(created, []);
});
test("a refused or failed page creation never holds leaving; only an admitted request does", async () => {
  // An ambiguous title is not a failure (the merge dialog handles it): dropped, nothing shown, nothing held.
  {
    const { controller } = setup({ ensure: async () => ({ status: "ambiguous" }) });
    controller.completed(["Entrepreneur"]);
    await controller.saved("[[Entrepreneur]]");
    assert.equal(controller.state.errors.length, 0); assert.equal(controller.hasRequestInFlight(), false);
  }
  for (const ensure of [async () => ({ status: "unopenable" }), async () => { throw new Error("offline"); }]) {
    const { controller } = setup({ ensure });
    controller.completed(["Entrepreneur"]);
    assert.equal(await controller.saved("[[Entrepreneur]]"), false);
    assert.equal(controller.state.errors.length, 1, "the failure stays visible");
    assert.equal(controller.hasRequestInFlight(), false, "but nothing is left to wait for");
  }
  let release;
  const { controller } = setup({ ensure: () => new Promise((resolve) => { release = resolve; }) });
  controller.completed(["Slow"]);
  const draining = controller.saved("[[Slow]]");
  assert.equal(controller.hasRequestInFlight(), true);
  release({ status: "found", id, created: true });
  assert.equal(await draining, true);
  assert.equal(controller.hasRequestInFlight(), false);
});
test("read-only sessions cannot queue or start requests", async () => {
  const { controller, calls, enabled } = setup();
  enabled(false); controller.completed(["Title"]);
  await controller.saved("[[Title]]");
  assert.deepEqual(calls, []); assert.equal(controller.hasPending(), false);
});
