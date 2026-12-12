import assert from "node:assert/strict";
import test from "node:test";
import { externalLineChanges } from "../dist/adapters/http-server/external-document-updates.js";

test("line hints handle additions, deletions, repeats, blank lines, and large notes in linear space", () => {
  assert.deepEqual(externalLineChanges("First\n\nLast", "First\n\nAdded\nLast").changed, [false, false, true, false]);
  assert.deepEqual(externalLineChanges("First\nDeleted\nLast", "First\nLast").changed, [false, false]);
  assert.deepEqual(externalLineChanges("Same\nSame", "Same\nSame\nSame").changed, [false, false, true]);
  assert.deepEqual(externalLineChanges("", "\n").changed, [false, false]);
  const large = Array.from({ length: 10000 }, (_, i) => String(i)).join("\n");
  const changes = externalLineChanges(large, large + "\nNew");
  assert.equal(changes.changed.filter(Boolean).length, 1);
});
