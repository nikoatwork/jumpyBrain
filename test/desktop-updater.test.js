import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { selectRelease, discoverRelease, compareVersions, SOURCE } from '../integrations/electron/update-release.mjs';
import { cliPolicy } from '../integrations/electron/update-policy.mjs';
import { createDesktopUpdater, needsUpdate } from '../integrations/electron/updater.mjs';
import { createQuitFlow } from '../integrations/electron/lifecycle.mjs';
import { runWorker } from '../integrations/electron/update-worker.mjs';

function release(version, extra = {}) {
  return { tag_name: 'v' + version, id: 1, published_at: '2026-10-22', prerelease: version.startsWith('0.'),
    body: '<script>untrusted release notes</script>', assets: [{ id: 2, name: `jumpybrain-${version}.tgz`, state: 'uploaded', size: 4,
      digest: 'sha256:' + 'a'.repeat(64), browser_download_url: `https://github.com/nikoatwork/jumpyBrain/releases/download/v${version}/jumpybrain-${version}.tgz` }], ...extra };
}
test('release selection includes numeric beta releases and excludes drafts and arbitrary branches', () => {
  assert.equal(selectRelease([release('0.3.9'), release('0.3.10'), release('9.0.0', { draft: true }), release('1.0.0', { tag_name: 'master' })]).version, '0.3.10');
  assert.equal(compareVersions('0.3.10', '0.3.9'), 1);
  assert.throws(() => selectRelease([release('0.3.9'), release('0.3.10', { assets: [] })]), /newest release/);
  for (const change of [{ digest: null }, { size: 1024 ** 3 }, { browser_download_url: 'https://evil.invalid/file' }]) {
    const r = release('0.4.0'); Object.assign(r.assets[0], change); assert.throws(() => selectRelease([r]), /verifiable/);
  }
});
test('current app can align an older managed CLI without downgrading an ahead-of-release app', () => {
  const installed = { app: '0.3.4', runtime: '0.3.4', cli: '0.3.3', cliPolicy: { kind: 'managed' } };
  assert.equal(needsUpdate('0.3.4', installed), true);
  assert.equal(needsUpdate('0.3.4', { ...installed, cli: '0.3.4' }), false);
  assert.equal(needsUpdate('0.3.3', installed), false);
  assert.equal(needsUpdate('0.3.4', { ...installed, cliPolicy: { kind: 'pinned' } }), false);
});

async function fixture(t) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'jb-updater-test-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = path.join(home, '.jumpybrain'), app = path.join(root, 'app'), bin = path.join(root, 'bin');
  await mkdir(app, { recursive: true }); await mkdir(bin);
  await writeFile(path.join(app, 'package.json'), '{"version":"0.3.3"}');
  const manifest = { installer: 'jumpybrain-installer', version: 1, source: SOURCE, ref: 'master', scope: 'global', integrationMode: 'none',
    installRoot: root, appDir: app, binDir: bin, cliPath: path.join(bin, 'jumpybrain'), memoryRoot: path.join(root, 'memory') };
  const config = `'${path.join(root, 'cli-config.json')}'`;
  await writeFile(manifest.cliPath, `#!/usr/bin/env sh\nif [ -z "\${JUMPYBRAIN_CLI_CONFIG+x}" ]; then\n  export JUMPYBRAIN_CLI_CONFIG=${config}\nfi\nexec node ${JSON.stringify(path.join(app, 'dist/cli.js'))} "$@"\n`);
  const save = () => writeFile(path.join(root, 'install-manifest.json'), JSON.stringify(manifest)); await save();
  return { home, root, app, manifest, save };
}

test('checking is observational and duplicate clicks share one operation', async t => {
  const f = await fixture(t), resources = path.join(f.home, 'Applications/jumpyBrain.app/Contents/Resources');
  await mkdir(path.join(resources, 'runtime'), { recursive: true });
  await writeFile(path.join(resources, 'runtime/package.json'), '{"version":"0.3.3"}');
  const native = path.join(resources, 'native/jumpyBrain Host.app/Contents/Resources');
  await mkdir(native, { recursive: true });
  await writeFile(path.join(native, 'Configuration.json'), JSON.stringify({ node: process.execPath, qmd: '/external/qmd' }));
  const before = await readFile(path.join(f.root, 'install-manifest.json'));
  let checks = 0;
  const updater = createDesktopUpdater({ home: f.home, resources, discover: async () => { checks++; return selectRelease([release('0.3.4')]); } });
  await Promise.all([updater.checkOnStartup(), updater.action('check')]);
  const state = await updater.snapshot(); assert.equal(checks, 1); assert.equal(state.phase, 'available'); assert.equal(state.canPrepare, true);
  assert.deepEqual(state.actions, ['check', 'update']);
  assert.deepEqual(await readFile(path.join(f.root, 'install-manifest.json')), before);
  await mkdir(path.join(f.root, '.installer-lock'));
  const locked = await updater.action('prepare');
  assert.match(locked.detail, process.platform === 'darwin' ? /lock/ : /GUI updates require macOS/, 'non-Mac validation must not claim to exercise the native lock path');
});

test('background checks discover later releases while running and quietly retry network failures', async t => {
  const f = await fixture(t), resources = path.join(f.home, 'Applications/jumpyBrain.app/Contents/Resources');
  await mkdir(path.join(resources, 'runtime'), { recursive: true });
  await writeFile(path.join(resources, 'runtime/package.json'), '{"version":"0.3.3"}');
  let version = null, checks = 0;
  const updater = createDesktopUpdater({ home: f.home, resources,
    discover: async () => { checks++; if (!version) throw new Error('offline'); return selectRelease([release(version)]); },
    spawnWorker: () => assert.fail('background checks must not prepare software') });
  assert.equal((await updater.checkOnStartup()).phase, 'failed');
  version = '0.3.3';
  assert.equal((await updater.checkInBackground()).phase, 'current', 'retry an offline startup without reopening the app');
  version = '0.3.10';
  const available = await updater.checkInBackground();
  assert.equal(available.phase, 'available'); assert.equal(available.available, version);
  version = null;
  assert.deepEqual(await updater.checkInBackground(), available, 'offline polling preserves the offered release');
  version = '0.3.11';
  const latest = await updater.checkInBackground();
  assert.equal(latest.available, version); assert.equal(latest.phase, 'available'); assert.equal(checks, 5);
});

test('startup discovers newer releases after persisted success or recovery without preparing software', async t => {
  for (const phase of ['success', 'recovered']) await t.test(phase, async t => {
    const f = await fixture(t), resources = path.join(f.home, 'Applications/jumpyBrain.app/Contents/Resources');
    await mkdir(path.join(resources, 'runtime'), { recursive: true });
    await writeFile(path.join(resources, 'runtime/package.json'), '{"version":"0.3.3"}');
    const directory = path.join(f.home, 'Library/Application Support/jumpyBrain Updates/update-completed');
    await mkdir(directory, { recursive: true });
    const state = JSON.stringify({ phase, pid: 2147483647, updatedAt: Date.now(), detail: 'Previous update completed.' });
    const request = JSON.stringify({ release: selectRelease([release('0.3.3')]) });
    await writeFile(path.join(directory, 'state.json'), state);
    await writeFile(path.join(directory, 'request.json'), request);
    await writeFile(path.join(directory, 'transaction.json'), JSON.stringify({ phase: phase === 'success' ? 'success' : 'rolled-back' }));
    let checks = 0;
    const updater = createDesktopUpdater({ home: f.home, resources,
      discover: async () => { checks++; return selectRelease([release('0.3.4')]); },
      spawnWorker: () => assert.fail('discovery must not download or prepare software') });
    assert.equal((await updater.snapshot()).phase, phase, 'reproduce the restored terminal state');
    const offered = await updater.checkOnStartup();
    assert.equal(checks, 1); assert.equal(offered.phase, 'available'); assert.equal(offered.available, '0.3.4');
    assert.ok(offered.actions.includes('update'));
    assert.equal((await updater.snapshot()).available, '0.3.4', 'old transaction must not overwrite the new offer');
    assert.equal(await readFile(path.join(directory, 'state.json'), 'utf8'), state);
    assert.equal(await readFile(path.join(directory, 'request.json'), 'utf8'), request);
  });
});

test('updater handoff occurs only after all-tab save and lease commit; errors retain host', async () => {
  for (const failure of ['save', 'close', 'handoff', 'cancel-io', null]) {
    const events = [];
    const quit = createQuitFlow({ getHost: () => ({ isAlive: () => true, stop: async () => events.push('stop') }),
      control: async (_c, _r, body) => { events.push(body.action); if (failure === 'save' && body.action === 'prepare') throw new Error('failed draft'); return { id: 'lease' }; },
      closeWindows: async () => { events.push('close'); return failure !== 'close'; }, flush: async () => {},
      beforeStop: async () => { events.push('handoff'); if (failure === 'handoff' || failure === 'cancel-io') throw new Error('worker died'); },
      cancelClose: () => { events.push('resume'); if (failure === 'cancel-io') throw new Error('disk full while canceling'); }, showError: async () => {}, exit: () => events.push('exit') });
    await quit();
    assert.equal(events.includes('stop'), failure === null);
    assert.equal(events.includes('handoff'), failure === null || failure === 'handoff' || failure === 'cancel-io');
    if (!failure) assert.deepEqual(events, ['prepare','close','commit','handoff','stop','exit']);
  }
});
test('Python archive and interrupted exchange recovery tests', { skip: process.platform !== 'darwin' }, async () => {
  const { execFile } = await import('node:child_process'); const { promisify } = await import('node:util');
  const { stderr } = await promisify(execFile)('python3', ['-B', 'integrations/electron/test_update_transaction.py']);
  assert.match(stderr, /OK/);
});

test('background worker failures retain installation and release only their own locks', { skip: process.platform !== 'darwin' }, async t => {
  for (const failure of ['disk', 'prerequisite', 'artifact', 'offline']) {
    const f = await fixture(t), directory = path.join(f.home, 'update'); await mkdir(directory);
    const lock = path.join(f.root, '.installer-lock'); await mkdir(lock);
    await writeFile(path.join(lock, 'desktop.json'), JSON.stringify({ directory, pid: process.pid }));
    await writeFile(path.join(directory, 'request.json'), JSON.stringify({ home: f.home, parentPid: process.pid, node: failure === 'prerequisite' ? '/missing-jumpybrain-node' : process.execPath,
      configuration: { qmd: '/unused/qmd' }, release: selectRelease([release('0.3.4')]) }));
    const before = await readFile(path.join(f.app, 'package.json'));
    await runWorker(directory, { diskSpace: async () => ({ bavail: failure === 'disk' ? 0 : 10 ** 8, bsize: 4096 }),
      download: async () => { if (failure === 'offline') throw new Error('Network unavailable. Retry.'); return Buffer.from('evil'); }, notifyFailure: async () => assert.fail('preparation must not notify/relaunch') });
    const state = JSON.parse(await readFile(path.join(directory, 'state.json')));
    assert.equal(state.phase, 'failed');
    assert.match(state.detail, { disk: /3 GB/, prerequisite: /ENOENT|did not complete/, artifact: /verification failed/, offline: /Network unavailable/ }[failure]);
    assert.deepEqual(await readFile(path.join(f.app, 'package.json')), before);
    await assert.rejects(readFile(path.join(lock, 'desktop.json')), { code: 'ENOENT' });
  }
});

test('one-click update skips intermediate versions, pins the latest release and prepares once', { skip: process.platform !== 'darwin' }, async t => {
  for (const pinned of [false, true]) {
    const f = await fixture(t), resources = path.join(f.home, 'Applications/jumpyBrain.app/Contents/Resources');
    await mkdir(path.join(resources, 'runtime'), { recursive: true });
    await writeFile(path.join(resources, 'runtime/package.json'), '{"version":"0.3.3"}');
    await mkdir(path.join(resources, 'native/jumpyBrain Host.app/Contents/Resources'), { recursive: true });
    await writeFile(path.join(resources, 'native/jumpyBrain Host.app/Contents/Resources/Configuration.json'), JSON.stringify({ node: process.execPath, qmd: '/external/qmd', memoryRoot: path.join(f.home, 'memory'), supportDirectory: path.join(f.home, 'support') }));
    if (pinned) { f.manifest.ref = 'v0.3.3'; await f.save(); }
    let checks = 0, launches = 0;
    const { EventEmitter } = await import('node:events');
    const updater = createDesktopUpdater({ home: f.home, resources, discover: () => discoverRelease({ fetcher: async () => {
      checks++;
      return new Response(JSON.stringify([release('0.3.4'), release('0.3.11'), release('0.3.9'), release('0.3.10')]));
    } }),
      spawnWorker: () => { launches++; const child = new EventEmitter(); child.pid = process.pid; child.unref = () => {}; process.nextTick(() => child.emit('spawn')); return child; } });
    const offered = await updater.action('check');
    assert.equal(offered.available, '0.3.11');
    assert.equal(offered.installed.app, '0.3.3');
    assert.deepEqual(offered.actions, ['check', pinned ? 'app-only' : 'update']);
    const [a, b] = await Promise.all([updater.action('update'), updater.action('update')]);
    assert.equal(checks, 1); assert.equal(launches, pinned ? 0 : 1); assert.equal(a.phase, b.phase);
    assert.equal(a.phase, pinned ? 'available' : 'preparing');
    if (!pinned) {
      const owner = JSON.parse(await readFile(path.join(f.root, '.installer-lock/desktop.json')));
      const request = JSON.parse(await readFile(path.join(owner.directory, 'request.json')));
      assert.equal(request.release.version, '0.3.11'); assert.equal(request.updateCLI, true);
      await updater.action('update'); assert.equal(launches, 1); assert.equal(checks, 1);
      await writeFile(path.join(owner.directory, 'request.json'), JSON.stringify({ ...request, entrypoint: 'cli' }));
      await writeFile(path.join(owner.directory, 'transaction.json'), '{"phase":"published","exchanges":[]}');
      await writeFile(path.join(owner.directory, 'state.json'), JSON.stringify({ phase: 'updating', pid: 2147483647, updatedAt: Date.now() }));
      await writeFile(path.join(f.root, '.installer-lock/desktop.json'), JSON.stringify({ directory: owner.directory, pid: 2147483647 }));
      assert.equal((await updater.action('recover')).phase, 'preparing');
      assert.equal(JSON.parse(await readFile(path.join(owner.directory, 'request.json'))).entrypoint, 'app', 'GUI recovery of a CLI job must wait for app exit');
    } else {
      assert.equal(a.installed.cliPolicy.kind, 'pinned');
      assert.equal((await updater.action('app-only')).phase, 'preparing');
      const owner = JSON.parse(await readFile(path.join(f.root, '.installer-lock/desktop.json')));
      const request = JSON.parse(await readFile(path.join(owner.directory, 'request.json')));
      assert.equal(request.release.version, '0.3.11'); assert.equal(request.updateCLI, false);
      assert.equal(checks, 1); assert.equal(launches, 1);
    }
  }
});

test('private desktop channel accepts only fixed actions and shares the app operation', async t => {
  const { serveDesktopUpdates, requestDesktopUpdate } = await import('../integrations/electron/update-control.mjs');
  const f = await fixture(t), calls = [];
  assert.equal(await requestDesktopUpdate(f.home, 'status'), null);
  const previousMask = process.umask();
  const close = await serveDesktopUpdates(f.home, { action: async name => { calls.push(name); return { phase: name === 'update' ? 'ready' : 'idle' }; } });
  try {
    assert.equal(process.umask(), previousMask, 'binding restores the caller umask');
    const { lstat } = await import('node:fs/promises');
    assert.equal((await lstat(path.join(f.root, 'u.sock'))).mode & 0o777, 0o600);
    assert.equal((await requestDesktopUpdate(f.home, 'update')).phase, 'ready');
    assert.equal((await requestDesktopUpdate(f.home, 'status')).phase, 'idle');
    assert.deepEqual(calls, ['update', 'status']);
    await assert.rejects(requestDesktopUpdate(f.home, 'shell'), /Unsupported/);
    await assert.rejects(serveDesktopUpdates(f.home, { action() {} }), /Another app/);
  } finally { await close(); }
  await symlink('/dev/null', path.join(f.root, 'u.sock'));
  await assert.rejects(requestDesktopUpdate(f.home, 'status'), /Unsafe/);
});

test('CLI reports prepared rather than installed while app runs; dry-run has no operation', async () => {
  const { runPairedUpdate } = await import('../integrations/electron/update-cli.mjs');
  const lines = [], calls = [];
  const options = { home: '/unused', report: line => lines.push(line), createUpdater: () => assert.fail('open app owns the updater'),
    request: async (_home, action) => { calls.push(action); return { phase: 'ready', detail: 'Ready' }; } };
  await runPairedUpdate(options);
  assert.match(lines.at(-1), /not installed yet/); assert.deepEqual(calls, ['update']);
  calls.length = 0; await runPairedUpdate({ ...options, dryRun: true }); assert.equal(calls.length, 0);
  await assert.rejects(runPairedUpdate({ ...options, request: async () => ({ phase: 'failed', detail: 'Do not downgrade' }) }), /Do not downgrade/);
  await assert.rejects(runPairedUpdate({ ...options, request: async () => ({ phase: 'success', available: '0.3.4', installed: { app: '0.3.3', runtime: '0.3.4', cli: '0.3.4' } }) }), /versions do not agree/);
  await runPairedUpdate({ ...options, request: async () => ({ phase: 'success', available: '0.3.4', installed: { app: '0.3.4', runtime: '0.3.4', cli: '0.3.4' } }) });
  assert.match(lines.at(-1), /installed and startup verified/);
});
