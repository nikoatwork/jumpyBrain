import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir, symlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { checkQmdInstallation, QMD_PACKAGE } from "../scripts/qmd-install-check.mjs";
import { installFakeQmd } from "./fake-qmd-helper.js";
import { resolveQmdBinary } from "../dist/adapters/qmd/qmd-cli.js";
import { stopRootBackend } from "../dist/app/backend-host/index.js";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, "..");
const installScript = path.join(repoRoot, "scripts", "public-install.mjs");
const uninstallScript = path.join(repoRoot, "scripts", "public-uninstall.mjs");
const cliPath = path.join(repoRoot, "dist", "cli.js");

test("public install docs and shell wrappers use the canonical master branch", async () => {
  const readRepoFile = (relativePath) => readFile(path.join(repoRoot, relativePath), "utf8");
  const [readme, installDocs, installShell, uninstallShell] = await Promise.all([
    readRepoFile("README.md"),
    readRepoFile("docs/install.md"),
    readRepoFile("install.sh"),
    readRepoFile("uninstall.sh"),
  ]);

  assert.doesNotMatch(`${readme}\n${installDocs}`, /raw\.githubusercontent\.com\/nikoatwork\/jumpyBrain\/main\//);
  assert.match(readme, /raw\.githubusercontent\.com\/nikoatwork\/jumpyBrain\/master\/install\.sh/);
  assert.match(installDocs, /raw\.githubusercontent\.com\/nikoatwork\/jumpyBrain\/master\/install\.sh/);
  assert.match(installDocs, /raw\.githubusercontent\.com\/nikoatwork\/jumpyBrain\/master\/uninstall\.sh/);
  assert.match(installShell, /JUMPYBRAIN_INSTALLER_REF:-master/);
  assert.doesNotMatch(installShell, /exec node scripts\/public-install/);
  assert.match(uninstallShell, /JUMPYBRAIN_INSTALL_REF:-master/);
  assert.doesNotMatch(`${installShell}\n${uninstallShell}`, /JUMPYBRAIN_INSTALL_REF:-main/);
});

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

test("installer refuses to modify malformed existing CLI policy", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-malformed-policy-install-"));
  const home = path.join(temp, "home");
  const installRoot = path.join(temp, "install");
  const configPath = path.join(installRoot, "cli-config.json");
  const args = [
    "--install-root", installRoot, "--home", home, "--source", repoRoot, "--integrations", "none",
    "--skip-build", "--skip-qmd-install", "--skip-initial-index",
  ];
  try {
    runNode(installScript, [...args, "--read-only-target", "https://memory.example"], { env: { HOME: home } });
    await writeFile(configPath, "{ malformed\n", "utf8");
    const result = spawnSync(process.execPath, [installScript, ...args, "--allow-write-target", "https://memory.example"], {
      encoding: "utf8",
      env: { ...process.env, HOME: home },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Cannot safely update CLI policy/);
    assert.equal(await readFile(configPath, "utf8"), "{ malformed\n");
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

test("copy-paste installer rerun preserves a recorded non-default ref", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-ref-rerun-"));
  const home = path.join(temp, "home");
  const installRoot = path.join(temp, "install");
  const manifestPath = path.join(installRoot, "install-manifest.json");
  try {
    runNode(installScript, [
      "--install-root", installRoot,
      "--home", home,
      "--source", repoRoot,
      "--ref", "pinned-release",
      "--integrations", "none",
      "--skip-build",
      "--skip-qmd-install",
      "--skip-initial-index",
    ], { env: { HOME: home } });

    const env = { ...process.env, HOME: home, JUMPYBRAIN_RAW_BASE: `file://${repoRoot}` };
    delete env.JUMPYBRAIN_INSTALL_REF;
    const result = spawnSync("sh", [path.join(repoRoot, "install.sh"),
      "--install-root", installRoot,
      "--home", home,
      "--skip-build",
    ], { cwd: repoRoot, encoding: "utf8", env });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(await readFile(manifestPath, "utf8")).ref, "pinned-release");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("remote installer refs check out the fetched commit instead of assuming a local branch", async () => {
  const source = await readFile(installScript, "utf8");
  assert.match(source, /git", \["checkout", "--detach", "FETCH_HEAD"\]/);
  assert.match(source, /if \(fetch\.status === 0\)/);
});

test("public installer refuses unmanaged or corrupt existing installation layouts", async (t) => {
  await t.test("missing manifest", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-unmanaged-install-"));
    const installRoot = path.join(temp, "install");
    const marker = path.join(installRoot, "app", "keep.txt");
    try {
      await mkdir(path.dirname(marker), { recursive: true });
      await writeFile(marker, "do not overwrite\n", "utf8");
      const result = spawnSync(process.execPath, [installScript,
        "--install-root", installRoot,
        "--source", repoRoot,
        "--skip-build",
        "--skip-qmd-install",
      ], { encoding: "utf8", env: { ...process.env, HOME: temp } });

      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /no valid install-manifest\.json owns it/);
      assert.match(result.stderr, /Refusing to overwrite app or CLI files/);
      assert.equal(await readFile(marker, "utf8"), "do not overwrite\n");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  await t.test("corrupt manifest", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-corrupt-install-"));
    const installRoot = path.join(temp, "install");
    const marker = path.join(installRoot, "app", "keep.txt");
    try {
      await mkdir(path.dirname(marker), { recursive: true });
      await writeFile(marker, "do not overwrite\n", "utf8");
      await writeFile(path.join(installRoot, "install-manifest.json"), "not json\n", "utf8");
      const result = spawnSync(process.execPath, [installScript,
        "--install-root", installRoot,
        "--source", repoRoot,
        "--skip-build",
        "--skip-qmd-install",
      ], { encoding: "utf8", env: { ...process.env, HOME: temp } });

      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /is not valid JSON/);
      assert.match(result.stderr, /Refusing to overwrite it/);
      assert.equal(await readFile(marker, "utf8"), "do not overwrite\n");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  await t.test("marker-only manifest", () => assertManagedManifestRefused(
    () => ({ installer: "jumpybrain-installer" }),
    /manifest version undefined is unsupported/,
  ));

  await t.test("unsupported manifest version", () => assertManagedManifestRefused(
    ({ installRoot, appDir, binDir, cliPath }) => ({
      version: 2,
      installer: "jumpybrain-installer",
      installRoot,
      appDir,
      binDir,
      cliPath,
      scope: "global",
      integrationMode: "none",
    }),
    /manifest version 2 is unsupported/,
  ));

  await t.test("malformed ownership path", () => assertManagedManifestRefused(
    ({ installRoot, appDir, binDir, cliPath }) => ({
      version: 1,
      installer: "jumpybrain-installer",
      installRoot,
      appDir: { path: appDir },
      binDir,
      cliPath,
      scope: "global",
      integrationMode: "none",
    }),
    /manifest appDir must be a non-empty path/,
  ));
});

async function assertManagedManifestRefused(createManifest, expectedError) {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-invalid-manifest-"));
  const installRoot = path.join(temp, "install");
  const appDir = path.join(installRoot, "app");
  const binDir = path.join(installRoot, "bin");
  const cliPath = path.join(binDir, "jumpybrain");
  const marker = path.join(appDir, "keep.txt");
  try {
    await mkdir(appDir, { recursive: true });
    await writeFile(marker, "do not overwrite\n", "utf8");
    await writeFile(path.join(installRoot, "install-manifest.json"), JSON.stringify(
      createManifest({ installRoot, appDir, binDir, cliPath }),
      null,
      2,
    ));

    const result = spawnSync(process.execPath, [installScript,
      "--install-root", installRoot,
      "--source", repoRoot,
      "--skip-build",
      "--skip-qmd-install",
    ], { encoding: "utf8", env: { ...process.env, HOME: temp } });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expectedError);
    assert.equal(await readFile(marker, "utf8"), "do not overwrite\n");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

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

test("CLI update fails clearly without an installer manifest", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-update-missing-"));
  try {
    const result = spawnSync(process.execPath, [cliPath, "update", "--install-root", path.join(temp, "missing")], {
      encoding: "utf8",
      env: { ...process.env, HOME: temp },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /No jumpyBrain installer manifest found/);
    assert.match(result.stderr, /rerun install\.sh/);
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

test("public uninstaller fails closed on invalid ownership manifests", async (t) => {
  const cases = [
    ["missing manifest", undefined, /no .*install-manifest\.json exists to prove ownership/],
    ["corrupt manifest", "{ nope\n", /is not valid JSON/],
    ["unsupported manifest", { version: 2, installer: "jumpybrain-installer" }, /manifest version 2 is unsupported/],
  ];

  for (const [name, manifest, expected] of cases) {
    await t.test(name, async () => {
      const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-uninstall-invalid-"));
      const installRoot = path.join(temp, "install");
      const marker = path.join(installRoot, "app", "keep.txt");
      try {
        await mkdir(path.dirname(marker), { recursive: true });
        await writeFile(marker, "keep\n", "utf8");
        if (manifest !== undefined) {
          await writeFile(path.join(installRoot, "install-manifest.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest), "utf8");
        }
        const result = spawnSync(process.execPath, [uninstallScript, "--install-root", installRoot, "--home", temp], {
          encoding: "utf8",
          env: { ...process.env, HOME: temp },
        });
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, expected);
        assert.equal(await readFile(marker, "utf8"), "keep\n");
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    });
  }
});

test("public uninstaller validates every recorded removal path before mutation", async (t) => {
  async function fixture() {
    const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-uninstall-paths-"));
    const home = path.join(temp, "home");
    const installRoot = path.join(temp, "install");
    runNode(installScript, [
      "--install-root", installRoot,
      "--home", home,
      "--source", repoRoot,
      "--integrations", "none",
      "--skip-build",
      "--skip-qmd-install",
      "--skip-initial-index",
    ], { env: { HOME: home } });
    return { temp, home, installRoot, manifestPath: path.join(installRoot, "install-manifest.json") };
  }

  await t.test("selected root mismatch", async () => {
    const state = await fixture();
    const otherRoot = path.join(state.temp, "other");
    try {
      await mkdir(otherRoot, { recursive: true });
      await writeFile(path.join(otherRoot, "install-manifest.json"), await readFile(state.manifestPath, "utf8"), "utf8");
      const result = spawnSync(process.execPath, [uninstallScript, "--install-root", otherRoot, "--home", state.home], { encoding: "utf8", env: { ...process.env, HOME: state.home } });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /manifest installRoot does not match/);
      assert.equal(existsSync(path.join(state.installRoot, "app")), true);
    } finally {
      await rm(state.temp, { recursive: true, force: true });
    }
  });

  await t.test("arbitrary manifest file", async () => {
    const state = await fixture();
    const victim = path.join(state.temp, "keep.txt");
    try {
      const manifest = JSON.parse(await readFile(state.manifestPath, "utf8"));
      await writeFile(victim, "keep\n", "utf8");
      manifest.files.push(victim);
      await writeFile(state.manifestPath, JSON.stringify(manifest), "utf8");
      const result = spawnSync(process.execPath, [uninstallScript, "--install-root", state.installRoot, "--home", state.home], { encoding: "utf8", env: { ...process.env, HOME: state.home } });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /only the recorded CLI and integration paths/);
      assert.equal(await readFile(victim, "utf8"), "keep\n");
      assert.equal(existsSync(path.join(state.installRoot, "app")), true);
    } finally {
      await rm(state.temp, { recursive: true, force: true });
    }
  });

  await t.test("dry run preserves custom-root install and memory", async () => {
    const state = await fixture();
    try {
      const result = runNode(uninstallScript, ["--install-root", state.installRoot, "--home", state.home, "--dry-run"], { env: { HOME: state.home } });
      assert.match(result.stdout, /jumpyBrain uninstall dry run complete\. No changes made/);
      assert.match(result.stdout, /Would remove:/);
      assert.doesNotMatch(result.stdout, /jumpyBrain uninstall complete|^Removed:/m);
      assert.equal(existsSync(path.join(state.installRoot, "app")), true);
      assert.equal(existsSync(path.join(state.installRoot, "memory", "jumpybrain.json")), true);
      assert.equal(existsSync(state.manifestPath), true);
    } finally {
      await rm(state.temp, { recursive: true, force: true });
    }
  });

  await t.test("delete-memory rejects unmarked roots without removing the app", async () => {
    const state = await fixture();
    try {
      const manifest = JSON.parse(await readFile(state.manifestPath, "utf8"));
      const unsafeMemory = path.join(state.temp, "not-memory");
      await mkdir(unsafeMemory, { recursive: true });
      await writeFile(path.join(unsafeMemory, "keep.txt"), "keep\n", "utf8");
      manifest.memoryRoot = unsafeMemory;
      await writeFile(state.manifestPath, JSON.stringify(manifest), "utf8");
      const result = spawnSync(process.execPath, [uninstallScript, "--install-root", state.installRoot, "--home", state.home, "--delete-memory"], { encoding: "utf8", env: { ...process.env, HOME: state.home } });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /no jumpybrain\.json found/);
      assert.equal(await readFile(path.join(unsafeMemory, "keep.txt"), "utf8"), "keep\n");
    } finally {
      await rm(state.temp, { recursive: true, force: true });
    }
  });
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


test("installer QMD check requires exact package, SDK files, and matching executable version", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-qmd-install-check-"));
  try {
    const { bin } = await installFakeQmd(temp);
    const pkg = path.resolve(bin, "../..");
    const metadataPath = path.join(pkg, "package.json");
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    await writeFile(bin, '#!/bin/sh\nprintf "qmd 2.9.0 (aa247d0)\\n"\n', { mode: 0o755 });
    assert.equal(checkQmdInstallation(bin), true);
    const linked = path.join(temp, "qmd");
    await symlink(bin, linked);
    assert.equal(checkQmdInstallation(linked), true, "global npm-style symlinks resolve to package");
    const standalone = path.join(temp, "standalone-qmd");
    await writeFile(standalone, await readFile(bin), { mode: 0o755 });
    assert.equal(checkQmdInstallation(standalone), false, "version output alone is insufficient");
    for (const version of ["2.8.3", "2.8.2", "2.9.1", "3.0.0"]) {
      await writeFile(metadataPath, JSON.stringify({ ...metadata, version }));
      assert.equal(checkQmdInstallation(bin), false, version);
    }
    // The native app build accepts the transitional engine an in-app update keeps.
    await writeFile(metadataPath, JSON.stringify({ ...metadata, version: "2.8.3" }));
    await writeFile(bin, '#!/bin/sh\nprintf "qmd 2.8.3 (facd35e)\\n"\n');
    assert.equal(checkQmdInstallation(bin), false, "installer still refuses 2.8.3");
    assert.equal(checkQmdInstallation(bin, process.env, { allowOutdated: true }), true, "native build accepts 2.8.3");
    const check = path.join(repoRoot, "scripts/qmd-install-check.mjs");
    assert.equal(spawnSync(process.execPath, [check, bin]).status, 1);
    assert.equal(spawnSync(process.execPath, [check, "--allow-outdated", bin]).status, 0);
    for (const version of ["2.8.2", "2.9.1", "3.0.0"]) {
      await writeFile(metadataPath, JSON.stringify({ ...metadata, version }));
      assert.equal(checkQmdInstallation(bin, process.env, { allowOutdated: true }), false, `outdated allowance stays exact: ${version}`);
    }
    await writeFile(bin, '#!/bin/sh\nprintf "qmd 2.9.0 (aa247d0)\\n"\n');
    await writeFile(metadataPath, JSON.stringify(metadata));
    await writeFile(bin, '#!/bin/sh\nprintf "qmd 2.9.1\\n"\n');
    assert.equal(checkQmdInstallation(bin), false, "CLI must match package version");
    await writeFile(bin, '#!/bin/sh\nprintf "qmd 2.9.0\\n"\n');
    await rm(path.join(pkg, "dist/store.js"));
    assert.equal(checkQmdInstallation(bin), false, "incomplete SDK rejected");
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test("installer rejects shadowing incompatible override or skips it explicitly, without initial index", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-qmd-override-"));
  try {
    const args = ["--dry-run", "--source", repoRoot, "--install-root", path.join(temp, "install"), "--home", temp, "--integrations", "none"];
    const env = { ...process.env, JUMPYBRAIN_QMD_BIN: process.execPath };
    const result = spawnSync(process.execPath, [installScript, ...args], { env, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Selected QMD is incompatible.*@tobilu\/qmd@2\.9\.0/);
    const skipped = runNode(installScript, [...args, "--skip-qmd-install"], { env });
    assert.match(skipped.stdout, /skipping install and initial index/);
    assert.doesNotMatch(skipped.stdout, /QMD available/);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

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

test("installer rerun replaces a recorded outdated QMD 2.8.3 engine with the private 2.9.0 engine, but keeps failing on other incompatible ones", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-qmd-outdated-"));
  try {
    // An earlier installation recorded this engine; it is outside the install root.
    const { bin } = await installFakeQmd(path.join(temp, "old"));
    await writeFile(bin, '#!/bin/sh\nprintf "qmd 2.9.0\\n"\n', { mode: 0o755 });
    const metadataPath = path.resolve(bin, "../../package.json");
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    const tools = path.join(temp, "tools");
    await mkdir(tools);
    const receipt = path.join(temp, "npm-call.json");
    await writeFile(path.join(tools, "npm"), `#!${process.execPath}
const fs = require("node:fs");
if(process.argv[2] === "--version") { console.log("11.0.0"); process.exit(0); }
fs.writeFileSync(${JSON.stringify(receipt)}, JSON.stringify(process.argv.slice(2)));
const path = require("node:path");
const target = path.join(process.cwd(), "node_modules/@tobilu/qmd");
fs.cpSync(${JSON.stringify(path.dirname(metadataPath))}, target, { recursive: true });
fs.writeFileSync(path.join(target, "package.json"), ${JSON.stringify(JSON.stringify(metadata))});
fs.writeFileSync(path.join(target, "bin/query.cjs"), '#!/bin/sh\\nprintf "qmd 2.9.0\\\\n"\\n', { mode: 0o755 });
fs.mkdirSync(path.join(process.cwd(), "node_modules/.bin"), { recursive: true });
fs.symlinkSync("../@tobilu/qmd/bin/query.cjs", path.join(process.cwd(), "node_modules/.bin/qmd"));
`, { mode: 0o755 });
    const installRoot = path.join(temp, "install");
    const args = ["--install-root", installRoot, "--home", path.join(temp, "home"), "--source", repoRoot, "--skip-build", "--skip-initial-index", "--integrations", "none"];
    const env = { PATH: `${tools}${path.delimiter}${process.env.PATH}` };
    runNode(installScript, args, { env: { ...env, JUMPYBRAIN_QMD_BIN: bin } });
    const manifestPath = path.join(installRoot, "install-manifest.json");
    assert.equal(JSON.parse(await readFile(manifestPath, "utf8")).qmd, await realpath(bin));
    assert.equal(existsSync(receipt), false);
    // The recorded engine is now the transitional 2.8.3 (e.g. installed by an older release).
    await writeFile(metadataPath, JSON.stringify({ ...metadata, version: "2.8.3" }));
    await writeFile(bin, '#!/bin/sh\nprintf "qmd 2.8.3\\n"\n', { mode: 0o755 });
    const preview = runNode(installScript, [...args, "--dry-run", "--json"], { env: { ...env, JUMPYBRAIN_QMD_BIN: "" } });
    assert.deepEqual(JSON.parse(preview.stdout).replacedEngine, { path: await realpath(bin), version: "2.8.3" });
    assert.equal(existsSync(receipt), false, "preview never installs");
    const update = runNode(installScript, args, { env: { ...env, JUMPYBRAIN_QMD_BIN: "" } });
    assert.match(update.stdout, /recorded QMD 2\.8\.3 engine is outdated; moving this installation to @tobilu\/qmd@2\.9\.0/);
    assert.deepEqual(JSON.parse(await readFile(receipt, "utf8")), ["ci", "--no-audit", "--no-fund"]);
    const updated = JSON.parse(await readFile(manifestPath, "utf8"));
    assert.ok(updated.qmd.startsWith(path.join(installRoot, "engines", "qmd-2.9.0-")), updated.qmd);
    assert.equal(checkQmdInstallation(updated.qmd), true);
    assert.ok(existsSync(bin), "the old engine stays for the retained previous runtime");
    // Any other incompatible recorded engine still fails visibly.
    await writeFile(manifestPath, JSON.stringify({ ...updated, qmd: await realpath(bin) }));
    await writeFile(metadataPath, JSON.stringify({ ...metadata, version: "2.8.2" }));
    const broken = spawnSync(process.execPath, [installScript, ...args], { env: { ...process.env, ...env, JUMPYBRAIN_QMD_BIN: "" }, encoding: "utf8" });
    assert.notEqual(broken.status, 0);
    assert.match(broken.stderr, /Selected QMD is incompatible \(recorded engine/);
  } finally {
    await stopRootBackend(path.join(temp, "install", "memory")).catch(() => {});
    await rm(temp, { recursive: true, force: true });
  }
});

test("supported distribution entrypoints ship the QMD check and pin Docker installs", async () => {
  const shell = await readFile(path.join(repoRoot, "install.sh"), "utf8");
  const docker = await readFile(path.join(repoRoot, "deploy/Dockerfile"), "utf8");
  const companion = await readFile(path.join(repoRoot, "integrations/macos-companion/install.py"), "utf8");
  const pkg = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
  const engine = JSON.parse(await readFile(path.join(repoRoot, "scripts/engine/package.json"), "utf8"));
  const engineLock = JSON.parse(await readFile(path.join(repoRoot, "scripts/engine/package-lock.json"), "utf8"));
  // Every bootstrap downloads the QMD check; only a local install adds the engine recipe.
  assert.match(shell, /^HELPERS='.*scripts\/qmd-install-check\.mjs/m);
  assert.match(shell, /\[ "\$REMOTE_ONLY" = 1 \] \|\| HELPERS="\$HELPERS .*scripts\/engine\/package-lock\.json"/);
  assert.match(shell, /for FILE in \$HELPERS; do/);
  assert.match(docker, /COPY scripts\/engine\/package\.json scripts\/engine\/package-lock\.json/);
  assert.match(docker, /npm ci --omit=dev/);
  assert.equal(engine.dependencies["@tobilu/qmd"], "2.9.0");
  assert.equal(engineLock.packages["node_modules/@tobilu/qmd"].version, "2.9.0");
  assert.match(docker, /node scripts\/qmd-install-check\.mjs qmd/);
  assert.match(companion, /runtime \/ "scripts\/qmd-install-check\.mjs", "--allow-outdated", config\["qmd"\]/);
  assert.ok(pkg.files.includes("scripts/qmd-install-check.mjs"));
});
