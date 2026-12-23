// npx --package=playwright node scripts/ux-task-scroll-smoke.mjs (after npm run build)
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startCompanionGateway } from "../integrations/macos-companion/gateway.mjs";
import { createServerMemoryRuntime, startJumpyBrainHttpServer } from "../dist/server/index.js";
import { stopRootBackend } from "../dist/app/backend-host/index.js";
import { launchPlaywrightChromium } from "./playwright-runtime.mjs";

const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), "jb-ux-task-scroll-")));
const id = "mem_" + randomUUID(), key = randomBytes(32).toString("hex");
// Opening a note with a blank first line leaves an element caret there. An
// unchanged text caret does not exercise Lexical's scroll-into-view path.
const body = ["", ...Array.from({ length: 100 }, (_, i) => "Line " + i),
  "- [ ] Keep my place", ...Array(25).fill("After"), ""].join("\n");
let browser;
try {
  browser = await launchPlaywrightChromium();
  for (const host of ["mac", "web"]) {
    const root = path.join(tmp, host), file = path.join(root, "notes/tasks.md");
    const directory = path.join(tmp, "support");
    let server;
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      await createServerMemoryRuntime({ root }).initializeMemoryRoot();
      await writeFile(file, `---\nid: ${id}\ntype: note\ntitle: Long note\n---\n${body}`);
      if (host === "mac") {
        await mkdir(directory, { mode: 0o700 });
        server = await startCompanionGateway({
          runtimeRoot: process.cwd(), directory, initialRoot: root, port: 0, controlKey: key,
          credentials: { get: async () => null, set: async () => {}, delete: async () => {}, selectFolder: async () => null },
          identityFile: path.join(tmp, "identity.json"),
        });
        await page.goto(`${server.url}/?note=${id}&brain=${server.state().activeId}#companion=${key}`);
      } else {
        server = await startJumpyBrainHttpServer({ root, apiKeys: [key], port: 0, autoIndex: false });
        await page.goto(`${server.url}/?note=${id}#apiKey=${key}`);
      }
      const box = page.getByRole("checkbox", { name: "Task: Keep my place" });
      const top = () => page.locator("#note-panel").evaluate(el => el.scrollTop);
      await page.waitForFunction(() => state.editor?.collaboration?.state.status === "saved");
      await page.locator("#note-editor > :first-child").click();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await box.evaluate(el => el.scrollIntoView({ block: "center" }));
      const before = await top();
      assert.ok(before > 800);
      for (const [action, checked] of [["click", true], ["click", false], ["Space", true], ["Enter", false]]) {
        if (action === "click") {
          // Locator.click can auto-scroll during the tick animation.
          const { x, y, width, height } = await box.boundingBox();
          await page.mouse.click(x + width / 2, y + height / 2);
        } else await box.press(action);
        const expected = checked ? body.replace("[ ]", "[x]") : body;
        await page.waitForFunction(expected => state.editor.state.savedBody === expected &&
          state.editor.collaboration.state.status === "saved", expected, { timeout: 5000 });
        assert.equal(await top(), before, host + " " + action + " jumped to the old caret");
        assert.equal(await page.evaluate(() => document.activeElement === document.querySelector("#note-editor")), action === "click");
        assert.equal(await box.getAttribute("aria-checked"), String(checked));
        assert.ok((await readFile(file, "utf8")).endsWith("\n---\n" + expected));
      }
      assert.deepEqual(errors, []);
      console.log(host, "kept the task in place at", before, "through pointer and keyboard toggles and saves");
    } finally {
      await page.close();
      await server?.close();
      if (host === "mac") await stopRootBackend(root);
    }
  }
} finally {
  await browser?.close();
  await rm(tmp, { recursive: true, force: true });
}
