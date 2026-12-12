import { stopRootBackend } from "../dist/app/backend-host/index.js";
import assert from 'node:assert/strict';
import test from 'node:test';
import { getEventListeners, setMaxListeners } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withQmdOperation, runQmdChild, qmdExecutionForTests as execution, EXECUTION_LIMITS } from '../dist/adapters/qmd/qmd-execution.js';
import { indexMemory } from '../dist/app/local-memory/index.js';
import { startJumpyBrainHttpServer } from '../dist/server/index.js';
import { installFakeQmd } from './fake-qmd-helper.js';

const fixture = await readFile(fileURLToPath(new URL('./fixtures/qmd-execution-child.cjs.fixture', import.meta.url)), 'utf8');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const code = expected => error => error.code === expected && !/private|credential|server\/root/.test(error.message);
const ownedServers = new Map();
async function waitFor(predicate) {
  const deadline = Date.now() + 10_000;
  while (!await predicate()) { assert.ok(Date.now() < deadline, 'fixture barrier timed out'); await pause(5); }
}
async function temp(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'jb-execution-'));
  t.after(async () => {
    const server = ownedServers.get(root);
    if (server?.server.listening) await server.close();
    ownedServers.delete(root);
    if (existsSync(path.join(root, ".jumpybrain/backend/owner.json"))) await stopRootBackend(root);
    await rm(root, { recursive: true, force: true });
  });
  return root;
}
function child(mode, marker, release, maxBytes = 1024) {
  return runQmdChild(process.execPath, ['-e', fixture, mode, marker ?? '', release ?? ''], { maxBytes });
}

test('finite FIFO admission includes both index/search, root exclusion, overload, queued abort and cleanup', async t => {
  const root = await temp(t);
  const gates = [deferred(), deferred()];
  const starts = [];
  const start = (key, kind, gate, options = {}) => withQmdOperation(path.join(root, key), kind, options, async () => { starts.push(key); await gate.promise; });
  const a = start('a', 'search', gates[0]);
  const b = start('b', 'index', gates[1]);
  await waitFor(() => execution.state().active === 2);
  const controller = new AbortController();
  setMaxListeners(32, controller.signal);
  const queued = Array.from({ length: EXECUTION_LIMITS.queue }, (_, i) => start(i === 0 ? 'a' : `q${i}`, i === 1 ? 'index' : 'search', { promise: Promise.resolve() }, { signal: controller.signal }));
  const rejected = queued.map(p => assert.rejects(p, code('execution_aborted')));
  await waitFor(() => execution.state().queued === EXECUTION_LIMITS.queue);
  await assert.rejects(start('overflow', 'search', gates[0]), code('execution_overloaded'));
  controller.abort();
  await Promise.all(rejected);
  assert.equal(execution.state().queued, 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  gates.forEach(g => g.resolve());
  await Promise.all([a, b]);
  assert.deepEqual(execution.state(), { active: 0, queued: 0 });

  const gate = deferred();
  const first = start('a', 'search', gate);
  await waitFor(() => execution.state().active === 1);
  const second = start('a', 'index', { promise: Promise.resolve() });
  const third = start('a', 'search', { promise: Promise.resolve() });
  await waitFor(() => execution.state().queued === 2);
  gate.resolve();
  await Promise.all([first, second, third]);
  assert.deepEqual(starts.slice(-3), ['a', 'a', 'a']);
});

test('hung/crashing/overproducing/spawn failures are bounded and content-free', async t => {
  const root = await temp(t);
  for (const [mode, expected] of [['hung', 'execution_timeout'], ['overflow', 'execution_output_limit'], ['crash', 'execution_failed']]) {
    await assert.rejects(withQmdOperation(root, 'search', { timeoutMs: mode === 'hung' ? 120 : 2000 }, () => child(mode)), code(expected));
    assert.deepEqual(execution.state(), { active: 0, queued: 0 });
  }
  await assert.rejects(withQmdOperation(root, 'search', {}, () => runQmdChild('/nonexistent-jumpybrain-executable', [], { maxBytes: 64 })), code('execution_failed'));
});

test('one deadline spans multiple calls and admission; abort cleans listeners and owned POSIX tree', async t => {
  const root = await temp(t);
  const controller = new AbortController();
  const marker = path.join(root, 'tree.json');
  const work = withQmdOperation(root, 'search', { signal: controller.signal }, () => child(process.platform === 'win32' ? 'hung' : 'tree', marker));
  const rejected = assert.rejects(work, code('execution_aborted'));
  await waitFor(() => existsSync(marker));
  const pids = JSON.parse(await readFile(marker, 'utf8'));
  controller.abort();
  await rejected;
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assert.throws(() => process.kill(pids.pid, 0), /ESRCH/);
  if (pids.descendant) await waitFor(() => { try { process.kill(pids.descendant, 0); return false; } catch { return true; } });

  const marker2 = path.join(root, 'first.json');
  const release = path.join(root, 'release');
  const sequence = withQmdOperation(root, 'search', { timeoutMs: 500 }, async () => {
    await child('gate', marker2, release);
    return child('hung');
  });
  const timeout = assert.rejects(sequence, code('execution_timeout'));
  await waitFor(() => existsSync(marker2));
  await writeFile(release, 'go');
  await timeout;
  assert.deepEqual(execution.state(), { active: 0, queued: 0 });
});

async function product(t) {
  const root = await temp(t);
  const { bin } = await installFakeQmd(root);
  const previous = process.env.JUMPYBRAIN_QMD_BIN;
  process.env.JUMPYBRAIN_QMD_BIN = bin;
  t.after(() => { if (previous === undefined) delete process.env.JUMPYBRAIN_QMD_BIN; else process.env.JUMPYBRAIN_QMD_BIN = previous; });
  await mkdir(path.join(root, 'notes'));
  await writeFile(path.join(root, 'notes/a.md'), '---\ntitle: Quartz\n---\nQuartz evidence.\n');
  const marker = path.join(root, '.jumpybrain/query-ready');
  const release = path.join(root, '.jumpybrain/query-release');
  await writeFile(bin, `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); const timer = setInterval(() => { if (require('node:fs').existsSync(${JSON.stringify(release)})) { clearInterval(timer); console.log('[]'); } }, 5);`);
  await chmod(bin, 0o755);
  await indexMemory(root, { indexing: { mode: 'lexical' } });
  return { root, marker, release, bin };
}
const auth = { Authorization: 'Bearer fixture-key', 'Content-Type': 'application/json' };

test('HTTP health/lightweight reads remain serviceable during real adapter child wait; client abort releases it', async t => {
  const f = await product(t);
  const started = await startJumpyBrainHttpServer({ root: f.root, apiKeys: ['fixture-key'], port: 0, autoIndex: false });
  ownedServers.set(f.root, started);

  const controller = new AbortController();
  const response = fetch(`${started.url}/memories/all/search`, { method: 'POST', headers: auth, body: JSON.stringify({ query: 'quartz' }), signal: controller.signal });
  const aborted = assert.rejects(response);
  await waitFor(() => existsSync(f.marker));
  assert.equal(execution.state().active, 1);
  assert.equal((await fetch(`${started.url}/health`)).status, 200);
  assert.equal((await fetch(`${started.url}/memories/all/recent`, { headers: auth })).status, 200);
  assert.equal(execution.state().active, 1); // not a timing-only responsiveness assertion
  controller.abort();
  await aborted;
  await waitFor(() => execution.state().active === 0);
  const pid = Number(await readFile(f.marker, 'utf8'));
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
});
