import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createExtensionHost, installExtension } from "../dist/app/extensions/index.js";
import { extensionThemeColors } from "../dist/adapters/http-server/extensions-browser.js";

const examples = fileURLToPath(new URL("../examples/extensions/", import.meta.url));
const context = () => ({
  signal: new AbortController().signal, scope: { generation: 1, brainId: "fixture", tabId: "tab" }, document: null, allowWrites: false,
  memory: Object.fromEntries(["search", "read", "create", "update"].map(name => [name, () => assert.fail(`Example must not call memory.${name}`)])),
});
async function fixture(t, ids = ["pomodoro"]) {
  const directory = await mkdtemp(path.join(tmpdir(), "jb-example-"));
  let host;
  t.after(async () => { await host?.dispose(); await rm(directory, { recursive: true, force: true }); });
  for (const id of ids) await installExtension({ directory, source: path.join(examples, id) });
  host = await createExtensionHost({ directory });
  const control = async (action = "status", extra = {}) => (await host.invoke("pomodoro", "control", { action, ...extra }, context())).panel.data;
  return { directory, host, control };
}

test("Candy Pink installs/activates with supported semantic colors and unregisters when disabled", async t => {
  const { host } = await fixture(t, ["candy-pink"]);
  const extension = host.snapshot().extensions[0];
  assert.equal(extension.status, "active"); assert.deepEqual(extension.capabilities, []);
  const theme = extension.themes[0];
  assert.equal(extensionThemeColors(theme.colors).length, Object.keys(theme.colors).length);
  await host.setEnabled("candy-pink", false);
  assert.deepEqual(host.snapshot().extensions[0].themes, []);
});

test("Pomodoro public runtime controls use deadlines, preserve pause, and explicitly start each next interval", async t => {
  const { host, control, directory } = await fixture(t);
  let now = Date.now(); t.mock.method(Date, "now", () => now);
  let timer = (await host.invoke("pomodoro", "open", null, context())).panel.data;
  assert.equal(timer.mode, "focus"); assert.equal(timer.remainingMs, 25 * 60_000); assert.equal(timer.deadline, null);
  timer = await control("start"); const firstDeadline = timer.deadline;
  now += 90_123;
  assert.equal((await control("start")).deadline, firstDeadline, "duplicate start does not extend the interval");
  timer = await control("pause");
  assert.equal(timer.remainingMs, 25 * 60_000 - 90_123); assert.equal(timer.deadline, null);
  now += 2 * 60 * 60_000;
  assert.equal((await control()).remainingMs, timer.remainingMs, "paused time is stable across sleep");
  timer = await control("start"); assert.equal(timer.deadline, now + timer.remainingMs);
  await host.reload(); assert.equal((await control()).deadline, timer.deadline, "reload restores the running deadline");
  now += 4 * 60 * 60_000;
  timer = await control();
  assert.equal(timer.mode, "break"); assert.equal(timer.completed, "focus"); assert.equal(timer.deadline, null); assert.equal(timer.remainingMs, 5 * 60_000);
  assert.equal((await control()).mode, "break", "long absence advances exactly one interval");
  await control("start"); now += 1234;
  timer = await control("reset"); assert.equal(timer.remainingMs, 5 * 60_000); assert.equal(timer.deadline, null);
  timer = await control("mode", { mode: "focus" }); assert.equal(timer.remainingMs, 25 * 60_000);
  await assert.rejects(control("mode", { mode: "unknown" }));
  await assert.rejects(control("unknown"));
  assert.equal((await control()).mode, "focus", "failed action does not poison the command queue");
  timer = await control("start");
  await host.dispose();
  const restarted = await createExtensionHost({ directory }); t.after(() => restarted.dispose());
  const restored = (await restarted.invoke("pomodoro", "open", null, context())).panel.data;
  assert.equal(restored.deadline, timer.deadline, "a fresh host restores the persisted deadline");
});
