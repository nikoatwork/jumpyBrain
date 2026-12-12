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
test("evicted owners cannot regain Undo by replaying retained successful receipts", () => {
  const model = new SourceModel("|", { epoch: "receipt", maxActors: 2 }),
    first = edit(model, "A", "a", "A");
  model.undo("A", "undo-a");
  edit(model, "B", "b", "B");
  edit(model, "C", "c", "C");
  const body = model.body,
    revision = model.revision,
    history = structuredClone(model.history);
  assert.equal(model.apply(first.request).duplicate, true);
  assert.equal(model.undo("A", "undo-a").duplicate, true);
  assert.equal(model.body, body);
  assert.equal(model.revision, revision);
  assert.deepEqual(model.history, history);
  assert.ok(!owners(model).has("A"));
  assert.throws(() => model.redo("A", "new-redo"), expired);
});
