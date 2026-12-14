import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { installFakeQmd } from "./fake-qmd-helper.js";
import { assertNoStandaloneCompanion } from "../scripts/install-compatibility.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("standalone companion check is a no-op outside macOS or without that app", () => {
  assert.doesNotThrow(() => assertNoStandaloneCompanion("/absent", "/absent/app", "updating", "linux"));
  assert.doesNotThrow(() => assertNoStandaloneCompanion("/absent", "/absent/app", "updating", "darwin"));
});

test("CLI update refuses to replace a runtime the standalone companion still runs from", { skip: process.platform !== "darwin" }, async () => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), "jumpybrain-standalone-update-")));
  try {
    const home = path.join(temp, "home");
    const root = path.join(home, ".jumpybrain");
    const { bin: qmd } = await installFakeQmd(temp);
    const env = { ...process.env, JUMPYBRAIN_QMD_BIN: qmd, HOME: home };
    const args = ["--home", home, "--install-root", root, "--source", repo, "--skip-build", "--skip-qmd-install",
      "--skip-initial-index", "--integrations", "none"];
    const installed = spawnSync(process.execPath, [path.join(repo, "scripts/public-install.mjs"), ...args], { encoding: "utf8", env });
    assert.equal(installed.status, 0, installed.stderr);
    const resources = path.join(home, "Applications/jumpyBrain.app/Contents/Resources");
    await mkdir(resources, { recursive: true });
    await writeFile(path.join(resources, "Configuration.json"), JSON.stringify({ runtimeRoot: path.join(root, "app") }));
    await writeFile(path.join(resources, "../Info.plist"), '<?xml version="1.0"?><plist version="1.0"><dict>'
      + "<key>CFBundleIdentifier</key><string>local.jumpybrain.companion</string></dict></plist>");
    const manifest = await readFile(path.join(root, "install-manifest.json"), "utf8");
    const result = spawnSync(path.join(root, "bin/jumpybrain"), ["update"], { encoding: "utf8", env });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /standalone macOS companion runs from this installed runtime/);
    assert.match(result.stderr, /npm run desktop:setup/);
    assert.equal(await readFile(path.join(root, "install-manifest.json"), "utf8"), manifest);
  } finally { await rm(temp, { recursive: true, force: true }); }
});
