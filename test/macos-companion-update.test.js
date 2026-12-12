import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, cp, rm, realpath } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { installFakeQmd } from "./fake-qmd-helper.js";
import { companionUpdatePlan } from "../scripts/macos-companion.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const python = spawnSync("python3", ["--version"]);
const nativeTest = { skip: process.platform !== "darwin" || python.status !== 0 };

function run(command, args, env) {
  const result = spawnSync(command, args, { encoding: "utf8", env: { ...process.env, ...env }, cwd: repo });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return result;
}

test("companion installer is optional outside macOS", () => {
  assert.equal(companionUpdatePlan({ home: "/absent", installRoot: "/absent/install", platform: "linux" }), null);
});

test("Python companion transaction regression suite", { skip: process.platform === "win32" || python.status !== 0 }, () => {
  run("python3", ["-B", "integrations/macos-companion/test_update.py"], { PYTHONDONTWRITEBYTECODE: "1" });
});

async function fixture(customRoot = false) {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), "jumpybrain-unified-update-")));
  const home = path.join(temp, "home");
  const root = customRoot ? path.join(temp, "custom install") : path.join(home, ".jumpybrain");
  const source = path.join(temp, "source");
  await mkdir(source);
  for (const entry of ["dist", "scripts", "integrations", "package.json"]) {
    await cp(path.join(repo, entry), path.join(source, entry), {
      recursive: true, filter: (p) => !p.split(path.sep).some((part) => [".build", "__pycache__"].includes(part)),
    });
  }
  const tools = path.join(temp, "tools");
  await mkdir(tools);
  // Exercise the actual installer and Python transaction, mocking ONLY native
  // compilation/signing. No launchd, Chrome, real app, or real memory is touched.
  await writeFile(path.join(tools, "swiftc"), '#!/bin/sh\nwhile [ "$1" != "-o" ]; do shift; done\nprintf "new native executable\\n" > "$2"\n', { mode: 0o755 });
  await writeFile(path.join(tools, "xcrun"), `#!/bin/sh\nif [ "$1" = "--find" ]; then printf '%s\\n' '${tools}/swiftc'; else printf '/fixture/sdk\\n'; fi\n`, { mode: 0o755 });
  await writeFile(path.join(tools, "codesign"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const { bin: qmd } = await installFakeQmd(temp);
  await writeFile(qmd, '#!/bin/sh\nprintf "qmd 2.9.0\\n"\n', { mode: 0o755 });
  const env = { JUMPYBRAIN_QMD_BIN: qmd, HOME: home, PATH: `${tools}:${process.env.PATH}`, PYTHONDONTWRITEBYTECODE: "1" };
  const installer = path.join(repo, "scripts/public-install.mjs");
  const args = ["--home", home, "--install-root", root, "--source", source, "--skip-build", "--skip-qmd-install", "--skip-initial-index", "--integrations", "none"];
  run(process.execPath, [installer, ...args], env);
  const memory = path.join(temp, "custom-memory");
  const support = path.join(temp, "custom-support");
  const app = path.join(home, "Applications/jumpyBrain.app");
  await mkdir(memory);
  await writeFile(path.join(memory, "keep.md"), "# Unchanged canonical fixture\n");
  await mkdir(support);
  await writeFile(path.join(support, "api-key"), `${"a".repeat(64)}\n`);
  await writeFile(path.join(support, "companion.lock"), "");
  await mkdir(path.join(app, "Contents/Resources"), { recursive: true });
  await mkdir(path.join(app, "Contents/MacOS"));
  await writeFile(path.join(app, "Contents/MacOS/jumpyBrain"), "old native executable\n");
  await writeFile(path.join(app, "Contents/Info.plist"), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>local.jumpybrain.companion</string><key>CFBundleExecutable</key><string>jumpyBrain</string></dict></plist>`);
  const config = {
    node: process.execPath, qmd, runtimeRoot: path.join(root, "app"),
    memoryRoot: memory, supportDirectory: support,
    launchAgent: path.join(home, "Library/LaunchAgents/local.jumpybrain.companion.plist"),
    label: "local.jumpybrain.companion", port: 4891, revision: "old",
  };
  const configPath = path.join(app, "Contents/Resources/Configuration.json");
  await writeFile(configPath, JSON.stringify(config));
  const cli = path.join(root, "bin/jumpybrain");
  return { temp, home, root, source, tools, env, installer, args, memory, support, app, config, configPath, cli };
}

test("CLI update detects its custom install, previews, updates the companion from fetched source and preserves data/settings", nativeTest, async () => {
  const f = await fixture(true);
  try {
    const originalConfig = await readFile(f.configPath, "utf8");
    const manifestBefore = await readFile(path.join(f.root, "install-manifest.json"), "utf8");
    const before = await readFile(path.join(f.root, "app/dist/cli.js"), "utf8");
    const preview = run(f.cli, ["update", "--dry-run"], f.env);
    assert.match(preview.stdout, /installed macOS companion/);
    assert.match(preview.stdout, /No automatic restart/);
    assert.equal(await readFile(f.configPath, "utf8"), originalConfig);
    assert.equal(await readFile(path.join(f.root, "install-manifest.json"), "utf8"), manifestBefore);
    await writeFile(path.join(f.source, "dist/cli.js"), `${before}\n// fetched new runtime\n`);
    const updated = run(f.cli, ["update"], f.env);
    assert.match(updated.stdout, /Updated runtime and companion/);
    assert.match(updated.stdout, /Nothing was started/);
    assert.match(await readFile(path.join(f.root, "app/dist/cli.js"), "utf8"), /fetched new runtime/);
    assert.equal(await readFile(path.join(f.app, "Contents/MacOS/jumpyBrain"), "utf8"), "new native executable\n");
    assert.equal(existsSync(path.join(f.app, "Contents/Resources/runtime")), false);
    const sourceVersion = JSON.parse(await readFile(path.join(f.source, "package.json"), "utf8")).version;
    assert.deepEqual(JSON.parse(await readFile(f.configPath, "utf8")), { ...f.config, revision: sourceVersion });
    assert.equal(await readFile(path.join(f.memory, "keep.md"), "utf8"), "# Unchanged canonical fixture\n");
    assert.equal(await readFile(path.join(f.support, "api-key"), "utf8"), `${"a".repeat(64)}\n`);
    assert.equal(existsSync(f.config.launchAgent), false, "disabled login stays disabled");
  } finally { await rm(f.temp, { recursive: true, force: true }); }
});

test("native build failure leaves CLI, companion and manifest untouched", nativeTest, async () => {
  const f = await fixture();
  try {
    const manifest = await readFile(path.join(f.root, "install-manifest.json"), "utf8");
    const config = await readFile(f.configPath, "utf8");
    await writeFile(path.join(f.root, "app/old-marker"), "old\n");
    await writeFile(path.join(f.tools, "swiftc"), "#!/bin/sh\nexit 42\n", { mode: 0o755 });
    const result = spawnSync(f.cli, ["update"], { encoding: "utf8", env: { ...process.env, ...f.env } });
    assert.notEqual(result.status, 0);
    assert.equal(await readFile(path.join(f.root, "app/old-marker"), "utf8"), "old\n");
    assert.equal(await readFile(f.configPath, "utf8"), config);
    assert.equal(await readFile(path.join(f.root, "install-manifest.json"), "utf8"), manifest);
    assert.equal(existsSync(path.join(f.root, "app.installing")), false);
  } finally { await rm(f.temp, { recursive: true, force: true }); }
});
