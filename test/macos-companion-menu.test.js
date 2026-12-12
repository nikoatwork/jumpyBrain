import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runUpdate, updateEnvironment } from "../integrations/macos-companion/menu-update.mjs";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fixture(t, { gui = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-menu-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, gui ? `update-${randomUUID()}` : "support handoff");
  await mkdir(directory);
  const request = {
    parentPid: process.pid,
    installRoot: path.join(root, `custom 'install' "root"`),
    appPath: path.join(root, `Applications/jumpy 'Brain' "test".app`),
    home: path.join(root, `home 'quoted' "space"`),
    node: path.join(root, `node 'tools' "bin"/node`),
    qmd: path.join(root, `qmd 'tools' "bin"/qmd`),
  };
  if (gui) request.launchdLabel = `local.jumpybrain.updater.${path.basename(directory)}`;
  const requestPath = path.join(directory, "request.json");
  await writeFile(requestPath, JSON.stringify(request));
  for (const name of ["update.command", "update.plist", "menu-update.mjs"]) {
    await writeFile(path.join(directory, name), "inert fixture, never executed\n");
  }
  return { root, directory, request, requestPath };
}

async function assertFinished(f, status, message, extra = []) {
  assert.deepEqual((await readdir(f.directory)).sort(), [...extra, "claimed", "result.json", "update.log"].sort());
  assert.deepEqual(JSON.parse(await readFile(path.join(f.directory, "result.json"), "utf8")), { status });
  assert.match(await readFile(path.join(f.directory, "update.log"), "utf8"), message);
  if (process.platform !== "win32") {
    for (const name of ["result.json", "update.log"]) {
      assert.equal((await stat(path.join(f.directory, name))).mode & 0o777, 0o600);
    }
    assert.equal((await stat(path.join(f.directory, "claimed"))).mode & 0o777, 0o700);
  }
}

test("successful update waits, preserves quoted custom-root argv, and opens only after updater success", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const events = [];
  let release;
  const updaterDone = new Promise((resolve) => { release = resolve; });
  let started;
  const updaterStarted = new Promise((resolve) => { started = resolve; });
  const updating = runUpdate(f.requestPath, {
    async wait(request, directory) {
      assert.deepEqual(request, f.request);
      assert.equal(directory, f.directory);
      assert.equal(await readFile(path.join(directory, "ready"), "utf8"), "ready\n");
      await writeFile(path.join(directory, "proceed"), "update\n");
      events.push("shutdown");
    },
    async run(command, args, options, output) {
      assert.deepEqual(options, { cwd: f.directory, env: updateEnvironment(f.request) });
      if (command === f.request.node) {
        assert.deepEqual(args, [path.join(f.request.installRoot, "app/dist/cli.js"), "update",
          "--install-root", f.request.installRoot, "--home", f.request.home]);
        events.push("updater-start");
        started();
        await updaterDone;
        output(Buffer.from("fixture updater output\n"));
        events.push("updater-success");
      } else {
        assert.equal(command, "/usr/bin/open");
        assert.deepEqual(args, [f.request.appPath]);
        assert.deepEqual(events, ["shutdown", "updater-start", "updater-success"]);
        events.push("open");
      }
      return { code: 0, signal: null };
    },
  });
  await updaterStarted;
  await pause(10);
  assert.deepEqual(events, ["shutdown", "updater-start"], "open must not race the unresolved updater");
  release();
  assert.equal(await updating, 0);
  assert.deepEqual(events, ["shutdown", "updater-start", "updater-success", "open"]);
  await assertFinished(f, "success", /fixture updater output[\s\S]*Update succeeded[\s\S]*Done/);
});

test("nonzero, signalled, and unknown updater failures never reopen and retain diagnostics", async (t) => {
  for (const result of [{ code: 42, signal: null }, { code: null, signal: "SIGTERM" }, { code: null, signal: null }]) {
    const f = await fixture(t);
    const calls = [];
    assert.equal(await runUpdate(f.requestPath, {
      wait: async () => {},
      async run(command, args, options, output) {
        calls.push(command);
        output("fixture failure detail\n");
        return result;
      },
    }), 1);
    assert.deepEqual(calls, [f.request.node]);
    await assertFinished(f, "failed", /fixture failure detail[\s\S]*Updater failed/);
    assert.ok((await readFile(path.join(f.directory, "update.log"), "utf8")).includes(`(${result.signal || (result.code ?? "unknown")})`));
  }
});
