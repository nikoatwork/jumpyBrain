import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cliPath = path.join(repoRoot, "dist", "cli.js");

function runCli(args, options = {}, succeed = false) {
  const result = spawnSync(process.execPath, [cliPath, ...args], { cwd: options.cwd ?? repoRoot, encoding: "utf8", env: { ...process.env, ...options.env }, input: options.input });
  assert.equal(result.status === 0, succeed, `args: ${args.join(" ")}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  if (!succeed) assert.equal(result.stdout, "", "failure output should stay on stderr");
  return result;
}

async function scratch(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-errors-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("CLI root and remote target failures name the actionable flag or fallback", async t => {
  // Outside any project memory, so a developer checkout's own markers cannot select a brain.
  assert.match(runCli(["status"], { cwd: await scratch(t) }).stderr, /--root is required/);
  const remote = runCli(["status", "--target-url", "https://brain.example"], { env: { JUMPYBRAIN_API_KEY: "", JUMPYBRAIN_ENV_FILE: "/nonexistent/jumpybrain-test.env" } });
  assert.match(remote.stderr, /JUMPYBRAIN_API_KEY/);
  assert.doesNotMatch(remote.stderr, /--root is required/);
});

test("CLI validation failures name invalid flag values and allowed values", async t => {
  const root = await scratch(t);
  runCli(["init", "--root", root], {}, true);
  assert.match(runCli(["recall", "--root", root, "--topic", "anything", "--depth", "sideways"]).stderr, /Invalid --depth 'sideways'\. Use one of: shallow, normal, deep/);
  assert.match(runCli(["process", "--root", root, "--mode", "merge", "--apply"]).stderr, /Invalid --mode 'merge'\. Use one of: lint, synthesize, ensure-ids/);
  assert.match(runCli(["remember", "--root", root, "--type", "artifact", "--title", "Bad type"], { input: "Body\n" }).stderr, /Invalid --type 'artifact'\. Use one of:/);
});

test("CLI missing QMD failure explains local runtime fix", async t => {
  const root = await scratch(t);
  runCli(["init", "--root", root], {}, true);
  const result = runCli(["index", "--root", root], { env: { JUMPYBRAIN_QMD_BIN: path.join(root, "missing-qmd") } });
  assert.match(result.stderr, /qmd CLI is required/);
  assert.match(result.stderr, /npm install -g @tobilu\/qmd/);
  assert.match(result.stderr, /JUMPYBRAIN_QMD_BIN/);
});
