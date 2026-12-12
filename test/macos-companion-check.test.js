import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { checkForUpdates } from "../integrations/macos-companion/update-check.mjs";

const SOURCE = "https://github.com/example/project.git";
const HEAD = "a".repeat(40);
const NEXT = "b".repeat(40);
const TAG = "c".repeat(40);
const helper = fileURLToPath(new URL("../integrations/macos-companion/update-check.mjs", import.meta.url));

async function fixture(t, overrides = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = path.join(root, "app");
  const gitDir = path.join(app, ".git");
  await mkdir(gitDir, { recursive: true });
  await writeFile(path.join(gitDir, "config"), `[remote "origin"]\n  url = ${SOURCE}\n`);
  const manifest = {
    version: 1, installer: "jumpybrain-installer", source: SOURCE, ref: null,
    scope: "global", integrationMode: "auto", installRoot: root, appDir: app,
    binDir: path.join(root, "bin"), cliPath: path.join(root, "bin", "jumpybrain"),
    ...overrides,
  };
  const save = () => writeFile(path.join(root, "install-manifest.json"), JSON.stringify(manifest));
  await save();
  return { root, app, gitDir, manifest, save };
}

function commands({ origin = SOURCE, head = HEAD, remote = `${HEAD}\trefs/heads/master\n`, fail } = {}) {
  const calls = [];
  return {
    calls,
    runCommand(command, args, options) {
      calls.push({ command, args, options });
      const operation = args.includes("ls-remote") ? "remote" : args.includes("config") ? "origin" : "head";
      if (operation === fail) return { status: null, error: new Error("secret-token"), stderr: "secret-token" };
      return { status: 0, stdout: operation === "origin" ? `${origin}\0` : operation === "head" ? `${head}\n` : remote };
    },
  };
}

async function snapshot(dir) {
  const result = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = path.join(dir, entry.name);
    result[entry.name] = entry.isDirectory() ? await snapshot(name) : (await readFile(name)).toString("base64");
  }
  return result;
}

test("default master is current or available, never remote HEAD or package version", async (t) => {
  const f = await fixture(t, { installedVersion: "999.0.0" });
  for (const [hash, status] of [[HEAD, "current"], [NEXT, "available"]]) {
    const seam = commands({ remote: `${hash}\trefs/heads/master\n` });
    assert.deepEqual(await checkForUpdates(f.root, seam), { status });
    assert.deepEqual(seam.calls.at(-1).args.slice(-3), ["refs/heads/master", "refs/tags/master", "refs/tags/master^{}"]);
  }
});

test("explicit branch, lightweight tag, and peeled annotated tag comparisons", async (t) => {
  const f = await fixture(t);
  for (const [ref, remote, status] of [
    ["release/next", `${NEXT}\trefs/heads/release/next\n`, "available"],
    ["refs/heads/stable", `${HEAD}\trefs/heads/stable\n`, "current"],
    ["v1", `${HEAD}\trefs/tags/v1\n`, "current"],
    ["v1", `${TAG}\trefs/tags/v1\n${HEAD}\trefs/tags/v1^{}\n`, "current"],
    ["refs/tags/v1", `${TAG}\trefs/tags/v1\n${NEXT}\trefs/tags/v1^{}\n`, "available"],
  ]) {
    f.manifest.ref = ref;
    await f.save();
    assert.deepEqual(await checkForUpdates(f.root, commands({ remote })), { status }, ref);
  }
});

test("CLI prints one sanitized JSON record and exits zero for expected unknown", async (t) => {
  const f = await fixture(t, { source: "/local/source/secret-token" });
  for (const args of [[], ["relative"], [f.root], [f.root, "extra"]]) {
    const result = spawnSync(process.execPath, [helper, ...args], { encoding: "utf8", timeout: 5000 });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.equal(JSON.parse(result.stdout).status, "unknown");
    assert.equal(result.stdout.trim().split("\n").length, 1);
    assert.ok(!result.stdout.includes("secret-token"));
  }
});
