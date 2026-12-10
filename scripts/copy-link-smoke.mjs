// Copy link for drawings and notes: real clipboard writes, the copied address opened by a
// separately signed-in teammate, behind a reverse proxy that publishes the brain under a
// path prefix, and in the Mac app shell (real gateway) for remote and local brains.
// Run after `npm run build`: npx --package=playwright node scripts/copy-link-smoke.mjs
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadPlaywrightChromium, launchPlaywrightChromium } from "./playwright-runtime.mjs";
import { startCompanionGateway } from "../integrations/macos-companion/gateway.mjs";
const { createDrawing, initializeMemoryRoot } = await import(new URL("../dist/runtime/index.js", import.meta.url).href);
const { startJumpyBrainHttpServer } = await import(new URL("../dist/server/index.js", import.meta.url).href);

const root = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-copy-link-smoke-"));
const key = "disposable-copy-link-key", prefix = "/team";
const noteId = "mem_90000000-0000-4000-8000-0000000000e1";
const drawingName = "System map";
const screenshots = process.env.JUMPYBRAIN_SMOKE_SCREENSHOT_DIR;
const shoot = (page, name) => screenshots ? page.screenshot({ path: path.join(screenshots, name + ".png") }) : null;
const emptyScene = { type: "excalidraw", version: 2, source: "fixture", elements: [], appState: {}, files: {} };
let server, proxy, browser, gateway;

// A reverse proxy that publishes the brain under /team and strips it, as a VPS deployment does.
function startPrefixProxy(upstreamPort) {
  const strip = (url) => url === prefix ? "/" : url.startsWith(prefix + "/") || url.startsWith(prefix + "?") ? url.slice(prefix.length) || "/" : null;
  const target = http.createServer((request, response) => {
    const route = strip(request.url);
    if (route === null) { response.writeHead(404).end(); return; }
    const upstream = http.request({ host: "127.0.0.1", port: upstreamPort, method: request.method, path: route, headers: request.headers }, (reply) => {
      response.writeHead(reply.statusCode, reply.headers); reply.pipe(response);
    });
    upstream.on("error", () => response.destroy());
    request.pipe(upstream);
  });
  target.on("upgrade", (request, socket, head) => {
    const route = strip(request.url);
    if (route === null) { socket.destroy(); return; }
    const upstream = net.connect(upstreamPort, "127.0.0.1", () => {
      let raw = `${request.method} ${route} HTTP/1.1\r\n`;
      for (let index = 0; index < request.rawHeaders.length; index += 2) raw += `${request.rawHeaders[index]}: ${request.rawHeaders[index + 1]}\r\n`;
      upstream.write(raw + "\r\n"); upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on("error", () => socket.destroy()); socket.on("error", () => upstream.destroy());
  });
  return new Promise((resolve) => target.listen(0, "127.0.0.1", () => resolve(target)));
}
const drawingReady = (page) => page.waitForFunction(() => window.__jumpyBrainDrawingReady === true);
async function clipboardAfter(page, selector) {
  await page.evaluate(() => navigator.clipboard.writeText("before"));
  await page.locator(selector).click();
  await page.waitForFunction(() => navigator.clipboard.readText().then(text => text !== "before"));
  return page.evaluate(() => navigator.clipboard.readText());
}
async function toastText(page) {
  await page.locator("#app-toast").waitFor({ state: "visible" });
  const text = await page.locator("#toast-message").textContent();
  await page.locator("#toast-close").click().catch(() => {});
  return text;
}
async function expectCopyLinkControl(page, selector) {
  const control = page.locator(selector);
  assert.equal(await control.getAttribute("aria-label"), "Copy link");
  assert.equal(await control.getAttribute("title"), "Copy link");
  assert.equal(await page.getByRole("button", { name: "Copy link", exact: true }).count(), 1, "one Copy link control on screen");
}

try {
  if (screenshots) await mkdir(screenshots, { recursive: true });
  await mkdir(path.join(root, "notes"), { recursive: true });
  await writeFile(path.join(root, "notes/plan.md"), `---\nid: ${noteId}\ntype: note\ntitle: Launch plan\n---\n\nSee [[${drawingName}.excalidraw]] for the picture.\n`);
  await createDrawing(root, drawingName, emptyScene);
  server = await startJumpyBrainHttpServer({ root, apiKeys: [key], port: 0, autoIndex: false, basePath: prefix });
  proxy = await startPrefixProxy(new URL(server.url).port);
  const publicBase = `http://127.0.0.1:${proxy.address().port}${prefix}`;
  const readerKey = (await (await fetch(server.url + "/access", { method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Teammate", role: "reader" }) })).json()).token;
  assert.ok(readerKey, "a separate reader key for the teammate");
  browser = await launchPlaywrightChromium({ chromium: await loadPlaywrightChromium() });
  const errors = [];

  // ---- hosted: the author copies links -------------------------------------
  const author = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await author.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(publicBase).origin });
  const page = await author.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${publicBase}/?drawing=${encodeURIComponent(drawingName)}#apiKey=${key}`);
  await drawingReady(page);
  await expectCopyLinkControl(page, "#drawing-copy-link");
  const drawingLink = await clipboardAfter(page, "#drawing-copy-link");
  assert.equal(drawingLink, `${publicBase}/?drawing=System%20map`, "the drawing link is the public hosted address, prefix included");
  await shoot(page, "hosted-drawing-copied");
  assert.equal(await toastText(page), "Link copied.");
  // Copy mention keeps producing the in-note wikilink.
  assert.equal(await page.locator("#drawing-copy-mention").getAttribute("aria-label"), "Copy mention");
  assert.equal(await clipboardAfter(page, "#drawing-copy-mention"), `[[${drawingName}.excalidraw]]`);

  await page.goto(`${publicBase}/?note=${noteId}`);
  await page.locator("#note-editor", { hasText: "See" }).waitFor();
  await page.locator("#copy-note-link").waitFor({ state: "visible" });
  await expectCopyLinkControl(page, "#copy-note-link");
  assert.equal(await page.locator("#copy-note-file-path").isHidden(), true, "hosted notes do not claim a local path");
  await shoot(page, "hosted-note-actions");
  const noteLink = await clipboardAfter(page, "#copy-note-link");
  assert.equal(noteLink, `${publicBase}/?note=${noteId}`);
  assert.equal(await toastText(page), "Link copied.");
  assert.equal(await clipboardAfter(page, "#copy-note-link"), noteLink);
  assert.equal(await toastText(page), "Link copied.", "repeating Copy link confirms the new clipboard write");

  // Clipboard refusal is reported, not claimed as copied.
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("denied")); });
  await page.locator("#copy-note-link").click();
  assert.equal(await toastText(page), "Could not copy the link. Check clipboard access.");
  await author.close();

  // ---- hosted: a teammate opens the copied links in a separate session -----
  const teammate = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const other = await teammate.newPage();
  other.setDefaultTimeout(15_000);
  other.on("pageerror", (error) => errors.push(error.message));
  // Signed out: nothing from the brain is shown before access is granted.
  await other.goto(drawingLink);
  await other.locator("#drawing-view").waitFor({ state: "visible" });
  await other.locator("#drawing-empty", { hasText: "Connect to open this drawing." }).waitFor();
  assert.equal(await other.locator("#drawing-frame").count(), 0, "no drawing is loaded without access");
  if (!(await other.locator("#connection").evaluate((dialog) => dialog.open))) await other.locator("#open-connection").click();
  await other.locator("#api-key").fill(readerKey);
  await other.locator("#connection-submit").click();
  await drawingReady(other);
  assert.equal(await other.locator("#drawing-name").inputValue(), drawingName, "the copied link opens the intended drawing after sign-in");
  assert.equal(new URL(other.url()).pathname, prefix + "/");
  await other.waitForFunction(() => document.getElementById("drawing-state").textContent === "Read only");
  await other.goto(noteLink);
  await other.locator("#note-editor", { hasText: "See" }).waitFor();
  assert.equal(await other.locator("#note-name").inputValue(), "Launch plan", "the copied link opens the intended note");
  await teammate.close();
  console.log("copy link passed on the hosted brain under " + prefix + " (author copy, teammate sign-in, drawing and note)");

  // ---- Mac app shell: remote brain links point at the server, local stays local
  const local = path.join(root, "local-brain"), support = path.join(root, "support"), controlKey = randomBytes(32).toString("hex");
  await mkdir(path.join(local, "notes"), { recursive: true });
  await mkdir(support, { mode: 0o700 });
  await initializeMemoryRoot(local);
  const localNote = "mem_90000000-0000-4000-8000-0000000000e2";
  await writeFile(path.join(local, "notes/local.md"), `---\nid: ${localNote}\ntype: note\ntitle: Local note\n---\n\nOnly here.\n`);
  await createDrawing(local, "Local sketch", emptyScene);
  const keys = new Map();
  gateway = await startCompanionGateway({ runtimeRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), directory: support, initialRoot: local, port: 0, controlKey,
    credentials: { get: async (ref) => keys.get(ref) ?? null, set: async (ref, value) => { keys.set(ref, value); }, delete: async (ref) => { keys.delete(ref); } } });
  const app = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await app.grantPermissions(["clipboard-read", "clipboard-write"], { origin: gateway.url });
  const mac = await app.newPage();
  mac.setDefaultTimeout(15_000);
  mac.on("pageerror", (error) => errors.push(error.message));
  const idle = () => mac.waitForFunction(() => companionRegistered && !companionFrozen && companionState.phase === "idle");
  await mac.goto(gateway.url + "/#companion=" + controlKey);
  await idle();
  const localId = gateway.state().activeId;
  await mac.goto(`${gateway.url}/?brain=${localId}&drawing=${encodeURIComponent("Local sketch")}`);
  await idle(); await drawingReady(mac);
  const localDrawingLink = await clipboardAfter(mac, "#drawing-copy-link");
  { const copied = new URL(localDrawingLink);
    assert.equal(copied.origin, new URL(gateway.url).origin, "a local folder has no shared address; its link stays in the app");
    assert.equal(copied.searchParams.get("drawing"), "Local sketch");
    assert.equal(copied.searchParams.get("brain"), localId, "and keeps its brain"); }
  assert.equal(await toastText(mac), "Link copied. It opens in this app on this Mac.");
  await mac.goto(`${gateway.url}/?brain=${localId}&note=${localNote}`);
  await idle();
  await mac.locator("#copy-note-link").waitFor({ state: "visible" });
  await mac.locator("#copy-note-file-path").waitFor({ state: "visible" });
  await shoot(mac, "mac-local-note-actions");
  assert.equal(await mac.locator("#page-details").evaluate((card) => card.scrollWidth <= card.clientWidth + 1), true, "a full row of page actions stays inside the card");
  assert.notEqual(await mac.locator("#copy-note-file-path").innerHTML(), await mac.locator("#copy-note-link").innerHTML(), "file path and link use distinct glyphs");
  const localNoteLink = await clipboardAfter(mac, "#copy-note-link");
  assert.equal(new URL(localNoteLink).origin, new URL(gateway.url).origin);
  assert.equal(new URL(localNoteLink).searchParams.get("brain"), localId);
  // The copied local link round-trips into the same note.
  await mac.goto(localNoteLink); await idle();
  await mac.locator("#note-editor", { hasText: "Only here." }).waitFor();

  const control = (route, body) => fetch(gateway.url + route, { method: "POST", headers: { Authorization: "Bearer " + controlKey, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const added = await (await control("/companion/profiles", { revision: gateway.state().revision, profile: { name: "Team", kind: "remote", url: publicBase, key } })).json();
  const remote = added.profiles.find((profile) => profile.kind === "remote");
  assert.ok(remote, "remote profile added");
  await mac.goto(gateway.url + "/settings"); await idle();
  await mac.locator(".companion-profile").filter({ hasText: "Team" }).getByRole("button", { name: "Use this brain", exact: true }).click();
  await mac.waitForURL((url) => url.searchParams.get("brain") === remote.id); await idle();
  await mac.goto(`${gateway.url}/?brain=${remote.id}&drawing=${encodeURIComponent(drawingName)}`);
  await idle(); await drawingReady(mac);
  assert.equal(await clipboardAfter(mac, "#drawing-copy-link"), drawingLink, "the app copies the server's own address, not the loopback gateway");
  assert.equal(await toastText(mac), "Link copied.");
  await mac.goto(`${gateway.url}/?brain=${remote.id}&note=${noteId}`); await idle();
  await mac.locator("#copy-note-link").waitFor({ state: "visible" });
  assert.equal(await clipboardAfter(mac, "#copy-note-link"), noteLink);
  // The file tree's Copy link to file uses the same address.
  if (!await mac.locator("#folder-explorer").isVisible()) await mac.locator("#toggle-folders").click();
  await mac.locator("#folder-explorer-search").fill("notes/plan.md");
  const row = mac.locator('#folder-explorer-tree [data-explorer-path="notes/plan.md"]');
  await row.waitFor();
  await mac.evaluate(() => navigator.clipboard.writeText("before"));
  await row.click({ button: "right" });
  await mac.locator("#folder-explorer-menu").getByRole("menuitem", { name: "Copy link to file", exact: true }).click();
  await mac.waitForFunction(() => navigator.clipboard.readText().then(text => text !== "before"));
  assert.equal(await mac.evaluate(() => navigator.clipboard.readText()), noteLink, "Copy link to file matches Copy link");
  await app.close();
  assert.deepEqual(errors, [], "no page errors");
  console.log("copy link passed in the Mac app shell (local brain stays local, remote brain copies its server address)");
} finally {
  await browser?.close();
  await gateway?.close?.();
  await new Promise((resolve) => proxy ? proxy.close(resolve) : resolve());
  await server?.close?.();
  await rm(root, { recursive: true, force: true });
}
