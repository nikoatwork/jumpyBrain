import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, realpath, rm, writeFile, utimes } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { initializeMemoryRoot } from "../dist/index.js";
import { createDrawing, readDrawing } from "../dist/app/drawings/index.js";
import { createDrawingHub, mergeDrawingElements, diffDrawingScene, normalizeDrawingElements, orderDrawingElements, incomingWins } from "../dist/app/drawings/index.js";
import { drawingBase, isOrderKey, nextOrderKey } from "../dist/core/drawings/merge.js";
import { createDrawingLiveSession } from "../dist/adapters/http-server/drawing-live-session.js";
import { createCollaborationClient, observeLiveRequests } from "../dist/adapters/http-server/collaboration-client.js";
import { startJumpyBrainHttpServer } from "../dist/adapters/http-server/index.js";

const rect = (id, version, extra = {}) => ({ id, type: "rectangle", x: 0, y: 0, width: 10, height: 10, version, versionNonce: 100, index: "a0", isDeleted: false, ...extra });

// The shipped Excalidraw rule, read from the pinned package, so an upgrade that changes it fails here.
const bundle = await readFile(new URL("../node_modules/@excalidraw/excalidraw/dist/dev/index.js", import.meta.url), "utf8");
const source = /^var shouldDiscardRemoteElement = [\s\S]*?^};/m.exec(bundle)[0];
const shouldDiscardRemoteElement = new Function(source.replace(/^var /, "") + "\nreturn shouldDiscardRemoteElement;")();

async function root(t) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "jumpy-drawings-live-")));
  await initializeMemoryRoot(directory);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));

test("the server merge rule matches Excalidraw's reconcile rule", () => {
  const cases = [[1, 5, 2, 9], [3, 5, 2, 1], [2, 5, 2, 9], [2, 9, 2, 5], [7, 1, 7, 1]];
  for (const [storedVersion, storedNonce, incomingVersion, incomingNonce] of cases) {
    const stored = rect("a", storedVersion, { versionNonce: storedNonce }), incoming = rect("a", incomingVersion, { versionNonce: incomingNonce });
    const packageKeepsLocal = shouldDiscardRemoteElement({}, stored, incoming);
    // Identical version and nonce are the same edit: either copy is the result.
    if (storedVersion === incomingVersion && storedNonce === incomingNonce) assert.equal(incomingWins(stored, incoming), false);
    else assert.equal(incomingWins(stored, incoming), !packageKeepsLocal, JSON.stringify([storedVersion, storedNonce, incomingVersion, incomingNonce]));
  }
  assert.equal(incomingWins(undefined, rect("a", 1)), true);
});

test("element merge keeps concurrent edits, resolves ties and orders by index", () => {
  const stored = new Map([["a", rect("a", 2)], ["b", rect("b", 2, { index: "a1" })]]);
  // Two people moved different elements.
  assert.deepEqual(mergeDrawingElements(stored, [rect("a", 3, { x: 5 })]).map(e => e.x), [5]);
  assert.deepEqual(mergeDrawingElements(stored, [rect("b", 3, { x: 7, index: "a1" })]).map(e => e.x), [7]);
  // Same element, same version: the lower nonce wins wherever it arrives first.
  const low = rect("a", 4, { versionNonce: 1, x: 1 }), high = rect("a", 4, { versionNonce: 2, x: 2 });
  const one = new Map(), two = new Map();
  mergeDrawingElements(one, [low]); mergeDrawingElements(one, [high]);
  mergeDrawingElements(two, [high]); mergeDrawingElements(two, [low]);
  assert.equal(one.get("a").x, 1); assert.equal(two.get("a").x, 1);
  // Delete versus an older edit: the tombstone's higher version wins; a later re-add wins over it.
  mergeDrawingElements(stored, [rect("b", 5, { isDeleted: true, index: "a1" })]);
  assert.deepEqual(mergeDrawingElements(stored, [rect("b", 4, { x: 9, index: "a1" })]), []);
  assert.equal(stored.get("b").isDeleted, true);
  assert.equal(mergeDrawingElements(stored, [rect("b", 6, { index: "a1" })]).length, 1);
  assert.deepEqual(orderDrawingElements([rect("z", 1, { index: "a2" }), rect("y", 1, { index: "a1" }), rect("x", 1, { index: "a1" })]).map(e => e.id), ["x", "y", "z"]);
});

test("legacy elements gain versions, nonces and valid order keys without moving", () => {
  assert.equal(nextOrderKey(undefined), "a0");
  assert.equal(nextOrderKey("a9"), "aA");
  assert.equal(nextOrderKey("az"), "b00");
  assert.equal(nextOrderKey("a5V"), "a6");
  assert.equal(isOrderKey("a0"), true); assert.equal(isOrderKey("a00"), false); assert.equal(isOrderKey("b0"), false);
  const legacy = [{ id: "one", type: "text" }, null, { id: "two", type: "text", version: 3 }, { id: "one", type: "line" }];
  const { elements, changed } = normalizeDrawingElements(legacy);
  assert.equal(changed, true);
  assert.deepEqual(elements.map(e => [e.id, e.type, e.index]), [["two", "text", "a0"], ["one", "line", "a1"]]);
  assert.equal(elements[0].version, 3);
  assert.equal(normalizeDrawingElements(legacy).elements[1].versionNonce, elements[1].versionNonce, "nonces are stable across loads");
  const keys = normalizeDrawingElements(Array.from({ length: 70 }, (_, i) => ({ id: "e" + i, version: 1, versionNonce: 1 }))).elements.map(e => e.index);
  assert.deepEqual([...keys].sort(), keys, "generated keys sort in file order");
  assert.equal(normalizeDrawingElements(elements).changed, false);
});

test("a whole-scene write merges three ways against the scene its writer started from", () => {
  const start = [rect("keep", 1), rect("edit", 1, { index: "a1" }), rect("gone", 1, { index: "a2" }), rect("human", 1, { index: "a3" })];
  const base = drawingBase(start);
  const stored = new Map(start.map(e => [e.id, { ...e }]));
  // Meanwhile a person moved "human" and drew "fresh".
  mergeDrawingElements(stored, [rect("human", 2, { index: "a3", x: 50 }), rect("fresh", 1, { index: "a4" })]);
  // The agent changed "edit", removed "gone", added "new" without bookkeeping, and carried an old "human".
  const written = [rect("keep", 1), rect("edit", 1, { index: "a1", x: 99 }), rect("human", 1, { index: "a3" }), { id: "new", type: "ellipse" }];
  const changes = diffDrawingScene(stored, base, written);
  assert.deepEqual(changes.map(e => [e.id, Boolean(e.isDeleted)]).sort(), [["edit", false], ["gone", true], ["new", false]]);
  mergeDrawingElements(stored, changes);
  assert.equal(stored.get("edit").x, 99);
  assert.equal(stored.get("human").x, 50, "an unchanged stale copy leaves the newer live edit");
  assert.equal(stored.get("fresh").isDeleted, false, "elements added after the base are not deleted");
  assert.equal(stored.get("gone").isDeleted, true);
  assert.ok(stored.get("new").index > "a4", "a new element without a key goes on top");
});

function hubWith(directory, options = {}) {
  const hub = createDrawingHub({ root: directory, flushQuietMs: 20, flushMaxMs: 80, observeIntervalMs: 0, ...options });
  const writer = { id: "w", name: "Writer", role: "writer" }, reader = { id: "r", name: "Reader", role: "reader" };
  const join = async (principal, clientId) => {
    const events = [];
    const opened = await hub.open("Plan", principal, clientId, event => events.push(event));
    return { ...opened, events, principal, clientId };
  };
  return { hub, writer, reader, join };
}

test("a room merges updates, rebroadcasts only to others and writes the canonical file back", async t => {
  const directory = await root(t);
  await createDrawing(directory, "Plan", { type: "excalidraw", version: 2, source: "test", elements: [{ id: "legacy", type: "rectangle" }], appState: { viewBackgroundColor: "#fff" }, files: {} });
  const { hub, writer, reader, join } = hubWith(directory);
  t.after(() => hub.close());
  const alice = await join(writer, "alice"), bob = await join(writer, "bob");
  assert.equal(alice.snapshot.elements[0].version, 1, "legacy elements are normalized on load");
  assert.deepEqual(bob.snapshot.collaborators.map(c => c.clientId), ["alice", "bob"]);
  assert.equal(alice.events.at(-1).state, "joined");
  assert.equal(alice.events.at(-1).displayName, "Writer");
  assert.equal(alice.events.at(-1).name, "Plan", "an event's name is always the drawing");
  const reply = hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [rect("new", 1, { index: "a1" })] }, writer);
  assert.equal(reply.accepted, 1);
  assert.equal(alice.events.filter(e => e.event === "drawing").length, 0, "no echo to the sender");
  const delta = bob.events.find(e => e.event === "drawing");
  assert.deepEqual(delta.elements.map(e => e.id), ["new"]);
  assert.equal(delta.actor.name, "Writer");
  // A stale update is refused and the sender gets the winner back.
  hub.update({ name: "Plan", clientId: "bob", epoch: alice.snapshot.epoch, elements: [rect("new", 3, { index: "a1", x: 3 })] }, writer);
  const stale = hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [rect("new", 2, { index: "a1", x: 2 })] }, writer);
  assert.equal(stale.accepted, 0);
  assert.equal(stale.stale[0].x, 3);
  assert.throws(() => hub.update({ name: "Plan", clientId: "alice", epoch: "old", elements: [] }, writer), { code: "drawing_epoch" });
  const watcher = await join(reader, "carol");
  assert.throws(() => hub.update({ name: "Plan", clientId: "carol", epoch: watcher.snapshot.epoch, elements: [rect("x", 1)] }, reader), { code: "read_only" });
  assert.throws(() => hub.putFiles({ name: "Plan", clientId: "carol", files: [] }, reader), { code: "read_only" });
  assert.throws(() => hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [{ id: "bad" }] }, writer), { code: "invalid_drawing" });
  await settle(150);
  const saved = await readDrawing(directory, "Plan");
  assert.deepEqual(saved.scene.elements.map(e => e.id), ["legacy", "new"]);
  assert.equal(saved.scene.elements[1].x, 3);
  assert.equal(saved.scene.elements[0].index, "a0", "normalization was written back");
  assert.equal(saved.scene.appState.viewBackgroundColor, "#fff");
  assert.ok(bob.events.some(e => e.event === "drawing.saved" && e.contentHash === saved.contentHash), "everyone hears the write");
  // Deletes reach the file as absence; the room keeps the tombstone for late joiners.
  hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [rect("new", 4, { index: "a1", isDeleted: true })] }, writer);
  await settle(150);
  assert.deepEqual((await readDrawing(directory, "Plan")).scene.elements.map(e => e.id), ["legacy"]);
  const late = await join(writer, "dave");
  assert.equal(late.snapshot.elements.find(e => e.id === "new").isDeleted, true);
  // Pointers are relayed but rate limited, and never written.
  assert.equal(hub.pointer({ name: "Plan", clientId: "alice", pointer: { x: 1, y: 2 }, button: "down" }).dropped, false);
  assert.equal(hub.pointer({ name: "Plan", clientId: "alice", pointer: { x: 1, y: 3 } }).dropped, true);
  assert.deepEqual(bob.events.filter(e => e.state === "pointer").map(e => e.pointer), [{ x: 1, y: 2, tool: "pointer" }]);
});

test("images are stored once, fetched by id and bounded", async t => {
  const directory = await root(t);
  await createDrawing(directory, "Plan");
  const { hub, writer, join } = hubWith(directory);
  t.after(() => hub.close());
  const alice = await join(writer, "alice"), bob = await join(writer, "bob");
  const file = { id: "img1", mimeType: "image/png", dataURL: "data:image/png;base64,AAAA", created: 1 };
  assert.equal(hub.putFiles({ name: "Plan", clientId: "alice", files: [file] }, writer).stored, 1);
  assert.equal(hub.putFiles({ name: "Plan", clientId: "alice", files: [file] }, writer).stored, 0, "add-only by id");
  assert.deepEqual(bob.events.find(e => e.event === "drawing.files").fileIds, ["img1"]);
  assert.deepEqual(hub.getFiles({ name: "Plan", clientId: "bob", ids: ["img1", "nope"] }), { files: [file], missing: ["nope"], deferred: [] });
  assert.throws(() => hub.putFiles({ name: "Plan", clientId: "alice", files: [{ ...file, id: "big", dataURL: "data:" + "x".repeat(2_600_000) }] }, writer), { code: "drawing_too_large" });
  hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [rect("pic", 1, { type: "image", fileId: "img1" })] }, writer);
  await settle(150);
  assert.deepEqual(Object.keys((await readDrawing(directory, "Plan")).scene.files), ["img1"], "only referenced images are written");
});

test("agent saves and external edits merge into an open room instead of conflicting", async t => {
  const directory = await root(t);
  const created = await createDrawing(directory, "Plan", { type: "excalidraw", elements: [rect("a", 1), rect("b", 1, { index: "a1" })] });
  const { hub, writer, join } = hubWith(directory, { observeIntervalMs: 20 });
  t.after(() => hub.close());
  const alice = await join(writer, "alice");
  hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [rect("a", 2, { x: 40 })] }, writer);
  // The agent read before Alice's move and edits "b" only.
  const record = await hub.save("Plan", { type: "excalidraw", elements: [rect("a", 1), rect("b", 1, { index: "a1", x: 77 })] }, created.contentHash, "Agent");
  assert.deepEqual(record.scene.elements.map(e => [e.id, e.x]), [["a", 40], ["b", 77]]);
  const agentEvent = alice.events.find(e => e.event === "drawing" && e.actor.kind === "agent");
  assert.deepEqual(agentEvent.elements.map(e => e.id), ["b"]);
  await assert.rejects(hub.save("Plan", { type: "excalidraw", elements: [] }, "sha256:" + "0".repeat(64)), { code: "drawing_conflict" });
  // Someone edits the file outside the server.
  const file = path.join(directory, "drawings", "Plan.excalidraw");
  const onDisk = JSON.parse(await readFile(file, "utf8"));
  onDisk.elements.push(rect("outside", 1, { index: "a5" }));
  await writeFile(file, JSON.stringify(onDisk));
  await utimes(file, new Date(), new Date(Date.now() + 5000));
  await settle(200);
  assert.ok(alice.events.some(e => e.event === "drawing" && e.actor.kind === "external" && e.elements.some(el => el.id === "outside")));
  hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [rect("c", 1, { index: "a9" })] }, writer);
  await settle(200);
  assert.deepEqual((await readDrawing(directory, "Plan")).scene.elements.map(e => e.id), ["a", "b", "outside", "c"]);
});

test("viewing never rewrites a legacy file, an unchanged save keeps live edits, and the background is shared", async t => {
  const directory = await root(t);
  // No versions and no order keys: the room fills them in memory only.
  const created = await createDrawing(directory, "Plan", { type: "excalidraw", elements: [{ id: "a", type: "rectangle", x: 0 }, { id: "b", type: "rectangle", x: 0 }], appState: { viewBackgroundColor: "#fff" } });
  const bytes = await readFile(path.join(directory, "drawings", "Plan.excalidraw"), "utf8");
  const { hub, writer, reader, join } = hubWith(directory);
  t.after(() => hub.close());
  const watcher = await join(reader, "carol");
  await hub.flushAll(); await settle(100);
  assert.equal(await readFile(path.join(directory, "drawings", "Plan.excalidraw"), "utf8"), bytes, "a reader's open writes nothing");
  await assert.rejects(join({ id: "someone-else", role: "writer" }, "carol"), { code: "invalid_request" });
  const alice = await join(writer, "alice");
  const moved = { ...alice.snapshot.elements.find(e => e.id === "a"), version: 2, versionNonce: 5, x: 40 };
  hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [moved], appState: { viewBackgroundColor: "#ffc9c9" } }, writer);
  assert.deepEqual(watcher.events.find(e => e.event === "drawing").appState, { viewBackgroundColor: "#ffc9c9" });
  // An agent writes back the legacy file it read, unchanged except "b".
  const scene = JSON.parse(bytes);
  scene.elements[1].x = 9;
  const record = await hub.save("Plan", scene, created.contentHash, "Agent");
  assert.deepEqual(record.scene.elements.map(e => [e.id, e.x]), [["a", 40], ["b", 9]], "the unchanged legacy element keeps the live move");
  assert.equal(record.scene.appState.viewBackgroundColor, "#ffc9c9", "an agent that kept the old background does not revert it");
  scene.appState.viewBackgroundColor = "#a5d8ff";
  const painted = await hub.save("Plan", scene, record.contentHash, "Agent");
  assert.equal(painted.scene.appState.viewBackgroundColor, "#a5d8ff", "an agent that changed it wins");
  // Growth past the canonical limit is refused before anyone sees it; shrinking still works.
  const huge = rect("huge", 1, { index: "a5", points: Array.from({ length: 300_000 }, (_, i) => [i, i]) });
  assert.throws(() => hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [huge] }, writer), { code: "drawing_too_large" });
  assert.equal(hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [{ ...moved, version: 3, isDeleted: true }] }, writer).accepted, 1);
});

test("budgets count written bytes, tombstones stay small, names follow the file and renames hold their destination", async t => {
  const directory = await root(t);
  const created = await createDrawing(directory, "Plan");
  const { hub, writer, join } = hubWith(directory, { flushQuietMs: 10_000, flushMaxMs: 10_000 });
  t.after(() => hub.close());
  const alice = await join(writer, "alice");
  const update = elements => hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements }, writer);
  // Under the frame limit in characters, over the budget in UTF-8 bytes.
  assert.throws(() => update([rect("wide", 1, { type: "text", text: "界".repeat(1_000_000) })]), { code: "drawing_too_large" });
  update([rect("big", 1, { points: Array.from({ length: 2000 }, (_, i) => [i, i]) })]);
  update([rect("big", 2, { isDeleted: true })]);
  const late = await join(writer, "bob");
  assert.deepEqual(Object.keys(late.snapshot.elements.find(e => e.id === "big")).sort(), ["id", "index", "isDeleted", "type", "version", "versionNonce"], "a tombstone keeps only what merging needs");
  // A deleted image's bytes no longer count against the file.
  const image = id => ({ id, mimeType: "image/png", dataURL: "data:image/png;base64," + "A".repeat(2_400_000) });
  hub.putFiles({ name: "Plan", clientId: "alice", files: [image("one")] }, writer);
  update([rect("pic", 1, { type: "image", fileId: "one", index: "a1" })]);
  update([rect("pic", 2, { type: "image", fileId: "one", index: "a1", isDeleted: true })]);
  assert.equal(hub.putFiles({ name: "Plan", clientId: "alice", files: [image("two")] }, writer).stored, 1);
  assert.equal(update([rect("pic2", 1, { type: "image", fileId: "two", index: "a2" })]).accepted, 1);
  // Pointing an element at a cached image counts that image, even when the element does not grow.
  update([rect("pic3", 1, { type: "image", fileId: "two", index: "a3" })]);
  assert.throws(() => update([rect("pic3", 2, { type: "image", fileId: "one", index: "a3" })]), { code: "drawing_too_large" });
  // The update that sets a background hears the winner.
  assert.deepEqual(hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [], appState: { viewBackgroundColor: "#eee" } }, writer).appState, { viewBackgroundColor: "#eee" });
  // Another spelling of the name joins the same room.
  const other = await hub.open("plan", writer, "carol", () => {});
  assert.equal(other.snapshot.name, "Plan");
  assert.equal(other.snapshot.epoch, alice.snapshot.epoch);
  // Opening the new name while the rename is still rewriting mentions waits for the moved room.
  const { renameDrawing } = await import("../dist/app/drawings/index.js");
  let opening;
  await hub.rename("Plan", "Roadmap", created.contentHash, async hash => {
    const moved = await renameDrawing(directory, "Plan", "Roadmap", hash);
    opening = hub.open("roadmap", writer, "dave", () => {});
    await settle(30);
    return moved;
  });
  assert.equal((await opening).snapshot.epoch, alice.snapshot.epoch, "the newcomer joins the renamed room");
});

test("a file deleted right after the room's own write closes the room", async t => {
  const directory = await root(t);
  await createDrawing(directory, "Plan");
  const { hub, writer, join } = hubWith(directory, { observeIntervalMs: 20 });
  t.after(() => hub.close());
  const alice = await join(writer, "alice");
  hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [rect("a", 1)] }, writer);
  await hub.flushAll();
  await rm(path.join(directory, "drawings", "Plan.excalidraw"));
  await settle(150);
  assert.ok(alice.events.some(e => e.event === "drawing.deleted"));
  assert.equal(await hub.isOpen("Plan"), false);
});

test("rename and delete settle pending edits, follow the room and tell everyone", async t => {
  const directory = await root(t);
  const created = await createDrawing(directory, "Plan");
  const { hub, writer, join } = hubWith(directory, { flushQuietMs: 10_000, flushMaxMs: 10_000 });
  t.after(() => hub.close());
  const alice = await join(writer, "alice"), bob = await join(writer, "bob");
  hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [rect("a", 1)] }, writer);
  const { renameDrawing, deleteDrawing } = await import("../dist/app/drawings/index.js");
  // The person's hash predates their pending edit; the room accepts it.
  const renamed = await hub.rename("Plan", "Roadmap", created.contentHash, hash => renameDrawing(directory, "Plan", "Roadmap", hash));
  assert.equal(renamed.name, "Roadmap");
  assert.deepEqual(renamed.scene.elements.map(e => e.id), ["a"], "pending edits were written before the rename");
  assert.deepEqual(bob.events.find(e => e.event === "drawing.renamed"), { event: "drawing.renamed", name: "Plan", nextName: "Roadmap" });
  assert.equal(hub.update({ name: "Roadmap", clientId: "bob", epoch: alice.snapshot.epoch, elements: [rect("b", 1, { index: "a1" })] }, writer).accepted, 1);
  await assert.rejects(hub.remove("Roadmap", "sha256:" + "1".repeat(64), hash => deleteDrawing(directory, "Roadmap", hash)), { code: "drawing_conflict" });
  await hub.remove("Roadmap", renamed.contentHash, hash => deleteDrawing(directory, "Roadmap", hash));
  assert.ok(alice.events.some(e => e.event === "drawing.deleted" && e.name === "Roadmap"));
  assert.equal(await hub.isOpen("Roadmap"), false);
  await assert.rejects(readDrawing(directory, "Roadmap"), { code: "drawing_missing" });
});

test("the last person out writes pending edits and the room is released", async t => {
  const directory = await root(t);
  await createDrawing(directory, "Plan");
  const { hub, writer, join } = hubWith(directory, { flushQuietMs: 10_000, flushMaxMs: 10_000 });
  t.after(() => hub.close());
  const alice = await join(writer, "alice");
  hub.update({ name: "Plan", clientId: "alice", epoch: alice.snapshot.epoch, elements: [rect("a", 1)] }, writer);
  alice.dispose();
  await settle(100);
  assert.equal(await hub.isOpen("Plan"), false);
  assert.deepEqual((await readDrawing(directory, "Plan")).scene.elements.map(e => e.id), ["a"]);
  const again = await join(writer, "alice");
  assert.notEqual(again.snapshot.epoch, alice.snapshot.epoch, "a reloaded room has a new epoch");
});

async function liveServer(t) {
  const directory = await root(t);
  const server = await startJumpyBrainHttpServer({ root: directory, apiKeys: ["owner-key"], port: 0, autoIndex: false });
  t.after(() => new Promise(resolve => server.server.close(resolve)));
  return { directory, server };
}
async function socket(t, url, token) {
  const ws = new WebSocket(url.replace(/^http/, "ws") + "/ws");
  t.after(() => ws.terminate());
  await once(ws, "open");
  let serial = 0;
  const pending = new Map(), events = [];
  ws.on("message", data => {
    const message = JSON.parse(data.toString());
    if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); } else if (message.event) events.push(message);
  });
  const call = (method, params) => new Promise(resolve => { const id = "r" + ++serial; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const hello = await call("hello", { token, protocol: 2 });
  assert.equal(hello.ok, true, JSON.stringify(hello));
  return { ws, call, events };
}

test("two sockets co-edit one drawing over /ws and HTTP saves merge into the room", async t => {
  const { directory, server } = await liveServer(t);
  const created = await createDrawing(directory, "Plan");
  const alice = await socket(t, server.url, "owner-key"), bob = await socket(t, server.url, "owner-key");
  const one = await alice.call("drawing.open", { name: "Plan", clientId: "alice" });
  const two = await bob.call("drawing.open", { name: "Plan", clientId: "bob" });
  assert.equal(one.ok, true); assert.equal(one.result.epoch, two.result.epoch);
  const [a, b] = await Promise.all([
    alice.call("drawing.update", { name: "Plan", clientId: "alice", epoch: one.result.epoch, elements: [rect("from-alice", 1)] }),
    bob.call("drawing.update", { name: "Plan", clientId: "bob", epoch: two.result.epoch, elements: [rect("from-bob", 1, { index: "a1" })] }),
  ]);
  assert.equal(a.result.accepted + b.result.accepted, 2);
  await settle(50);
  assert.deepEqual(alice.events.filter(e => e.event === "drawing").flatMap(e => e.elements.map(el => el.id)), ["from-bob"]);
  assert.deepEqual(bob.events.filter(e => e.event === "drawing").flatMap(e => e.elements.map(el => el.id)), ["from-alice"]);
  assert.equal((await alice.call("drawing.update", { name: "Other", clientId: "alice", epoch: "x", elements: [] })).error.code, "drawing_not_open");
  // An agent's HTTP PUT with an older hash merges and is pushed to both.
  const put = await fetch(server.url + "/memories/all/drawings/Plan", { method: "PUT", headers: { authorization: "Bearer owner-key", "content-type": "application/json", "if-match": created.contentHash },
    body: JSON.stringify({ scene: { type: "excalidraw", elements: [rect("from-agent", 1, { index: "a5" })] } }) });
  assert.equal(put.status, 200, await put.clone().text());
  const record = await put.json();
  assert.deepEqual(record.scene.elements.map(e => e.id).sort(), ["from-agent", "from-alice", "from-bob"]);
  await settle(50);
  assert.ok(alice.events.some(e => e.event === "drawing" && e.actor.kind === "agent"));
  assert.ok(bob.events.some(e => e.event === "drawing.saved" && e.contentHash === record.contentHash));
  // Rename over HTTP with the hash the shell last saw; sockets follow the new name.
  const patch = await fetch(server.url + "/memories/all/drawings/Plan", { method: "PATCH", headers: { authorization: "Bearer owner-key", "content-type": "application/json", "if-match": record.contentHash },
    body: JSON.stringify({ name: "Roadmap" }) });
  assert.equal(patch.status, 200);
  await settle(30);
  assert.ok(bob.events.some(e => e.event === "drawing.renamed" && e.nextName === "Roadmap"));
  const after = await bob.call("drawing.update", { name: "Roadmap", clientId: "bob", epoch: two.result.epoch, elements: [rect("late", 1, { index: "a7" })] });
  assert.equal(after.ok, true, JSON.stringify(after));
  // Closing the socket releases the room once everyone left, writing pending edits.
  alice.ws.close(); bob.ws.close();
  await settle(150);
  assert.ok((await readDrawing(directory, "Roadmap")).scene.elements.some(e => e.id === "late"));
});

test("a server without live drawings is named as the reason a drawing cannot open", async t => {
  const refusals = {
    // 0.3.29–0.3.34 answer an unknown drawing method with the bare code.
    old: { code: "invalid_request", message: "invalid_request" },
    unsupported: { code: "unknown_method", message: "unknown_method" },
    explained: { code: "invalid_request", message: "This client ID is in use." },
  };
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(server, "listening");
  t.after(() => { for (const socket of server.clients) socket.terminate(); server.close(); });
  server.on("connection", socket => socket.on("message", raw => {
    const { id, method, params } = JSON.parse(raw);
    socket.send(JSON.stringify(method === "hello" ? { id, ok: true, result: { protocol: 2, principal: { id: "w", role: "writer" } } } : { id, ok: false, error: refusals[params.name] }));
  }));
  const open = async name => {
    let session;
    const error = await new Promise(resolve => {
      const unexpected = () => assert.fail("the drawing must not open");
      session = createDrawingLiveSession({ name, connection: async () => ({ url: `ws://127.0.0.1:${server.address().port}`, scope: name }), onStatus() {}, onSnapshot: unexpected,
        onRemote() {}, onAcknowledged() {}, onFiles() {}, onPresence() {}, onRenamed() {}, onDeleted: unexpected, onError: resolve });
    });
    session.close();
    return error;
  };
  // The December 15 failure left no trace in the support log; now it names the request and the code.
  const outcomes = [];
  observeLiveRequests(outcome => outcomes.push(outcome));
  t.after(() => observeLiveRequests(undefined));
  for (const name of ["old", "unsupported"]) {
    const error = await open(name);
    assert.equal(error.code, "server_outdated");
    assert.match(error.message, /server runs an older jumpyBrain version\. Update the server/);
  }
  assert.deepEqual(await open("explained"), refusals.explained);
  assert.deepEqual(outcomes.filter(({ method }) => method === "drawing.open").map(({ code }) => code), ["invalid_request", "unknown_method", "invalid_request"]);
  assert.ok(outcomes.filter(({ method }) => method === "hello").every(({ code }) => code === undefined));
  assert.doesNotMatch(JSON.stringify(outcomes), /client ID is in use/);
  // An accepted hello this page cannot use is a failure too, not a healthy connection.
  const url = `ws://127.0.0.1:${server.address().port}`;
  await new Promise(resolve => {
    const client = createCollaborationClient({ url, scope: "other", expectedBrainId: "another-brain", onState: state => { if (state === "blocked") { client.dispose(); resolve(); } } });
    client.connect();
  });
  assert.deepEqual([outcomes.at(-1).method, outcomes.at(-1).code], ["hello", "root_changed"]);
  // A connection lost during an edit names the edit as well as the outage.
  server.removeAllListeners("connection");
  server.on("connection", socket => socket.on("message", raw => {
    const { id, method } = JSON.parse(raw);
    if (method === "hello") socket.send(JSON.stringify({ id, ok: true, result: { protocol: 2, principal: { id: "w", role: "writer" } } })); else socket.terminate();
  }));
  outcomes.length = 0;
  const lost = await new Promise(resolve => {
    const client = createCollaborationClient({ url, scope: "lost", onState: state => { if (state === "ready") client.request("drawing.update", {}).catch(error => { client.dispose(); resolve(error); }); } });
    client.connect();
  });
  assert.equal(lost.code, "unconfirmed");
  assert.deepEqual(outcomes.filter(({ code }) => code).map(({ method, code }) => `${method}:${code}`), ["hello:offline", "drawing.update:unconfirmed"]);
});

test("a save that fails after everybody left is still reported to the host", async t => {
  const directory = await root(t), failures = [];
  await createDrawing(directory, "Plan");
  const { hub, writer, join } = hubWith(directory, { enqueueWrite: async () => { throw Object.assign(new Error("private path"), { code: "drawing_failed" }); }, onSaveFailure: code => failures.push(code) });
  const a = await join(writer, "a");
  hub.update({ name: "Plan", clientId: "a", epoch: a.snapshot.epoch, elements: [rect("one", 1, { index: "a1" })] }, writer);
  a.dispose(); await hub.flushAll();
  assert.ok(failures.length); assert.ok(failures.every(code => code === "drawing_failed"));
  // Edits are also lost when the file disappears before they are written, whether the save or the file check notices first.
  for (const observeIntervalMs of [0, 20]) {
    failures.length = 0;
    await createDrawing(directory, "Gone");
    const other = createDrawingHub({ root: directory, flushQuietMs: 10_000, flushMaxMs: 10_000, observeIntervalMs, onSaveFailure: code => failures.push(code) });
    const b = await other.open("Gone", writer, "b", () => {});
    other.update({ name: "Gone", clientId: "b", epoch: b.snapshot.epoch, elements: [rect("one", 1, { index: "a1" })] }, writer);
    await rm(path.join(directory, "drawings", "Gone.excalidraw"));
    if (observeIntervalMs) await settle(200);
    await other.flushAll(); await other.close();
    assert.deepEqual(failures, ["drawing_missing"]);
  }
});
