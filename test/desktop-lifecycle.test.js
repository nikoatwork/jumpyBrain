import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createQuitFlow, describeBlockedQuit, writeRecoveredDrafts, takeRecoveredDrafts } from '../integrations/electron/lifecycle.mjs';
import { startDesktopHost } from '../integrations/electron/desktop-host.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'jb-desktop-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const supportDirectory = path.join(root, 'support'); await mkdir(supportDirectory, { mode: 0o700 });
  await writeFile(path.join(supportDirectory, 'api-key'), 'a'.repeat(64), { mode: 0o600 });
  return { root, supportDirectory, executable: '/fixture/host', origin: 'http://127.0.0.1:3787' };
}

test('quit waits for all-tab saves and window close before stopping only the owned host', async () => {
  const events = [];
  const quit = createQuitFlow({ getHost: () => ({ isAlive: () => true, connection: {}, stop: async () => events.push('stop') }),
    control: async (_c, _r, body) => { events.push(body.action); return { id: 'lease' }; },
    closeWindows: async () => { events.push('close'); return true; }, flush: async () => events.push('flush'),
    exit: () => events.push('exit'), cancelClose: () => assert.fail(), showError: () => assert.fail() });
  await Promise.all([quit(), quit()]);
  assert.deepEqual(events, ['prepare', 'close', 'flush', 'commit', 'stop', 'exit']);
});

const refusal = (code, tabs) => Object.assign(new Error('A tab has unsaved or unconfirmed work.'), { code, details: { reason: tabs[0]?.reason, tabs } });
function blockedFlow(choice, error, events) {
  return createQuitFlow({ getHost: () => ({ isAlive: () => true, connection: {}, stop: async () => events.push('stop') }),
    control: async (_c, _r, body) => { events.push(body.action); if (body.action === 'prepare') throw error; return { ok: true }; },
    closeWindows: async () => assert.fail('a blocked quit never asks windows to close normally'),
    resolveBlocked: async (refused) => { events.push('dialog:' + refused.code); return choice; },
    onBlocked: async (_error, picked) => events.push('blocked:' + picked),
    preserveDrafts: async () => events.push('preserve'), forceCloseWindows: async () => events.push('destroy'),
    beforeForcedStop: async () => events.push('cancel-restart'), beforeStop: async () => { events.push('before-stop'); throw new Error('updater refused'); },
    flush: async (forced) => events.push('flush:' + forced), exit: () => events.push('exit'),
    cancelClose: async () => events.push('cancel-close'), showError: () => assert.fail('a choice is not an error') });
}

test('a blocked quit asks the user, and Cancel or Show keeps the app running', async () => {
  for (const choice of ['cancel', 'show']) {
    const events = [];
    await blockedFlow(choice, refusal('save_blocked', [{ reason: 'unsaved', title: 'Writing' }]), events)();
    assert.deepEqual(events, ['prepare', 'dialog:save_blocked', 'cancel-close', 'blocked:' + choice]);
  }
});

test('Quit anyway preserves drafts before closing windows, and an unresponsive tab cannot block it', async () => {
  for (const code of ['save_blocked', 'save_timeout', 'timeout']) {
    const events = [];
    await blockedFlow('quit', refusal(code, code === 'save_timeout' ? [{ reason: 'tab_unresponsive' }] : []), events)();
    assert.deepEqual(events, ['prepare', 'dialog:' + code, 'preserve', 'force', 'destroy', 'cancel-restart', 'flush:true', 'before-stop', 'stop', 'exit']);
  }
  // Other failures (a brain switch in progress) keep the old error path.
  const errors = [];
  const busy = createQuitFlow({ getHost: () => ({ isAlive: () => true, connection: {} }),
    control: async () => { throw Object.assign(new Error('Another switch or shutdown is in progress.'), { code: 'switch_busy' }); },
    resolveBlocked: () => assert.fail(), closeWindows: () => assert.fail(), flush: () => assert.fail(), exit: () => assert.fail(),
    cancelClose: async () => {}, showError: async (error) => errors.push(error.code) });
  await busy();
  assert.deepEqual(errors, ['switch_busy']);
});

test('the quit dialog names each note or window without inventing detail', () => {
  assert.deepEqual(describeBlockedQuit(refusal('save_blocked', [{ reason: 'unsaved', title: 'Writing' }])), ['“Writing” has changes that are not saved yet.']);
  assert.deepEqual(describeBlockedQuit(refusal('save_blocked', [{ reason: 'navigation_busy', title: 'Writing' }])), ['The window showing “Writing” is still finishing an action.']);
  assert.deepEqual(describeBlockedQuit(refusal('save_timeout', [{ reason: 'tab_unresponsive' }, { reason: 'tab_unresponsive' }])), ['An editor window did not respond.']);
  assert.deepEqual(describeBlockedQuit(Object.assign(new Error('x'), { code: 'timeout' })), ['The local service did not respond.']);
});

test('Quit anyway keeps unsaved text as private Markdown copies outside the brain, offered once', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'jb-recovered-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'Recovered drafts');
  assert.deepEqual(await writeRecoveredDrafts(directory, [{ title: 'Writing', savedTitle: 'Writing', body: '   ' }]), [], 'nothing unsaved writes nothing');
  const now = new Date(2026, 11, 18, 8, 55, 1);
  const files = await writeRecoveredDrafts(directory, [
    { title: 'Plan: Q1/Q2', savedTitle: 'Plan', body: 'Read [[Entrepreneur]] later. -->', documentId: 'mem_a0000000-0000-4000-8000-000000000001', brain: 'Local' },
    { title: 'Plan: Q1/Q2', savedTitle: 'Plan: Q1/Q2', body: 'Second window' },
  ], now);
  assert.deepEqual(files, ['2026-12-18 08.55.01 Plan Q1 Q2.md', '2026-12-18 08.55.01 Plan Q1 Q2 2.md']);
  const text = await readFile(path.join(directory, files[0]), 'utf8');
  assert.ok(text.endsWith('\n-->\n\nRead [[Entrepreneur]] later. -->'), 'the draft body is kept verbatim after the header');
  assert.match(text, /Note ID: mem_a0000000-0000-4000-8000-000000000001\./);
  assert.match(text, /Saved page name: “Plan”\./);
  assert.equal((await stat(path.join(directory, files[0]))).mode & 0o777, 0o600);
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  assert.deepEqual(await takeRecoveredDrafts(directory), files);
  assert.deepEqual(await takeRecoveredDrafts(directory), [], 'offered once');
  assert.deepEqual((await readdir(directory)).sort(), files.sort(), 'the copies stay until the user removes them');
});

test('host refuses occupied services and authenticates its specific child before readiness', async (t) => {
  const config = await fixture(t);
  await assert.rejects(startDesktopHost(config, { probe: async () => ({}), spawnHost: () => assert.fail() }), /Another/);
  let calls = 0, instance, killed = 0;
  const child = new EventEmitter(); child.kill = () => { killed++; child.emit('exit', 0); };
  const host = await startDesktopHost(config, {
    spawnHost: (file, args, options) => {
      assert.equal(file, config.executable); assert.deepEqual(args, ['--desktop-host']);
      assert.equal(options.env.JUMPYBRAIN_SERVER_API_KEYS, undefined);
      instance = options.env.JUMPYBRAIN_DESKTOP_INSTANCE; return child;
    },
    probe: async () => { if (!calls++) throw Object.assign(new Error(), { code: 'ECONNREFUSED' }); return { hostInstance: instance }; },
  });
  assert.equal(host.isAlive(), true); await host.stop(); await host.stop();
  assert.equal(killed, 1); assert.equal(host.isAlive(), false);
});

test('bundled runtime moves with the app and needs no separately installed companion', async (t) => {
  const { bundledHost } = await import('../integrations/electron/desktop-host.mjs');
  const { root, supportDirectory } = await fixture(t);
  const resources = path.join(root, 'Moved App.app/Contents/Resources');
  await mkdir(path.join(resources, 'runtime/dist'), { recursive: true });
  await mkdir(path.join(resources, 'native/jumpyBrain Host.app/Contents/MacOS'), { recursive: true });
  await writeFile(path.join(resources, 'runtime/dist/cli.js'), '');
  await writeFile(path.join(resources, 'native/jumpyBrain Host.app/Contents/MacOS/jumpyBrain'), '');
  const config = { schema: 1, supportDirectory, port: 3787, launchAgent: path.join(root, 'login.plist') };
  await writeFile(path.join(resources, 'desktop.json'), JSON.stringify(config));
  const host = await bundledHost(resources);
  assert.equal(host.runtimeRoot, path.join(resources, 'runtime'));
  assert.equal(host.origin, 'http://127.0.0.1:3787');
  await writeFile(path.join(resources, 'desktop.json'), JSON.stringify({ ...config, port: 80 }));
  await assert.rejects(bundledHost(resources), /invalid/);
});


test('desktop installation migration and rollback regressions', { skip: process.platform !== 'darwin' }, async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { stderr } = await promisify(execFile)('python3', ['-B', 'integrations/electron/test_desktop_install.py']);
  assert.match(stderr, /OK/);
});
