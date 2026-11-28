#!/usr/bin/env node
// Installer-only capability check. Never imports QMD or initializes models/state.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const QMD_PACKAGE = "@tobilu/qmd@2.9.0";
export const QMD_VERSION = "2.9.0";
/**
 * Engines a jumpyBrain runtime still accepts for a transition but the installer
 * no longer selects: a recorded engine at one of these versions is replaced by
 * a private QMD_VERSION engine instead of failing the update.
 */
export const OUTDATED_QMD_VERSIONS = ["2.8.3"];

/**
 * `allowOutdated` also accepts OUTDATED_QMD_VERSIONS. Only the native app build
 * uses it: an in-app update keeps the CLI's recorded engine, which the runtime
 * still accepts, so the incoming build must not refuse it.
 */
export function checkQmdInstallation(binary = "qmd", env = process.env, { allowOutdated = false } = {}) {
  return inspectQmdInstallation(binary, env, { allowOutdated }).ok;
}

/** `{ ok, version }`: version is the QMD package version found, even when it is not accepted. */
export function inspectQmdInstallation(binary = "qmd", env = process.env, { allowOutdated = false } = {}) {
  const accepted = allowOutdated ? [QMD_VERSION, ...OUTDATED_QMD_VERSIONS] : [QMD_VERSION];
  try {
    const candidate = path.isAbsolute(binary) || binary.includes(path.sep) ? binary
      : (env.PATH ?? "").split(path.delimiter).map(dir => path.join(dir, binary)).find(file => existsSync(file));
    if (!candidate) return { ok: false };
    let dir = path.dirname(realpathSync(candidate));
    while (true) {
      const manifest = path.join(dir, "package.json");
      if (existsSync(manifest)) {
        const pkg = JSON.parse(readFileSync(manifest, "utf8"));
        if (pkg.name === "@tobilu/qmd") {
          const found = typeof pkg.version === "string" ? pkg.version : undefined;
          if (!accepted.includes(pkg.version) || !["index.js", "store.js", "llm.js"].every(file => statSync(path.join(dir, "dist", file)).isFile())) return { ok: false, version: found };
          const result = spawnSync(candidate, ["--version"], { encoding: "utf8", env, timeout: 10_000 });
          const version = result.stdout?.trim().match(/^(?:qmd\s+)?v?(\d+\.\d+\.\d+)(?:\s+\([a-f0-9]+\))?$/i)?.[1];
          return { ok: result.status === 0 && version === pkg.version, version: found };
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) return { ok: false };
      dir = parent;
    }
  } catch { return { ok: false }; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const allowOutdated = args.includes("--allow-outdated");
  const binary = args.find(arg => arg !== "--allow-outdated") || "qmd";
  if (!checkQmdInstallation(binary, process.env, { allowOutdated })) {
    console.error(`Install ${QMD_PACKAGE} with CLI and SDK together; check JUMPYBRAIN_QMD_BIN/PATH.`);
    process.exitCode = 1;
  }
}
