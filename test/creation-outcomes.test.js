import { stopRootBackend } from "../dist/app/backend-host/index.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { rememberMemory, writeSessionWrapup } from "../dist/runtime/index.js";
import { writeServerMemoryWithIdempotency } from "../dist/app/server-memory/index.js";
import { installFakeQmd } from "./fake-qmd-helper.js";

const cli = new URL("../dist/cli.js", import.meta.url).pathname;
const wrapup = ["Findings", "Decisions", "Conflicts / Corrections", "Open Questions"].map(section => `## ${section}\n- None captured.`).join("\n\n");
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-creation-"));
  t.after(async () => { if (existsSync(path.join(root, ".jumpybrain/backend/owner.json"))) await stopRootBackend(root); await rm(root, { recursive: true, force: true }); });
  const { bin, model } = await installFakeQmd(root);
  const queryScript = (await readFile(new URL("./fixtures/fake-qmd-lifecycle/bin/qmd", import.meta.url), "utf8"))
    .replace('import { readFileSync } from "node:fs";', 'const { readFileSync } = require("node:fs");')
    .replace('import helpers from "../database.cjs";', 'const helpers = require("../database.cjs");');
  await writeFile(bin, queryScript);
  await chmod(bin, 0o755);
  const control = path.join(root, ".jumpybrain/control.json");
  await writeFile(control, JSON.stringify({ fail: "ingest" }));
  const env = { ...process.env, JUMPYBRAIN_QMD_BIN: bin, FAKE_QMD_CONTROL: control, JUMPYBRAIN_QMD_EMBED: "0", JUMPYBRAIN_INDEX_TIMEOUT_MS: "10000" };
  return { root, control, env, model };
}
function child(args, { env, input = "" } = {}) {
  const processChild = spawn(process.execPath, args, { env, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  processChild.stdout.on("data", data => { stdout += data; });
  processChild.stderr.on("data", data => { stderr += data; });
  processChild.stdin.end(input);
  const result = new Promise((resolve, reject) => {
    processChild.once("error", reject);
    processChild.once("close", (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
  result.process = processChild;
  return result;
}
async function run(args, options) {
  const result = await child([cli, ...args], options);
  assert.equal(result.status, 0, result.stderr);
  return result;
}
function assertSaved(result, status) {
  assert.match(result.id, /^mem_/);
  assert.ok(result.file.endsWith(".md"));
  assert.equal(result.saved, true);
  assert.equal(result.indexed, status === "indexed");
  assert.equal(result.indexing.status, status);
  if (status !== "indexed") assert.match(result.indexing.diagnostic.recovery, /Do not repeat creation/);
}

test("runtime creation publishes identifiable Markdown and reports deferred indexing", async t => {
  const f = await fixture(t);
  for (const result of [
    await rememberMemory(f.root, { type: "note", title: "Pending", body: "Runtime body." }),
    await writeSessionWrapup(f.root, { title: "Pending session", body: wrapup }),
  ]) {
    assertSaved(result, "pending");
    assert.match(await readFile(path.join(f.root, result.file), "utf8"), new RegExp(result.id));
  }
  assert.equal(existsSync(path.join(f.root, ".jumpybrain/index.json")), false);
});

test("CLI indexing failure is exit-zero partial success with safe JSON and human identity", async t => {
  const f = await fixture(t);
  const args = ["remember", "--root", f.root, "--type", "finding", "--title", "Saved despite failure"];
  const json = JSON.parse((await run([...args, "--json"], { env: f.env, input: "Published complete body." })).stdout);
  assertSaved(json, "failed");
  assert.equal(json.indexing.diagnostic.code, "index_failed");
  assert.match(await readFile(path.join(f.root, json.file), "utf8"), /Published complete body/);
  assert.doesNotMatch(JSON.stringify(json), /fixture private diagnostic|qmd-cache|model.gguf/);
  const human = await run(args, { env: f.env, input: "Second intentional creation." });
  assert.match(human.stdout, /Remembered memory: findings\//);
  assert.match(human.stdout, /Saved document ID: mem_/);
  assert.match(human.stdout, /Partial success: Markdown saved; indexing failed/);
  assert.match(human.stdout, /Do not repeat creation/);
  assert.equal(human.stderr, "");
  await writeFile(f.control, "{}");
  const indexed = JSON.parse((await run([...args, "--json"], { env: f.env, input: "Successful synchronous index." })).stdout);
  assertSaved(indexed, "indexed");
});

test("publication and validation errors still fail creation without a partial-success packet", async t => {
  const f = await fixture(t);
  const args = [cli, "remember", "--root", f.root, "--title", "Not saved", "--json"];
  // --json failures are one error object on stdout, never a partial-success packet.
  const failure = result => { assert.equal(result.status, 1); assert.equal(result.stderr, ""); return JSON.parse(result.stdout).error; };
  let result = await child(args, { env: f.env, input: "  " });
  assert.match(failure(result).message, /body is empty/);
  await writeFile(path.join(f.root, "notes"), "not a directory");
  result = await child(args, { env: f.env, input: "Must not publish." });
  const unsafe = failure(result);
  assert.match(unsafe.message, /Unsafe Markdown destination/);
  assert.equal("indexing" in unsafe || "id" in unsafe, false);
  assert.equal(existsSync(path.join(f.root, ".jumpybrain/index.json")), false);
});

test("CLI wrapup keeps body/validation fields and explicitly reports pending indexing", async t => {
  const f = await fixture(t);
  const args = ["wrapup", "--root", f.root, "--title", "Deferred session"];
  const result = JSON.parse((await run([...args, "--json"], { env: f.env, input: wrapup })).stdout);
  assertSaved(result, "pending");
  assert.equal(result.validation.valid, true);
  assert.match(result.body, /## Findings/);
  const human = await run(args, { env: f.env, input: wrapup });
  assert.match(human.stdout, /Index pending: Markdown saved; indexing pending/);
  assert.match(human.stdout, /Saved document ID: mem_/);
  assert.match(human.stdout, /## Open Questions/);
});

test("hosted creation is pending, and failed derived bookkeeping preserves identity and replay", async t => {
  const f = await fixture(t);
  const remote = path.join(f.root, ".jumpybrain/remote");
  await mkdir(remote, { recursive: true });
  for (const kind of ["note", "wrapup"]) {
    const options = { root: f.root, key: kind, method: "POST", path: `/v1/memory/all/${kind}`, body: { kind },
      write: kind === "note" ? { kind, draft: { type: "note", title: "Hosted deferred", body: "Remote body." } }
        : { kind, draft: { title: "Hosted session", body: wrapup } } };
    if (kind === "wrapup") await writeFile(path.join(remote, "index-state.json"), "private corrupted derived state");
    const created = await writeServerMemoryWithIdempotency(options);
    assert.equal(created.kind, "created");
    assertSaved(created.result, kind === "note" ? "pending" : "failed");
    assert.equal(created.result.index.stale, true);
    assert.equal(created.result.target, "remote");
    assert.doesNotMatch(JSON.stringify(created.result), /private corrupted|jb-creation-/);
    if (kind === "wrapup") assert.equal(created.result.indexing.diagnostic.code, "index_state_failed");
    const replay = await writeServerMemoryWithIdempotency(options);
    assert.equal(replay.kind, "replayed");
    assert.deepEqual(replay.result, JSON.parse(JSON.stringify(created.result)));
    assert.equal((await readdir(path.join(f.root, kind === "note" ? "notes" : "sessions"))).length, 1);
  }
});

test("hosted CLI exposes deferred and failed post-save outcomes without hidden indexing or root leakage", async t => {
  const f = await fixture(t);
  const { startJumpyBrainHttpServer } = await import("../dist/server/index.js");
  const server = await startJumpyBrainHttpServer({ root: f.root, apiKeys: ["creation-test-secret"], port: 0, autoIndex: false,
    logger: { log() {}, info() {}, warn() {}, error() {} } });
  t.after(() => server.close());
  const env = { ...f.env, JUMPYBRAIN_API_KEY: "creation-test-secret", JUMPYBRAIN_CLI_CONFIG: path.join(f.root, "no-device-policy.json") };
  const target = ["--target-url", server.url];
  const note = JSON.parse((await run(["remember", ...target, "--title", "Hosted CLI deferred", "--json"], { env, input: "Remote CLI body." })).stdout);
  assertSaved(note, "pending");
  const state = path.join(f.root, ".jumpybrain/remote/index-state.json");
  await writeFile(state, "private broken bookkeeping");
  const session = JSON.parse((await run(["wrapup", ...target, "--title", "Hosted CLI partial", "--json"], { env, input: wrapup })).stdout);
  assertSaved(session, "failed");
  assert.equal(session.indexing.diagnostic.code, "index_state_failed");
  assert.equal(session.validation.valid, true);
  const diagnostics = await server.diagnostics.snapshot();
  assert.ok(diagnostics.events.some(event => event.code === "saved" && event.outcome === "ok"));
  assert.ok(diagnostics.events.some(event => event.code === "index_state_failed" && event.outcome === "pending"));
  assert.doesNotMatch(JSON.stringify(diagnostics), /private broken|creation-test-secret|Remote CLI body/);
  assert.equal(session.target, "remote");
  assert.doesNotMatch(JSON.stringify(session), /jb-creation-|private broken|creation-test-secret/);
  const human = await run(["remember", ...target, "--title", "Hosted CLI partial text"], { env, input: "Another intentional remote note." });
  assert.match(human.stdout, /Partial success: Markdown saved; indexing failed/);
  assert.match(human.stdout, /Saved document ID: mem_/);
  assert.match(human.stdout, /Do not repeat creation/);
  assert.equal(existsSync(path.join(f.root, ".jumpybrain/index.json")), false, "hosted creation must not start an index job");
});
