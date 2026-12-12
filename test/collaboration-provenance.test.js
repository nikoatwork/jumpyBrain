import assert from "node:assert/strict";
import test from "node:test";
import {
  SourceModel,
  applySourceSplices,
  composeCausalSourceHistory,
  composeSourceSplices,
  operationSplices,
  rawSourceDifferences,
  rebaseSourcePair,
  transformSourcePosition,
} from "../dist/core/collaboration/index.js";
const publicHistory = (model, from = 0) =>
  model.changesSince(from).map((operation) => ({
    actor: operation.actor,
    operationId: operation.operationId,
    revision: operation.revision,
    splices: operationSplices(operation).map(
      ({ start, deleteCount, insert, ambiguous }) => ({
        start,
        deleteCount,
        insert,
        ...(ambiguous ? { ambiguous } : {}),
      }),
    ),
    ...(operation.inverseOf ? { inverseOf: operation.inverseOf } : {}),
  }));
test("causal projection accepts held edits across a peer's proven replacement and Undo", () => {
  const base = "aaaa",
    model = new SourceModel(base, { epoch: "causal" });
  model.apply({
    actor: "peer",
    operationId: "replace",
    epoch: model.epoch,
    baseRevision: 0,
    start: 0,
    deleteCount: 1,
    insert: "X",
  });
  model.undo("peer", "undo");
  const remote = composeCausalSourceHistory(base, publicHistory(model));
  assert.deepEqual(remote, []);
  const local = [{ start: 0, deleteCount: 1, insert: "" }],
    pair = rebaseSourcePair(base, local, remote);
  assert.equal(applySourceSplices(model.body, pair.local), "aaa");
  assert.equal(transformSourcePosition(2, remote), 2);
});
test("causal projection commutes a surviving peer insertion and restores source anchors", () => {
  const model = new SourceModel("a!", { epoch: "commute" });
  model.apply({
    actor: "peer",
    operationId: "replace",
    epoch: model.epoch,
    baseRevision: 0,
    start: 0,
    deleteCount: 1,
    insert: "LONG",
  });
  model.apply({
    actor: "other",
    operationId: "keep",
    epoch: model.epoch,
    baseRevision: 1,
    start: 4,
    deleteCount: 0,
    insert: "X",
  });
  model.undo("peer", "undo");
  const remote = composeCausalSourceHistory("a!", publicHistory(model));
  assert.deepEqual(remote, [{ start: 1, deleteCount: 0, insert: "X" }]);
  assert.equal(transformSourcePosition(1, remote), 2);
  assert.equal(applySourceSplices("a!", remote), "aX!");
});
test("composing actual repeated-source deletions preserves the selected occurrences", () => {
  assert.deepEqual(
    composeSourceSplices("aaaa", [[{ start: 0, deleteCount: 1, insert: "" }]]),
    [{ start: 0, deleteCount: 1, insert: "" }],
  );
  assert.deepEqual(
    composeSourceSplices("aaaa", [
      [{ start: 0, deleteCount: 1, insert: "" }],
      [{ start: 2, deleteCount: 1, insert: "" }],
    ]),
    [
      { start: 0, deleteCount: 1, insert: "" },
      { start: 3, deleteCount: 1, insert: "" },
    ],
  );
});
test("seeded composition agrees with an independent per-character origin oracle", () => {
  let seed = 35171;
  const random = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 2 ** 32;
  };
  for (let sample = 0; sample < 1000; sample++) {
    const base = "aaaaabbbbb",
      cells = Array.from(base, (text, origin) => ({ text, origin })),
      transactions = [];
    for (let step = 0; step < 12; step++) {
      const start = Math.floor(random() * (cells.length + 1)),
        count = Math.floor(random() * Math.min(4, cells.length - start + 1)),
        insert = ["", "a", "bb", "Xa"][Math.floor(random() * 4)];
      transactions.push([{ start, deleteCount: count, insert }]);
      cells.splice(
        start,
        count,
        ...Array.from(insert, (text) => ({ text, origin: null })),
      );
    }
    const expected = [];
    let cursor = 0,
      insert = "";
    for (const cell of cells) {
      if (cell.origin === null) insert += cell.text;
      else {
        if (cell.origin > cursor || insert)
          expected.push({
            start: cursor,
            deleteCount: cell.origin - cursor,
            insert,
          });
        cursor = cell.origin + 1;
        insert = "";
      }
    }
    if (cursor < base.length || insert)
      expected.push({
        start: cursor,
        deleteCount: base.length - cursor,
        insert,
      });
    const actual = composeSourceSplices(base, transactions);
    assert.deepEqual(actual, expected, `seed35171 sample${sample}`);
    assert.equal(
      applySourceSplices(base, actual),
      cells.map((cell) => cell.text).join(""),
    );
  }
});
test("seeded raw alignments reconstruct exact observed bytes under bounded conservative envelopes", () => {
  let seed = 99151;
  const random = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 2 ** 32;
  };
  const alphabet = ["a", "b", "\n", "🙂"];
  for (let sample = 0; sample < 2000; sample++) {
    const text = () =>
      Array.from(
        { length: Math.floor(random() * 20) },
        () => alphabet[Math.floor(random() * alphabet.length)],
      ).join("");
    const before = text(),
      after = text();
    assert.equal(
      applySourceSplices(before, rawSourceDifferences(before, after)),
      after,
      `seed99151 sample${sample}`,
    );
  }
});
