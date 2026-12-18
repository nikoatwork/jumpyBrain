// Quit-trap smoke: production gateway + Chromium shell on one disposable local brain.
// A linked page that cannot be created (two pages share its title) must not leave
// the saved source note in an invisible busy state: navigation and the app's
// switch/quit save barrier stay available, and the refusal reason is explainable.
// Uses existing dist (does not build):
// npx --package=playwright node scripts/ux-quit-trap-smoke.mjs [--expect-trap]
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startCompanionGateway } from "../integrations/macos-companion/gateway.mjs";
import { createServerMemoryRuntime } from "../dist/server/index.js";
import { stopRootBackend } from "../dist/app/backend-host/index.js";
import { launchPlaywrightChromium } from "./playwright-runtime.mjs";
import { installCollaborationSmokeTransport } from "./collaboration-smoke-transport.mjs";
import { editorEnd, editorMarkdown } from "./editor-smoke-helpers.mjs";

const runtimeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const expectTrap = process.argv.includes("--expect-trap");
const controlKey = randomBytes(32).toString("hex");
const writingId = "mem_c0000000-0000-4000-8000-000000000001";
const otherId = "mem_c0000000-0000-4000-8000-000000000002";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let temporary, root, gateway, browser;
const credentials = { get: async () => null, set: async () => {}, delete: async () => {}, selectFolder: async () => null };
async function until(predicate, message, ms = 12000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (await predicate()) return; await pause(30); }
  throw new Error(message || "condition timed out");
}
const native = (route, body) => fetch(gateway.url + route, {
  method: "POST", headers: { Authorization: "Bearer " + controlKey, "Content-Type": "application/json" },
  body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
});
const checks = [];
const check = async (name, operation) => { await operation(); checks.push(name); console.log("  ok - " + name); };
try {
  temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), "jumpybrain-quit-trap-")));
  root = path.join(temporary, "brain");
  await createServerMemoryRuntime({ root }).initializeMemoryRoot();
  await writeFile(path.join(root, "notes/writing.md"), `---\nid: ${writingId}\ntype: note\ntitle: Writing\n---\n\nA note about founders.\n`);
  await writeFile(path.join(root, "notes/other.md"), `---\nid: ${otherId}\ntype: note\ntitle: Other\n---\n\nAnother note.\n`);
  // Two pages share one title: ensure-title answers "ambiguous" and creates nothing.
  await writeFile(path.join(root, "pages/entrepreneur.md"), "---\nid: mem_c0000000-0000-4000-8000-000000000003\ntype: page\ntitle: Entrepreneur\n---\n\nFirst.\n");
  await writeFile(path.join(root, "pages/entrepreneur-2.md"), "---\nid: mem_c0000000-0000-4000-8000-000000000004\ntype: page\ntitle: Entrepreneur\n---\n\nSecond.\n");
  const directory = path.join(temporary, "support");
  await mkdir(directory, { mode: 0o700 });
  gateway = await startCompanionGateway({ runtimeRoot, directory, initialRoot: root, port: 0, controlKey, credentials,
    switchTimeoutMs: 4000, identityFile: path.join(temporary, "identity.json") });
  browser = await launchPlaywrightChromium({ launchOptions: { headless: true } });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const transport = await installCollaborationSmokeTransport(page);
  await page.goto(gateway.url + "/#companion=" + controlKey);
  await page.waitForFunction(() => typeof companionRegistered !== "undefined" && companionRegistered && !companionFrozen);
  await page.goto(gateway.url + "/?note=" + writingId + "&brain=" + await page.evaluate(() => companionState.activeId));
  await page.waitForFunction(() => companionRegistered && !companionFrozen && state.editor?.collaboration?.state.status === "saved");

  await check("typing an ambiguous [[reference]] saves the source note", async () => {
    await editorEnd(page);
    await page.keyboard.type(" Read [[Entrepreneur]] later.");
    await page.keyboard.press("Escape");
    await until(async () => (await editorMarkdown(page)).includes("[[Entrepreneur]] later."), "reference not typed");
    await page.waitForFunction(() => document.getElementById("note-save-state").textContent === "Saved" && !state.editor.hasPending());
    await until(async () => (await readFile(path.join(root, "notes/writing.md"), "utf8")).includes("[[Entrepreneur]] later."), "source not saved");
    // Page creation was attempted and refused: the title is ambiguous.
    await page.waitForFunction(() => !document.getElementById("reference-creation-status").hidden);
  });

  const trapped = await page.evaluate(() => referenceCreation.hasPending());

  await check("a saved note with a failed linked page can still be left", async () => {
    const opened = await page.evaluate((id) => navigation.navigate("/?note=" + encodeURIComponent(id)), otherId);
    if (expectTrap) { assert.equal(opened, false, "unpatched build should refuse navigation"); return; }
    assert.equal(opened, true, "navigation must not be refused for a saved note");
    await page.waitForFunction((id) => state.editor?.state.documentId === id && state.editor.collaboration?.state.status === "saved", otherId);
    // Leaving says plainly that the page was not created and the link is kept.
    await page.waitForFunction(() => document.getElementById("toast-message").textContent.includes("“Entrepreneur” was not created"));
    assert.match(await readFile(path.join(root, "notes/writing.md"), "utf8"), /\[\[Entrepreneur\]\] later\./);
  });

  await check("the quit save barrier confirms a clean tab", async () => {
    const response = await native("/companion/shutdown", { action: "prepare" });
    const body = await response.json();
    if (expectTrap) {
      assert.equal(response.status, 409, JSON.stringify(body));
      console.log("  reproduced: " + JSON.stringify({ trapped, status: response.status, code: body.error?.code }));
      return;
    }
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(typeof body.id, "string");
    const cancel = await native("/companion/shutdown", { action: "cancel", id: body.id });
    assert.equal(cancel.status, 200);
    await page.waitForFunction(() => companionState.phase === "idle" && !companionFrozen);
  });
  if (!expectTrap) {
    await check("a note that truly failed to save is named in the refusal, with its draft readable for Quit anyway", async () => {
      transport.rejectNext("edit", { code: "fixture_failed" });
      await editorEnd(page);
      await page.keyboard.type(" Unsaved words.");
      await page.waitForFunction(() => state.editor.hasPending() && state.editor.state.saveStatus === "failed");
      const response = await native("/companion/shutdown", { action: "prepare" });
      assert.equal(response.status, 409);
      const body = await response.json();
      assert.deepEqual(body.error.details, { reason: "unsaved", tabs: [{ reason: "unsaved", title: "Other", documentId: otherId }] });
      await page.waitForFunction(() => companionState.phase === "idle");
      // The tab keeps its own reason instead of a generic notice.
      await page.waitForFunction(() => document.getElementById("toast-message").textContent.includes("This note has changes that are not saved yet"));
      const drafts = await page.evaluate(() => companionUnsavedDrafts());
      assert.equal(drafts.length, 1);
      assert.equal(drafts[0].documentId, otherId);
      assert.match(drafts[0].body, /Unsaved words\./);
      assert.doesNotMatch(await readFile(path.join(root, "notes/other.md"), "utf8"), /Unsaved words/);
    });
    await check("a tab that never answers times out as unresponsive instead of blocking forever", async () => {
      const generation = await page.evaluate(() => companionState.generation);
      const registered = await page.evaluate(async (generation) => (await fetch("/companion/register", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tabId: "sleeping-tab", generation }) })).status, generation);
      assert.equal(registered, 200);
      // Save the visible note first so only the sleeping tab holds the barrier.
      await page.evaluate(() => state.editor.retry());
      await page.waitForFunction(() => !state.editor.hasPending() && state.editor.state.saveStatus === "saved");
      const started = Date.now();
      const response = await native("/companion/shutdown", { action: "prepare" });
      const body = await response.json();
      assert.equal(response.status, 409);
      assert.equal(body.error.code, "save_timeout");
      assert.deepEqual(body.error.details, { reason: "tab_unresponsive", tabs: [{ reason: "tab_unresponsive" }] });
      assert.ok(Date.now() - started < 8000, "the barrier gives up after its timeout");
      await page.evaluate(async (generation) => fetch("/companion/unregister", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tabId: "sleeping-tab", generation }) }), generation);
      await page.waitForFunction(() => companionState.phase === "idle" && !companionFrozen);
      assert.match(await readFile(path.join(root, "notes/other.md"), "utf8"), /Unsaved words\./, "the retried save landed");
    });
  }
  assert.deepEqual(pageErrors, []);
  console.log("Quit-trap smoke: PASS (" + checks.length + " checks)");
} finally {
  await browser?.close().catch(() => {});
  await gateway?.close().catch(() => {});
  if (root) await stopRootBackend(root).catch(() => {});
  if (temporary) await rm(temporary, { recursive: true, force: true });
}
