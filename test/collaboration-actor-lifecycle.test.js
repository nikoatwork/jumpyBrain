import assert from "node:assert/strict";
import test from "node:test";
import { SourceModel } from "../dist/core/collaboration/index.js";
const edit = (
  model,
  actor,
  id,
  insert,
  start = model.body.length,
  deleteCount = 0,
  baseRevision = model.revision,
) => {
  const request = {
    actor,
    operationId: id,
    epoch: model.epoch,
    baseRevision,
    start,
    deleteCount,
    insert,
  };
  return { request, result: model.apply(request) };
};
const owners = (model) =>
  new Set([...model.undoStacks.keys(), ...model.redoStacks.keys()]);
const expired = (error) => error.code === "history_expired";

test("sequential fresh actors never exhaust admission and retained lifecycle metadata stays bounded", () => {
  const model = new SourceModel("|", { epoch: "churn", maxActors: 4 }),
    parts = [];
  edit(model, "browser", "initial", "H;");
  parts.push("H;");
  for (let index = 0; index < 300; index++) {
    model.setActiveActors(new Set(["browser"]));
    const token = `x${index};`;
    edit(model, `cli-${index}`, `e${index}`, token);
    parts.push(token);
    if (index % 32 === 0) {
      const token = `H${index};`;
      edit(model, "browser", `h${index}`, token);
      parts.push(token);
    }
    assert.ok(owners(model).size <= 4);
    assert.equal(model.historyOwners.size, owners(model).size);
    assert.ok(model.activeHistoryActors.size <= 4);
    assert.ok(model.retiredHistoryActors.size <= 128);
    assert.ok(model.history.length <= 128);
    assert.ok(model.receipts.size <= 128);
    assert.ok(model.retainedBytes <= model.maxHistoryBytes);
  }
  assert.equal(model.body, "|" + parts.join(""));
  const before = model.body,
    revision = model.revision;
  assert.throws(() => model.undo("cli-0", "expired"), expired);
  assert.equal(model.body, before);
  assert.equal(model.revision, revision);
  model.undo("browser", "undo-recent");
  parts.splice(parts.lastIndexOf("H288;"), 1);
  assert.equal(model.body, "|" + parts.join(""));
  assert.ok(
    !model.retiredHistoryActors.has("cli-0"),
    "Oldest retirement ID was bounded away, generic history-unavailable remains explicit",
  );
});
test("Undo and Redo share one owner budget and inactive histories retire before live owners", () => {
  const model = new SourceModel("|", { epoch: "redo-owner", maxActors: 2 });
  edit(model, "A", "a", "A");
  model.undo("A", "u-a");
  assert.ok(!model.undoStacks.has("A") && model.redoStacks.has("A"));
  edit(model, "B", "b", "B");
  model.setActiveActors(new Set(["A"]));
  edit(model, "C", "c", "C");
  assert.deepEqual([...owners(model)].sort(), ["A", "C"]);
  assert.throws(() => model.undo("B", "old-b"), expired);
  model.redo("A", "r-a");
  assert.equal(model.body, "|BCA");
  assert.equal(owners(model).size, 2);
});
test("all live histories fall back to bounded LRU retirement instead of rejecting a writer", () => {
  const model = new SourceModel("|", { epoch: "all-active", maxActors: 2 });
  edit(model, "A", "a", "A");
  edit(model, "B", "b", "B");
  model.setActiveActors(new Set(["A", "B"]));
  edit(model, "C", "c", "C");
  assert.equal(model.body, "|ABC");
  assert.deepEqual([...owners(model)].sort(), ["B", "C"]);
  assert.throws(() => model.undo("A", "expired-a"), expired);
});