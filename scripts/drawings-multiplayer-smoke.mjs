// Two real browsers co-edit one hosted drawing through the production shell, frame and /ws.
// Run after `npm run build`: npx --package=playwright node scripts/drawings-multiplayer-smoke.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { loadPlaywrightChromium, launchPlaywrightChromium } from "./playwright-runtime.mjs";
import { installCollaborationSmokeTransport } from "./collaboration-smoke-transport.mjs";
import { startCompanionGateway } from "../integrations/macos-companion/gateway.mjs";
const { createDrawing, initializeMemoryRoot } = await import(new URL("../dist/runtime/index.js", import.meta.url).href);
const { startJumpyBrainHttpServer } = await import(new URL("../dist/server/index.js", import.meta.url).href);

const root = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-drawings-multiplayer-"));
const key = "disposable-multiplayer-key";
const screenshots = process.env.JUMPYBRAIN_SMOKE_SCREENSHOT_DIR;
const file = path.join(root, "drawings", "Shared.excalidraw");
const onDisk = async () => JSON.parse(await readFile(file, "utf8"));
let server, browser, gateway, port = 0;
const start = async () => { server = await startJumpyBrainHttpServer({ root, apiKeys: [key], port, autoIndex: false }); port = Number(new URL(server.url).port); };

async function waitFor(check, message, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check().catch(() => false);
    if (value) return value;
    if (Date.now() > deadline) throw new Error("Timed out: " + message);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const canvas = (page) => page.frameLocator("#drawing-frame").locator("canvas.interactive");
const scene = (page) => page.evaluate(() => document.getElementById("drawing-frame").contentWindow.jumpyBrainDrawing.scene());
const ids = async (page) => (await scene(page))?.elements.map((element) => element.id).sort() ?? [];
const state = (page) => page.locator("#drawing-state").textContent();
async function open(context, token = key) {
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" && !/WebSocket|ERR_CONNECTION|Failed to load resource/.test(message.text())) errors.push(message.text() + " @ " + message.location().url + ":" + message.location().lineNumber); });
  const transport = await installCollaborationSmokeTransport(page);
  await page.goto(`${server.url}/?drawing=Shared#apiKey=${token}`);
  await page.waitForFunction(() => window.__jumpyBrainDrawingReady === true);
  await canvas(page).waitFor({ state: "visible" });
  await page.waitForTimeout(300);
  return { page, errors, transport };
}
async function drawRectangle(page, x, y, tool = "r") {
  const box = await canvas(page).boundingBox();
  await canvas(page).click({ position: { x: 5, y: box.height - 5 } });
  await page.keyboard.press(tool);
  // Keep x at 0.3 or more: the tool properties panel covers the left of the canvas.
  const left = box.x + box.width * x, top = box.y + box.height * y;
  await page.mouse.move(left, top);
  await page.mouse.down();
  await page.mouse.move(left + 80, top + 50, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
}
const same = async (a, b, count) => { const [left, right] = [await ids(a), await ids(b)]; return left.length === count && JSON.stringify(left) === JSON.stringify(right); };

try {
  if (screenshots) await mkdir(screenshots, { recursive: true });
  await initializeMemoryRoot(root);
  await createDrawing(root, "Shared");
  await start();
  browser = await launchPlaywrightChromium({ chromium: await loadPlaywrightChromium() });
  const contextA = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const contextB = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const alice = await open(contextA), bob = await open(contextB);

  // Presence: each sees the other in the header and as a canvas collaborator.
  await alice.page.locator("#drawing-people .note-participant").waitFor();
  await bob.page.locator("#drawing-people .note-participant").waitFor();
  await waitFor(async () => (await scene(alice.page)).collaborators === 1, "Alice's canvas lists Bob");
  const operator = await alice.page.locator("#drawing-people .note-participant").textContent();

  // Concurrent strokes from both converge, without any conflict dialog.
  const scrolled = await scene(alice.page);
  await Promise.all([drawRectangle(alice.page, 0.3, 0.3), drawRectangle(bob.page, 0.6, 0.6)]);
  await waitFor(() => same(alice.page, bob.page, 2), "both browsers show both rectangles");
  const converged = Date.now();
  assert.equal(await alice.page.locator("#drawing-notice").isHidden(), true, "no notice while co-editing");
  assert.equal(await bob.page.locator("#drawing-notice").isHidden(), true);
  const after = await scene(alice.page);
  assert.deepEqual([after.scrollX, after.scrollY], [scrolled.scrollX, scrolled.scrollY], "a remote change keeps the viewport");
  assert.equal(await alice.page.locator("#drawing-people .note-participant").textContent(), operator, "cursor updates keep the person's name");
  console.log("concurrent strokes converged");

  // Undo stays local: Alice's undo removes her rectangle (the left one) only, everywhere.
  const bobsRectangle = (await scene(bob.page)).elements.sort((a, b) => b.x - a.x)[0].id;
  await canvas(alice.page).click({ position: { x: 5, y: 500 } });
  // Selection changes are undo steps too; undo until Alice's own stroke is gone.
  for (let step = 0; step < 4 && (await ids(alice.page)).length === 2; step++) { await alice.page.keyboard.press("ControlOrMeta+z"); await alice.page.waitForTimeout(150); }
  await waitFor(() => same(alice.page, bob.page, 1), "Alice's undo reaches Bob");
  const remaining = await ids(alice.page);
  assert.deepEqual(remaining, [bobsRectangle], "undo never removes another person's stroke");
  console.log("local undo removed only the undoer's own stroke");

  // The canonical file follows within the flush window, and the shell says Saved.
  await waitFor(async () => JSON.stringify((await onDisk()).elements.map((element) => element.id).sort()) === JSON.stringify(remaining), "canonical file matches", 15_000);
  await waitFor(async () => await state(alice.page) === "Saved", "Alice sees Saved");
  console.log("canonical file written", Date.now() - converged, "ms after convergence");

  // An agent's whole-scene save with the hash it read merges into the open room.
  const read = await (await fetch(server.url + "/memories/all/drawings/Shared", { headers: { authorization: "Bearer " + key } })).json();
  const agentElement = { ...read.scene.elements[0], id: "agent-note", type: "ellipse", x: 40, y: 40, index: undefined };
  const put = await fetch(server.url + "/memories/all/drawings/Shared", { method: "PUT", headers: { authorization: "Bearer " + key, "content-type": "application/json", "if-match": read.contentHash },
    body: JSON.stringify({ scene: { ...read.scene, elements: [...read.scene.elements, agentElement] } }) });
  assert.equal(put.status, 200, await put.clone().text());
  await waitFor(async () => (await ids(alice.page)).includes("agent-note") && (await ids(bob.page)).includes("agent-note"), "the agent's element reaches both browsers");
  console.log("agent save merged into the live room");

  // The canvas background is shared and written to the file.
  await alice.page.frameLocator("#drawing-frame").getByTestId("main-menu-trigger").click();
  await alice.page.frameLocator("#drawing-frame").locator(".dropdown-menu .color-picker__button").nth(2).click();
  await alice.page.keyboard.press("Escape");
  const color = (await scene(alice.page)).background;
  assert.notEqual(color, "#ffffff", "Alice picked a background");
  await waitFor(async () => (await scene(bob.page)).background === color, "Bob's canvas takes Alice's background");
  await waitFor(async () => (await onDisk()).appState?.viewBackgroundColor === color, "the background reaches the file");
  console.log("background shared and saved");

  // Deleting a stroke with points (an arrow) reaches the other canvas; deletions travel slim.
  const shapes = (await ids(alice.page)).length;
  await drawRectangle(alice.page, 0.5, 0.15, "a");
  await waitFor(() => same(alice.page, bob.page, shapes + 1), "Bob sees Alice's arrow");
  for (let step = 0; step < 4 && (await ids(alice.page)).length === shapes + 1; step++) { await alice.page.keyboard.press("ControlOrMeta+z"); await alice.page.waitForTimeout(150); }
  await waitFor(() => same(alice.page, bob.page, shapes), "the deleted arrow leaves Bob's canvas");
  console.log("arrow deletion reached the other canvas");

  // Offline: Bob's connection drops and cannot reconnect yet. Editing pauses; nothing is stored locally.
  const heldHello = bob.transport.holdNextRequest("hello");
  bob.transport.disconnect();
  await bob.page.locator("#drawing-notice", { hasText: "Edits are paused" }).waitFor();
  assert.match(await state(bob.page), /Reconnecting/);
  assert.equal(await bob.page.frameLocator("#drawing-frame").locator(".excalidraw").evaluate((node) => node.classList.contains("excalidraw--view-mode")), true, "offline canvas is read only");
  assert.deepEqual(await bob.page.evaluate(() => Object.keys(localStorage).filter((name) => /drawing|excalidraw/i.test(name))), [], "no local drawing copy");
  if (screenshots) await bob.page.screenshot({ path: path.join(screenshots, "drawing-offline.png") });
  // Meanwhile Alice keeps drawing.
  const before = await ids(alice.page);
  await drawRectangle(alice.page, 0.45, 0.2);
  await waitFor(async () => (await ids(alice.page)).length === before.length + 1, "Alice drew while Bob was away");
  await heldHello.arrived; heldHello.release();
  await waitFor(() => same(alice.page, bob.page, before.length + 1), "Bob catches up after reconnecting");
  await bob.page.locator("#drawing-notice").waitFor({ state: "hidden" });
  console.log("reconnect converged and editing resumed");

  // A server restart starts a new epoch; both reopen from the canonical file and keep working.
  await waitFor(async () => (await onDisk()).elements.length === before.length + 1, "flushed before restart");
  await new Promise((resolve) => server.server.close(resolve));
  await waitFor(async () => /Reconnecting/.test(await state(alice.page)) && /Reconnecting/.test(await state(bob.page)), "both notice the server went away");
  await start();
  await waitFor(async () => await state(alice.page) === "Saved" && await state(bob.page) === "Saved", "both reconnect to the restarted server", 20_000);
  await drawRectangle(bob.page, 0.4, 0.7);
  await waitFor(() => same(alice.page, bob.page, before.length + 2), "edits flow after the restart");
  console.log("server restart recovered");

  // A reader watches live but cannot edit.
  const issued = await (await fetch(server.url + "/access", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ name: "Viewer", role: "reader" }) })).json();
  const contextC = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const carol = await open(contextC, issued.token);
  await waitFor(async () => (await ids(carol.page)).length === before.length + 2, "the reader sees the scene");
  assert.equal(await state(carol.page), "Read only");
  assert.equal(await carol.page.frameLocator("#drawing-frame").locator(".excalidraw").evaluate((node) => node.classList.contains("excalidraw--view-mode")), true);
  await drawRectangle(alice.page, 0.7, 0.25);
  await waitFor(async () => (await ids(carol.page)).length === before.length + 3, "the reader follows live edits");
  await alice.page.locator("#drawing-people .note-participant", { hasText: "Viewer" }).waitFor();
  console.log("reader watches live, read only");
  if (screenshots) { await alice.page.screenshot({ path: path.join(screenshots, "drawing-multiplayer-a.png") }); await bob.page.screenshot({ path: path.join(screenshots, "drawing-multiplayer-b.png") }); }

  // The Mac app shell: the real gateway bridges /ws for a local brain and for this hosted brain.
  {
    const local = path.join(root, "local-brain"), support = path.join(root, "support"), controlKey = randomBytes(32).toString("hex");
    await mkdir(local, { recursive: true }); await mkdir(support, { mode: 0o700 });
    await initializeMemoryRoot(local);
    await createDrawing(local, "Local sketch");
    const keys = new Map();
    gateway = await startCompanionGateway({ runtimeRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), directory: support, initialRoot: local, port: 0, controlKey,
      credentials: { get: async (ref) => keys.get(ref) ?? null, set: async (ref, value) => { keys.set(ref, value); }, delete: async (ref) => { keys.delete(ref); } } });
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const idle = () => page.waitForFunction(() => companionRegistered && !companionFrozen && companionState.phase === "idle");
    const ready = async () => { await page.waitForFunction(() => window.__jumpyBrainDrawingReady === true); await canvas(page).waitFor({ state: "visible" }); await page.waitForTimeout(300); };
    await page.goto(gateway.url + "/#companion=" + controlKey);
    await idle();
    const localId = gateway.state().activeId;
    await page.goto(gateway.url + "/?brain=" + localId + "&drawing=" + encodeURIComponent("Local sketch"));
    await idle(); await ready();
    await drawRectangle(page, 0.5, 0.4);
    await waitFor(async () => JSON.parse(await readFile(path.join(local, "drawings", "Local sketch.excalidraw"), "utf8")).elements.length === 1, "the local brain's file is written through its live room");
    await waitFor(async () => await state(page) === "Saved", "Mac shell shows Saved for the local brain");
    console.log("Mac shell edits a local brain drawing live");

    const writerKey = (await (await fetch(server.url + "/access", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ name: "Mac writer", role: "writer" }) })).json()).token;
    const control = (route, body) => fetch(gateway.url + route, { method: "POST", headers: { authorization: "Bearer " + controlKey, "content-type": "application/json" }, body: JSON.stringify(body) });
    const added = await (await control("/companion/profiles", { revision: gateway.state().revision, profile: { name: "Team", kind: "remote", url: server.url, key: writerKey } })).json();
    const remote = added.profiles.find((profile) => profile.kind === "remote");
    await page.goto(gateway.url + "/settings");
    await idle();
    await page.locator(".companion-profile").filter({ hasText: "Team" }).getByRole("button", { name: "Use this brain", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("brain") === remote.id);
    await idle();
    await page.goto(gateway.url + "/?brain=" + remote.id + "&drawing=Shared");
    await idle(); await ready();
    const shared = (await ids(alice.page)).length;
    await waitFor(async () => (await ids(page)).length === shared, "the Mac shell opens the hosted scene");
    await alice.page.locator("#drawing-people .note-participant", { hasText: "Mac writer" }).waitFor();
    await drawRectangle(page, 0.55, 0.75);
    await waitFor(async () => (await ids(alice.page)).length === shared + 1, "a Mac stroke reaches the browser");
    await drawRectangle(alice.page, 0.35, 0.8);
    await waitFor(() => same(alice.page, page, shared + 2), "a browser stroke reaches the Mac shell");
    if (screenshots) await page.screenshot({ path: path.join(screenshots, "drawing-multiplayer-mac.png") });
    assert.deepEqual(errors.filter((text) => !/unload is not allowed/.test(text)), [], "no page errors in the Mac shell");
    await context.close();
    console.log("Mac shell co-edits a hosted drawing through the gateway");
  }

  // Excalidraw itself adds a window "unload" listener (on mount and on view-mode changes); current Chromium reports it.
  for (const [label, { errors }] of Object.entries({ alice, bob, carol })) assert.deepEqual(errors.filter((text) => !/unload is not allowed/.test(text)), [], label + " page errors");
  console.log("drawings multiplayer smoke passed");
} finally {
  await browser?.close().catch(() => {});
  await gateway?.close?.().catch(() => {});
  if (server) await new Promise((resolve) => server.server.close(resolve)).catch(() => {});
  await rm(root, { recursive: true, force: true });
}
