import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir, symlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { checkQmdInstallation } from "../scripts/qmd-install-check.mjs";
import { installFakeQmd } from "./fake-qmd-helper.js";
import { resolveQmdBinary } from "../dist/adapters/qmd/qmd-cli.js";
import { stopRootBackend } from "../dist/app/backend-host/index.js";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, "..");
const installScript = path.join(repoRoot, "scripts", "public-install.mjs");
const uninstallScript = path.join(repoRoot, "scripts", "public-uninstall.mjs");
const cliPath = path.join(repoRoot, "dist", "cli.js");

function runNode(script, args, options = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: options.cwd ?? repoRoot,
    encoding: "utf8",
    env: { ...process.env, ...options.env },
  });
  assert.equal(result.status, 0, `${path.basename(script)} failed\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  return result;
}

test("public installer installs global memory and detected integrations without npm publish", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-install-"));
  const home = path.join(temp, "home");
  const installRoot = path.join(temp, "install");
  try {
    await mkdir(path.join(home, ".codex"), { recursive: true });
    await mkdir(path.join(home, ".claude"), { recursive: true });
    await mkdir(path.join(home, ".pi"), { recursive: true });

    const result = runNode(installScript, [
      "--scope", "global",
      "--install-root", installRoot,
      "--home", home,
      "--source", repoRoot,
      "--skip-build",
      "--skip-qmd-install",
    ], { env: { HOME: home, JUMPYBRAIN_TEST_AVAILABLE_HARNESSES: "codex,claude,pi" } });

    assert.match(result.stdout, /jumpyBrain install complete/);
    assert.equal(existsSync(path.join(installRoot, "bin", "jumpybrain")), true);
    assert.equal(existsSync(path.join(installRoot, "memory", "jumpybrain.json")), true);

    const codexSkill = path.join(home, ".agents", "skills", "jumpybrain-memory", "SKILL.md");
    const claudeSkill = path.join(home, ".claude", "skills", "jumpybrain-memory", "SKILL.md");
    const piExtension = path.join(home, ".pi", "agent", "extensions", "jumpybrain-memory.ts");
    assert.equal(existsSync(codexSkill), true);
    assert.equal(existsSync(claudeSkill), true);
    assert.equal(existsSync(piExtension), true);

    const skillText = await readFile(codexSkill, "utf8");
    assert.doesNotMatch(skillText, /__JUMPYBRAIN_/);
    assert.match(skillText, new RegExp(escapeRegExp(path.join(installRoot, "memory"))));
    for (const file of [codexSkill, claudeSkill]) {
      const rendered = await readFile(file, "utf8");
      assert.match(rendered, /Authorized concurrent editing is normal/);
      assert.match(rendered, /active editor needs no extra permission/);
      assert.match(rendered, /collaborate open/);
      assert.match(rendered, /actual read-base offsets, stable client identity and resync/);
      assert.match(rendered, /intentional whole-note replacement/);
    }
    assert.match(await readFile(piExtension, "utf8"), /"remember"/);

    const manifest = JSON.parse(await readFile(path.join(installRoot, "install-manifest.json"), "utf8"));
    assert.equal(manifest.memoryRoot, path.join(installRoot, "memory"));
    assert.equal(manifest.source, repoRoot);
    assert.equal(manifest.ref, null);
    assert.equal(manifest.integrationMode, "auto");
    const sourceVersion = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8")).version;
    assert.equal(manifest.installedVersion, sourceVersion);
    assert.equal(manifest.integrations.length, 3);
    assert.equal(manifest.cliConfigPath, path.join(installRoot, "cli-config.json"));
    assert.equal(existsSync(manifest.cliConfigPath), false);
  } finally {
    const brain = path.join(installRoot, "memory");
    if (existsSync(path.join(brain, ".jumpybrain/backend/owner.json"))) await stopRootBackend(brain);
    await rm(temp, { recursive: true, force: true });
  }
});

test("public installer manages reversible per-target read-only policy and custom shim override", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-policy-install-"));
  const home = path.join(temp, "home");
  const installRoot = path.join(temp, "custom install");
  const configPath = path.join(installRoot, "cli-config.json");
  const manifestPath = path.join(installRoot, "install-manifest.json");
  const installedCli = path.join(installRoot, "bin", "jumpybrain");
  const baseArgs = [
    "--install-root", installRoot,
    "--home", home,
    "--source", repoRoot,
    "--integrations", "none",
    "--skip-build",
    "--skip-qmd-install",
    "--skip-initial-index",
  ];
  try {
    const first = runNode(installScript, [
      ...baseArgs,
      "--read-only-target", "HTTPS://MEMORY.EXAMPLE:443/path?alias=one",
      "--read-only-target", "http://127.0.0.1:4545/",
    ], { env: { HOME: home } });
    assert.match(first.stdout, /CLI remote-access policy: read-only/);
    assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")), {
      schemaVersion: 1,
      remoteTargets: [
        { origin: "http://127.0.0.1:4545", access: "read-only" },
        { origin: "https://memory.example", access: "read-only" },
      ],
    });
    const manifestText = await readFile(manifestPath, "utf8");
    assert.equal(JSON.parse(manifestText).cliConfigPath, configPath);
    assert.doesNotMatch(manifestText, /memory\.example|127\.0\.0\.1:4545/);
    const shim = await readFile(installedCli, "utf8");
    assert.match(shim, /JUMPYBRAIN_CLI_CONFIG\+x/);
    assert.match(shim, new RegExp(escapeRegExp(configPath)));

    const firstConfig = await readFile(configPath, "utf8");
    const rerun = runNode(installScript, baseArgs, { env: { HOME: home } });
    assert.match(rerun.stdout, /CLI remote-access policy: preserved/);
    assert.equal(await readFile(configPath, "utf8"), firstConfig);

    const explicitOverride = path.join(temp, "override.json");
    await writeFile(explicitOverride, JSON.stringify({ schemaVersion: 1, remoteTargets: [] }), "utf8");
    const overridden = spawnSync(installedCli, ["status", "--target-url", "https://memory.example"], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, JUMPYBRAIN_CLI_CONFIG: explicitOverride, JUMPYBRAIN_API_KEY: "", JUMPYBRAIN_ENV_FILE: "/nonexistent/jumpybrain-test.env" },
    });
    assert.notEqual(overridden.status, 0);
    assert.match(overridden.stderr, /No access key for/);
    assert.doesNotMatch(overridden.stderr, /JUMPYBRAIN_REMOTE_TARGET_READ_ONLY/);

    runNode(installScript, [...baseArgs, "--allow-write-target", "https://memory.example/another-path"], { env: { HOME: home } });
    assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).remoteTargets, [
      { origin: "http://127.0.0.1:4545", access: "read-only" },
    ]);

    const beforeConflict = await readFile(configPath, "utf8");
    const conflict = spawnSync(process.execPath, [installScript,
      ...baseArgs,
      "--read-only-target", "http://127.0.0.1:4545/path",
      "--allow-write-target", "HTTP://127.0.0.1:4545/",
    ], { encoding: "utf8", env: { ...process.env, HOME: home } });
    assert.notEqual(conflict.status, 0);
    assert.match(conflict.stderr, /appears in both/);
    assert.equal(await readFile(configPath, "utf8"), beforeConflict);

    runNode(installScript, [...baseArgs, "--allow-write-target", "http://127.0.0.1:4545"], { env: { HOME: home } });
    assert.equal(existsSync(configPath), false, "removing the final policy should not persist a redundant writable config");

    const dryRoot = path.join(temp, "dry-install");
    const dry = runNode(installScript, [
      "--install-root", dryRoot,
      "--home", home,
      "--source", repoRoot,
      "--dry-run",
      "--skip-qmd-install",
      "--read-only-target", "https://dry.example",
    ], { env: { HOME: home } });
    assert.match(dry.stdout, /CLI remote-access policy: read-only https:\/\/dry\.example/);
    assert.equal(existsSync(path.join(dryRoot, "cli-config.json")), false);

    runNode(installScript, [...baseArgs, "--read-only-target", "https://cleanup.example"], { env: { HOME: home } });
    assert.equal(existsSync(configPath), true);
    const uninstall = runNode(uninstallScript, ["--install-root", installRoot, "--home", home], { env: { HOME: home } });
    assert.match(uninstall.stdout, new RegExp(escapeRegExp(configPath)));
    assert.equal(existsSync(configPath), false);
    assert.equal(existsSync(path.join(installRoot, "memory", "jumpybrain.json")), true);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("public installer supports project scope without touching global skill locations", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-project-install-"));
  const home = path.join(temp, "home");
  const project = path.join(temp, "project");
  const installRoot = path.join(temp, "install");
  try {
    await mkdir(project, { recursive: true });
    runNode(installScript, [
      "--scope", "project",
      "--install-root", installRoot,
      "--home", home,
      "--cwd", project,
      "--source", repoRoot,
      "--integrations", "all",
      "--skip-build",
      "--skip-qmd-install",
    ], { cwd: project, env: { HOME: home } });

    assert.equal(existsSync(path.join(project, "memory", "jumpybrain.json")), true);
    assert.equal(existsSync(path.join(project, ".agents", "skills", "jumpybrain-memory", "SKILL.md")), true);
    assert.equal(existsSync(path.join(project, ".claude", "skills", "jumpybrain-memory", "SKILL.md")), true);
    assert.equal(existsSync(path.join(project, ".pi", "extensions", "jumpybrain-memory.ts")), true);
    assert.equal(existsSync(path.join(home, ".agents", "skills", "jumpybrain-memory", "SKILL.md")), false);
  } finally {
    const brain = path.join(project, "memory");
    if (existsSync(path.join(brain, ".jumpybrain/backend/owner.json"))) await stopRootBackend(brain);
    await rm(temp, { recursive: true, force: true });
  }
});

test("public installer rerun updates only app and CLI while preserving memory, settings, and integrations", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-idempotent-install-"));
  const home = path.join(temp, "home");
  const installRoot = path.join(temp, "install");
  try {
    const args = [
      "--install-root", installRoot,
      "--home", home,
      "--source", repoRoot,
      "--integrations", "all",
      "--skip-build",
      "--skip-qmd-install",
      "--skip-initial-index",
    ];
    runNode(installScript, args, { env: { HOME: home } });
    const configPath = path.join(installRoot, "memory", "jumpybrain.json");
    const memoryPath = path.join(installRoot, "memory", "notes", "keep.md");
    const codexSkill = path.join(home, ".agents", "skills", "jumpybrain-memory", "SKILL.md");
    const manifestPath = path.join(installRoot, "install-manifest.json");
    const firstConfig = await readFile(configPath, "utf8");
    const firstManifest = JSON.parse(await readFile(manifestPath, "utf8"));
    await writeFile(memoryPath, "# Preserve me\n", "utf8");
    await writeFile(codexSkill, "# User-customized integration\n", "utf8");

    const result = runNode(installScript, args, { env: { HOME: home } });

    assert.match(result.stdout, /Existing managed installation detected/);
    assert.match(result.stdout, /Updating app and CLI only/);
    assert.match(result.stdout, /jumpyBrain update complete/);
    assert.doesNotMatch(result.stdout, /Initializing memory root/);
    assert.doesNotMatch(result.stdout, /Building initial memory index/);
    assert.equal(await readFile(configPath, "utf8"), firstConfig);
    assert.equal(await readFile(memoryPath, "utf8"), "# Preserve me\n");
    assert.equal(await readFile(codexSkill, "utf8"), "# User-customized integration\n");

    const updatedManifest = JSON.parse(await readFile(manifestPath, "utf8"));
    assert.equal(updatedManifest.createdAt, firstManifest.createdAt);
    assert.deepEqual(updatedManifest.integrations, firstManifest.integrations);
    assert.deepEqual(updatedManifest.installerOptions, firstManifest.installerOptions);

    const differentMemoryRoot = path.join(temp, "different-memory");
    const settingsChange = spawnSync(process.execPath, [installScript,
      "--install-root", installRoot,
      "--home", home,
      "--source", repoRoot,
      "--memory-root", differentMemoryRoot,
      "--skip-build",
    ], { encoding: "utf8", env: { ...process.env, HOME: home } });
    assert.notEqual(settingsChange.status, 0);
    assert.match(settingsChange.stderr, /Refusing to change it during an app\/CLI-only update/);
    assert.equal(existsSync(differentMemoryRoot), false);
    assert.equal(await readFile(configPath, "utf8"), firstConfig);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("failed app update leaves the existing CLI installation intact", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-failed-update-"));
  const home = path.join(temp, "home");
  const installRoot = path.join(temp, "install");
  const badSource = path.join(temp, "bad-source");
  try {
    runNode(installScript, [
      "--install-root", installRoot,
      "--home", home,
      "--source", repoRoot,
      "--integrations", "none",
      "--skip-build",
      "--skip-qmd-install",
      "--skip-initial-index",
    ], { env: { HOME: home } });

    const appMarker = path.join(installRoot, "app", "existing-app.txt");
    const cliPath = path.join(installRoot, "bin", "jumpybrain");
    const configPath = path.join(installRoot, "memory", "jumpybrain.json");
    const firstConfig = await readFile(configPath, "utf8");
    await writeFile(appMarker, "working install\n", "utf8");
    await mkdir(badSource, { recursive: true });

    const result = spawnSync(process.execPath, [installScript,
      "--install-root", installRoot,
      "--home", home,
      "--source", badSource,
      "--skip-build",
    ], { encoding: "utf8", env: { ...process.env, HOME: home } });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /dist\/cli\.js is missing/);
    assert.equal(await readFile(appMarker, "utf8"), "working install\n");
    assert.equal(existsSync(cliPath), true);
    assert.equal(await readFile(configPath, "utf8"), firstConfig);
    assert.equal(existsSync(`${path.join(installRoot, "app")}.installing`), false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("CLI update dry run uses installer manifest without mutating memory", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-update-"));
  const home = path.join(temp, "home");
  const installRoot = path.join(temp, "install");
  try {
    runNode(installScript, [
      "--install-root", installRoot,
      "--home", home,
      "--source", repoRoot,
      "--integrations", "none",
      "--skip-build",
      "--skip-qmd-install",
      "--skip-initial-index",
    ], { env: { HOME: home } });

    const configPath = path.join(installRoot, "memory", "jumpybrain.json");
    const firstConfig = await readFile(configPath, "utf8");
    const installedCli = path.join(installRoot, "bin", "jumpybrain");
    const result = spawnSync(installedCli, ["update", "--dry-run", "--install-root", installRoot], {
      cwd: temp,
      encoding: "utf8",
      env: { ...process.env, HOME: home },
    });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /jumpyBrain update dry run/);
    assert.match(result.stdout, new RegExp(escapeRegExp(`Install root: ${installRoot}`)));
    assert.match(result.stdout, new RegExp(escapeRegExp(`Memory root: ${path.join(installRoot, "memory")}`)));
    assert.match(result.stdout, /--skip-build/);
    assert.equal(await readFile(configPath, "utf8"), firstConfig);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("public uninstall preserves memory by default and can delete it explicitly", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-uninstall-"));
  const home = path.join(temp, "home");
  const installRoot = path.join(temp, "install");
  try {
    runNode(installScript, [
      "--install-root", installRoot,
      "--home", home,
      "--source", repoRoot,
      "--integrations", "all",
      "--skip-build",
      "--skip-qmd-install",
    ], { env: { HOME: home } });

    runNode(uninstallScript, ["--install-root", installRoot, "--home", home], { env: { HOME: home } });
    assert.equal(existsSync(path.join(installRoot, "bin", "jumpybrain")), false);
    assert.equal(existsSync(path.join(installRoot, "app")), false);
    assert.equal(existsSync(path.join(installRoot, "memory", "jumpybrain.json")), true);

    await writeFile(path.join(installRoot, "install-manifest.json"), JSON.stringify({
      version: 1,
      installer: "jumpybrain-installer",
      installRoot,
      appDir: path.join(installRoot, "app"),
      binDir: path.join(installRoot, "bin"),
      cliPath: path.join(installRoot, "bin", "jumpybrain"),
      cliConfigPath: path.join(installRoot, "cli-config.json"),
      memoryRoot: path.join(installRoot, "memory"),
      integrations: [],
      files: [path.join(installRoot, "bin", "jumpybrain")],
    }, null, 2));
    runNode(uninstallScript, ["--install-root", installRoot, "--home", home, "--delete-memory"], { env: { HOME: home } });
    assert.equal(existsSync(path.join(installRoot, "memory")), false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QMD binary resolution supports installer override before PATH fallback", () => {
  assert.equal(resolveQmdBinary({ JUMPYBRAIN_QMD_BIN: "/tmp/qmd-custom" }), "/tmp/qmd-custom");
  assert.equal(resolveQmdBinary({}), "qmd");
});

test("CLI doctor reports machine-readable installer diagnostics", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-doctor-"));
  try {
    const memoryRoot = path.join(temp, "memory");
    const init = spawnSync(process.execPath, [cliPath, "init", "--root", memoryRoot], { encoding: "utf8" });
    assert.equal(init.status, 0, init.stderr);
    const result = spawnSync(process.execPath, [cliPath, "doctor", "--root", memoryRoot, "--json"], {
      encoding: "utf8",
      env: { ...process.env, HOME: temp, JUMPYBRAIN_QMD_BIN: process.execPath },
    });
    assert.equal(result.status, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.cli.ok, true);
    assert.equal(payload.node.ok, true);
    assert.equal(payload.qmd.ok, false, "Node --version is not the required QMD 2.9.0");
    assert.equal(payload.memoryRoot.ok, true);
    assert.equal(payload.memoryRoot.root, await realpath(memoryRoot));
    assert.equal(payload.integrations.codex.ok, false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("public installer leaves incompatible global QMD alone and installs a locked private CLI plus SDK", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-qmd-pinned-install-"));
  try {
    const { bin } = await installFakeQmd(temp);
    await writeFile(bin, '#!/bin/sh\nprintf "qmd 2.9.0\\n"\n', { mode: 0o755 });
    const metadataPath = path.resolve(bin, "../../package.json");
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    await writeFile(metadataPath, JSON.stringify({ ...metadata, version: "2.8.2" }));
    const tools = path.join(temp, "tools");
    await mkdir(tools);
    await symlink(bin, path.join(tools, "qmd"));
    const receipt = path.join(temp, "npm-call.json");
    await writeFile(path.join(tools, "npm"), `#!${process.execPath}
const fs = require("node:fs");
if(process.argv[2] === "--version") { console.log("11.0.0"); process.exit(0); }
fs.writeFileSync(${JSON.stringify(receipt)}, JSON.stringify(process.argv.slice(2)));
const path = require("node:path");
const target = path.join(process.cwd(), "node_modules/@tobilu/qmd");
fs.cpSync(${JSON.stringify(path.dirname(metadataPath))}, target, { recursive: true });
fs.writeFileSync(path.join(target, "package.json"), ${JSON.stringify(JSON.stringify(metadata))});
fs.mkdirSync(path.join(process.cwd(), "node_modules/.bin"), { recursive: true });
fs.symlinkSync("../@tobilu/qmd/bin/query.cjs", path.join(process.cwd(), "node_modules/.bin/qmd"));
`, { mode: 0o755 });
    const args = ["--install-root", path.join(temp, "install"), "--home", path.join(temp, "home"), "--source", repoRoot, "--skip-build", "--skip-initial-index", "--integrations", "none"];
    const env = { JUMPYBRAIN_QMD_BIN: "", PATH: `${tools}${path.delimiter}${process.env.PATH}` };
    const preview = runNode(installScript, [...args, "--dry-run"], { env });
    assert.match(preview.stdout, /Would install private QMD CLI \+ SDK/);
    assert.equal(existsSync(receipt), false, "preview never installs");
    runNode(installScript, args, { env });
    assert.deepEqual(JSON.parse(await readFile(receipt, "utf8")), ["ci", "--no-audit", "--no-fund"]);
    assert.equal(checkQmdInstallation(bin), false, "global installation is untouched");
    await rm(receipt);
    const update = runNode(installScript, args, { env });
    assert.match(update.stdout, /Selected QMD CLI \+ SDK/);
    assert.equal(existsSync(receipt), false, "compatible updates do not reinstall");
  } finally { await rm(temp, { recursive: true, force: true }); }
});
