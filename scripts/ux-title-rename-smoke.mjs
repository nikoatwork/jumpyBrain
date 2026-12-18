// A single writer renaming a page never gets a conflict from their own typing,
// even when an intermediate name matches another page. A genuine external
// change still needs review. Production shell, disposable Markdown, Chromium.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startJumpyBrainHttpServer } from "../dist/server/index.js";
import { loadPlaywrightChromium, launchPlaywrightChromium } from "./playwright-runtime.mjs";

const root = await mkdtemp(path.join(os.tmpdir(), "jb-ux-title-rename-"));
const key = randomUUID(), plan = "mem_51111111-1111-4111-8111-111111111111", other = "mem_52222222-2222-4222-8222-222222222222";
const note = (id, title, body) => `---\nid: ${id}\ntype: note\ntitle: ${title}\n---\n${body}\n`;
const results = [], errors = [];
let browser, server;
const live = page => page.evaluate(() => ({ status: state.editor.collaboration.state.status, title: state.editor.state.title, savedTitle: state.editor.state.savedTitle,
  label: document.querySelector("#note-save-state").textContent, invalid: document.querySelector("#note-name").getAttribute("aria-invalid") }));
const saved = page => page.waitForFunction(() => state.editor?.collaboration?.state.status === "saved" && !state.editor.state.dirty);
async function fresh(page, title = "Project plan") {
  await writeFile(path.join(root, "notes/plan.md"), note(plan, title, "Body of the plan."));
  await page.goto(`${server.url}/?note=${plan}#apiKey=${key}`);
  await saved(page);
}
async function retitle(page, keys) {
  await page.locator("#note-name").click();
  await page.locator("#note-name").press("End");
  for (const step of keys) if (step.startsWith("Key:")) await page.keyboard.press(step.slice(4)); else await page.keyboard.type(step, { delay: 90 });
}
try {
  await mkdir(path.join(root, "notes"));
  await writeFile(path.join(root, "notes/other.md"), note(other, "Project", "Another page."));
  server = await startJumpyBrainHttpServer({ root, apiKeys: [key], port: 0, autoIndex: false });
  browser = await launchPlaywrightChromium({ chromium: await loadPlaywrightChromium() });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 844 } })).newPage();
  page.on("pageerror", error => errors.push(error.message));
  const statuses = [];
  await page.exposeFunction("recordStatus", status => statuses.push(status));
  await page.addInitScript(() => { setInterval(() => { const s = globalThis.state?.editor?.collaboration?.state.status; if (s) globalThis.recordStatus(s); }, 20); });

  await fresh(page);
  // Backspace " plan" passes through "Project", which another page uses.
  await retitle(page, ["Key:Backspace", "Key:Backspace", "Key:Backspace", "Key:Backspace", "Key:Backspace", " notes"]);
  await saved(page);
  assert.equal((await live(page)).savedTitle, "Project notes");
  assert.ok(!statuses.includes("conflict"), "typing through another page's name never shows a conflict");
  results.push("typing through another page's name saves the final name");

  await fresh(page);
  statuses.length = 0;
  await page.locator("#note-name").click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("project", { delay: 90 });
  await page.waitForFunction(() => document.querySelector("#note-save-state").textContent === "Another page has this name");
  let view = await live(page);
  assert.equal(view.status, "saving"); assert.equal(view.invalid, "true"); assert.equal(view.title, "project");
  // Enter is a save barrier: it rechecks once and keeps the name pending.
  // The status stays "saving" while the name is pending; give the recheck time.
  await page.keyboard.press("Enter"); await page.waitForTimeout(600);
  view = await live(page);
  assert.equal(view.label, "Another page has this name"); assert.notEqual(view.status, "conflict");
  // Body typing keeps saving while the name is pending.
  await page.keyboard.type(" More text.", { delay: 20 });
  await page.waitForFunction(() => state.editor.state.savedBody.includes("More text."));
  await page.locator("#note-name").click(); await page.locator("#note-name").press("End");
  await page.keyboard.type(" roadmap", { delay: 90 });
  await saved(page);
  view = await live(page);
  assert.equal(view.savedTitle, "project roadmap"); assert.equal(view.invalid, "false");
  assert.ok(!statuses.includes("conflict"));
  results.push("stopping at a used name explains it inline; body saves; a new name saves");

  await fresh(page);
  for (const [keys, expected] of [[[" v2", "Key:Enter", "more"], "Project plan v2"], [[" X", "Key:Tab"], "Project plan v2 X"]]) {
    await retitle(page, keys); await saved(page);
    assert.equal((await live(page)).savedTitle, expected);
  }
  await page.locator("#note-name").fill("First rename"); await page.locator("#note-name").fill("Second rename"); await page.locator("#note-editor").click();
  await saved(page);
  assert.equal((await live(page)).savedTitle, "Second rename");
  results.push("Enter, Tab and quick double renames save without review");

  const file = path.join(root, "notes/plan.md"), canonical = await readFile(file, "utf8");
  assert.match(canonical, /^title: "?Second rename"?$/m); assert.match(canonical, /More text\.|Body of the plan\./);
  assert.match(await readFile(path.join(root, "notes/other.md"), "utf8"), /^title: Project$/m, "the other page is untouched");

  // A genuine external change still needs review and keeps the typed name.
  await rm(file);
  await retitle(page, [" after removal"]);
  await page.waitForFunction(() => state.editor.collaboration.state.status === "conflict", null, { timeout: 15000 });
  view = await live(page);
  assert.equal(view.label, "Changes need review"); assert.equal(view.title, "Second rename after removal");
  results.push("an external removal still needs review and keeps the typed name");
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, results, limitations: ["Chromium against a local server; the packaged Mac app was not driven."] }));
} finally {
  await browser?.close();
  await server?.close();
  await rm(root, { recursive: true, force: true });
}
