import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, realpath, mkdir, readFile, writeFile, readdir, stat, symlink, link, chmod, rm, utimes } from 'node:fs/promises';
import { sanitizeDiagnosticEvent, createDiagnosticBuffer, groupDiagnosticEvents, supportReport, diagnosticCode, diagnosticOperation, liveDiagnosticOperation, responseDiagnosticCode } from '../dist/adapters/diagnostics/events.js';
import { createDiagnosticStore, readNativeDiagnosticSnapshot, newDiagnosticId } from '../dist/adapters/diagnostics/store.js';
import { collectSupportDiagnostics } from '../dist/app/diagnostics/index.js';
import { createFeedbackDiagnostics, feedbackEmailDraft, MAX_FEEDBACK_BYTES } from '../dist/adapters/http-server/feedback.js';
import { createFileLogger, formatLogLine } from '../dist/adapters/logging/index.js';
import { expireAppLogs, expireMemoryLogs, startLogRetention } from '../dist/adapters/logging/retention.js';
import { diagnosticServerLogger, diagnosticRequestContext, logLiveFailure } from '../dist/adapters/diagnostics/server-logging.js';

const at = '2026-10-16T12:00:00.000Z';
const event = (fields = {}) => ({ schema: 1, at, component: 'browser', operation: 'document_write', severity: 'warn', outcome: 'failed', code: 'conflict', ...fields });
async function fixture(t) { const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'jb-diagnostics-'))); t.after(() => rm(dir, { recursive: true, force: true })); return dir; }

test('schema discards hostile/nested data, code text, messages/stacks and invalid correlation', () => {
  const input = event({ code: 'private-secret', operation: '/private/note', session: 'Bearer private', request: 'cookie=private', url: 'private',
    error: { message: 'private', stack: 'private' }, details: { authorization: 'private' }, line: Infinity, durationMs: -100, build: 'private', version: 'private' });
  input.circular = input;
  const safe = sanitizeDiagnosticEvent(input);
  assert.doesNotMatch(JSON.stringify(safe), /private|Bearer|cookie/);
  assert.equal(safe.operation, 'request'); assert.equal(safe.code, 'unknown'); assert.equal(safe.durationMs, 0);
  assert.equal(sanitizeDiagnosticEvent({ get component() { throw new Error('private'); } }), null);
  assert.equal(sanitizeDiagnosticEvent(event({ at: 'invalid private' })), null);
  assert.equal(diagnosticCode('precondition_failed'), 'conflict');
  assert.equal(diagnosticCode('save_blocked'), 'switch_rejected');
});

test('support exports distinguish backend connection failures without exporting their error details', () => {
  const codes = ['backend_already_running', 'backend_version_mismatch', 'backend_start_aborted', 'backend_not_ready',
    'backend_identity_mismatch', 'backend_stop_failed', 'backend_stop_pending', 'backend_state_unsafe', 'backend_state_invalid',
    'backend_runtime_missing', 'backend_runtime_changed', 'backend_recovery_busy', 'backend_owner_changed', 'backend_replaced'];
  const buffer = createDiagnosticBuffer('gateway');
  for (const code of codes) buffer.record(event({ component: 'gateway', operation: 'connection', code,
    message: 'private-path-and-token', descriptor: { token: 'private-token', root: '/private/brain' },
    cause: new Error('private exception details') }));
  buffer.record(event({ component: 'gateway', operation: 'connection', code: 'backend_private-path-and-token' }));
  const report = supportReport([buffer.snapshot()]);
  assert.deepEqual(report.events.slice(0, codes.length).map(e => e.code), codes);
  assert.equal(report.events.at(-1).code, 'unknown');
  assert.doesNotMatch(JSON.stringify(report), /private|descriptor|message|cause|token/);
});

test('failure evidence survives successful polling storms and report references remain correlated and bounded', () => {
  const buffer = createDiagnosticBuffer('browser', 10), request = newDiagnosticId();
  buffer.record(event({ request }));
  for (let i = 0; i < 100; i++) buffer.record(event({ operation: 'poll', severity: 'info', outcome: 'ok', code: 'none' }));
  for (let i = 0; i < 20; i++) buffer.record(event({ operation: 'search', severity: 'info', outcome: 'ok', code: 'none' }));
  const snapshot = buffer.snapshot();
  assert.equal(snapshot.events.length, 10); assert.ok(snapshot.dropped > 0);
  assert.ok(snapshot.events.some((e) => e.code === 'conflict'));
  const server = { ...snapshot, component: 'server', events: [event({ component: 'server', request })], availability: 'degraded', failures: 3 };
  const report = supportReport([snapshot, server], 1000);
  assert.ok(Buffer.byteLength(JSON.stringify(report)) <= 1000);
  assert.ok(report.omitted > 0); assert.equal(report.sources[1].failures, 3);
  const correlated = report.events.filter((e) => e.code === 'conflict');
  assert.equal(correlated.length, 2); assert.equal(correlated[0].request, correlated[1].request);
  assert.doesNotMatch(JSON.stringify(report), /d_[a-f0-9]{32}/);
});

test('private diagnostic storage rotates continuously, survives restart, expires only owned segments and stays bounded', async (t) => {
  const root = await fixture(t), directory = path.join(root, 'store');
  let time = Date.parse(at);
  const options = { directory, component: 'server', segmentBytes: 2048, maxSegments: 2, now: () => time };
  const store = createDiagnosticStore(options);
  for (let i = 0; i < 35; i++) { time++; store.record(event({ code: 'conflict', body: 'private', component: 'server' })); }
  assert.equal(await store.flush(2000), true);
  const names = await readdir(directory);
  assert.ok(names.length <= 2); let bytes = 0;
  for (const name of names) { const info = await stat(path.join(directory, name)); bytes += info.size; assert.equal(info.mode & 0o777, 0o600); assert.doesNotMatch(await readFile(path.join(directory, name), 'utf8'), /private/); }
  assert.ok(bytes <= 4096); assert.equal((await stat(directory)).mode & 0o777, 0o700);
  const restarted = createDiagnosticStore(options);
  const previous = await restarted.snapshot(); assert.ok(previous.events.length > 0); assert.equal(previous.events[0].session, store.session);
  await writeFile(path.join(directory, 'manual-admin.log'), 'leave alone');
  time += 8 * 86400000;
  restarted.record({ operation: 'startup', severity: 'info', outcome: 'ok', code: 'none' });
  await restarted.flush(2000);
  const fresh = await restarted.snapshot(); assert.equal(fresh.events.length, 1); assert.equal(fresh.events[0].session, restarted.session);
  assert.equal(await readFile(path.join(directory, 'manual-admin.log'), 'utf8'), 'leave alone');
});

test('denied storage, full disk, hanging writes and queue overflow report degradation without throwing', async (t) => {
  const root = await fixture(t);
  const denied = path.join(root, 'denied'); await mkdir(denied, { mode: 0o500 });
  const store = createDiagnosticStore({ directory: denied, component: 'server' });
  assert.doesNotThrow(() => store.record(event())); await store.flush();
  const unavailable = await store.snapshot(); assert.equal(unavailable.availability, 'degraded'); assert.ok(unavailable.failures > 0); assert.equal((await stat(denied)).mode & 0o777, 0o500);
  await chmod(denied, 0o700);
  const full = createDiagnosticStore({ directory: path.join(root, 'full'), component: 'server', append: async () => { throw Object.assign(new Error('disk full private'), { code: 'ENOSPC' }); } });
  full.record(event()); await full.flush(); assert.ok((await full.snapshot()).failures > 0);
  const hung = createDiagnosticStore({ directory: path.join(root, 'hung'), component: 'server', append: () => new Promise(() => {}) });
  for (let i = 0; i < 200; i++) hung.record(event());
  const start = Date.now(); assert.equal(await hung.flush(10), false); assert.ok(Date.now() - start < 300);
  const snapshot = await hung.snapshot(); assert.ok(snapshot.dropped > 0); assert.equal(snapshot.availability, 'degraded'); assert.ok(snapshot.events.length <= 120);
  assert.doesNotMatch(JSON.stringify(await full.snapshot()), /private|disk full/);
});

test('export during rotation and excessive directory input stays bounded and preserves safe in-memory evidence', async (t) => {
  const root = await fixture(t), directory = path.join(root, 'rotating');
  let time = Date.now();
  const store = createDiagnosticStore({ directory, component: 'gateway', segmentBytes: 2048, maxSegments: 2, now: () => ++time });
  for (let i = 0; i < 20; i++) store.record({ operation: 'switch', code: 'switch_rejected', severity: 'warn', outcome: 'failed' });
  const reading = store.snapshot();
  for (let i = 0; i < 100; i++) store.record({ operation: 'poll', code: 'none', severity: 'info', outcome: 'ok', body: 'private' });
  const exported = await reading; await store.flush(2000);
  assert.ok(exported.events.length <= 120); assert.doesNotMatch(JSON.stringify(exported), /private/);
  const files = await readdir(directory); assert.ok(files.length <= 2);
  for (let i = 0; i < 65; i++) await writeFile(path.join(directory, 'unrelated-' + i), 'private', { mode: 0o600 });
  const blocked = await store.snapshot(); assert.equal(blocked.availability, 'degraded');
  assert.doesNotMatch(JSON.stringify(blocked), /private|unrelated/);
});

test('healthy background reads coalesce for thirty seconds without suppressing errors or writes', async (t) => {
  const root = await fixture(t); let time = Date.now();
  const store = createDiagnosticStore({ directory: path.join(root, 'sampled'), component: 'server', now: () => time });
  const healthy = { operation: 'document_read', code: 'none', status: 200, severity: 'info', outcome: 'ok' };
  for (let i = 0; i < 100; i++) store.record(healthy);
  for (let i = 0; i < 5; i++) store.record({ ...healthy, code: 'conflict', severity: 'warn', outcome: 'failed', status: 412 });
  for (let i = 0; i < 5; i++) store.record({ ...healthy, operation: 'document_write' });
  time += 30000; store.record(healthy); await store.flush(2000);
  const result = await store.snapshot(); assert.equal(result.coalesced, 99); assert.equal(result.events.length, 12);
  assert.equal(result.events.filter((e) => e.code === 'conflict').length, 5);
});

test('managed directory/segment links, hardlinks, corruption and oversized source files fail safely', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse(at));
  const root = await fixture(t), outside = path.join(root, 'outside'); await mkdir(outside, { mode: 0o700 });
  await symlink(outside, path.join(root, 'linked'));
  const linked = createDiagnosticStore({ directory: path.join(root, 'linked'), component: 'server' }); linked.record(event()); await linked.flush();
  assert.equal((await linked.snapshot()).availability, 'degraded'); assert.deepEqual(await readdir(outside), []);
  const directory = path.join(root, 'store'); await mkdir(directory, { mode: 0o700 });
  const file = path.join(directory, 'events-1792152000000-aaaaaaaa.jsonl');
  await writeFile(path.join(outside, 'secret'), 'private-secret', { mode: 0o600 }); await symlink(path.join(outside, 'secret'), file);
  const store = createDiagnosticStore({ directory, component: 'server' }); assert.equal((await store.snapshot()).availability, 'degraded');
  await rm(file); await link(path.join(outside, 'secret'), file); assert.equal((await store.snapshot()).availability, 'degraded');
  await rm(file); await writeFile(file, 'broken private\n' + JSON.stringify(event({ component: 'server', body: 'private' })) + '\n', { mode: 0o600 });
  const corrupt = await store.snapshot(); assert.equal(corrupt.availability, 'degraded'); assert.doesNotMatch(JSON.stringify(corrupt), /private/);
  const nativeFile = path.join(root, 'native-diagnostics.json');
  await symlink(path.join(outside, 'secret'), nativeFile); assert.equal((await readNativeDiagnosticSnapshot(nativeFile)).availability, 'unavailable');
  await rm(nativeFile); await writeFile(nativeFile, 'x'.repeat(65537), { mode: 0o600 }); assert.equal((await readNativeDiagnosticSnapshot(nativeFile)).availability, 'unavailable');
  await writeFile(nativeFile, JSON.stringify({ events: [event({ component: 'native', operation: 'bridge', code: 'bridge_lost', body: 'private' })] }), { mode: 0o600 });
  const native = await readNativeDiagnosticSnapshot(nativeFile); assert.equal(native.availability, 'available'); assert.equal(native.events[0].code, 'bridge_lost'); assert.doesNotMatch(JSON.stringify(native), /private/);
});

test('support collection has a deadline and does not expose provider errors or malformed sources', async () => {
  const result = await collectSupportDiagnostics([
    { component: 'gateway', snapshot: () => new Promise(() => {}) },
    { component: 'server', snapshot: async () => { throw new Error('private root and provider output'); } },
    { component: 'native', snapshot: async () => ({ component: 'native', events: [event({ component: 'native', details: 'private' })], failures: Infinity, availability: 'available' }) },
  ], 10);
  assert.deepEqual(result.slice(0, 2).map((s) => s.availability), ['unavailable', 'unavailable']);
  assert.doesNotMatch(JSON.stringify(result), /private|provider/); assert.equal(result[2].failures, 0);
});

test('browser distinguishes network loss, auth, conflict, backend build mismatch, unconfirmed save and saved-but-index-failed', () => {
  const log = createFeedbackDiagnostics(() => new Date(at));
  for (const [status, code] of [[401, 'unauthorized'], [412, 'precondition_failed'], [503, 'backend_version_mismatch'], [504, 'backend_timeout']]) {
    const payload = { error: { code, message: 'private' } };
    const response = new Response(JSON.stringify(payload), { status });
    log.finish('/memories/all/documents/private?key=private', 'PUT', log.begin(), response);
    log.result('/memories/all/documents/private', 'PUT', response, payload);
  }
  log.finish('/memories/all/documents/private', 'PUT', log.begin());
  log.event('save', { outcome: 'unconfirmed', code: 'unconfirmed', severity: 'warn', body: 'private' });
  const saved = new Response('{}', { status: 200 }); log.finish('/memories/all/notes', 'POST', log.begin(), saved);
  log.result('/memories/all/notes', 'POST', saved, { saved: true, indexing: { status: 'failed' }, title: 'private', file: '/private/path' });
  const report = log.snapshot({ view: 'note', connection: 'connected', companion: false }, 'Chrome/150.0 private-user');
  const codes = JSON.parse(report).events.map((e) => e.code);
  for (const code of ['unauthorized', 'conflict', 'backend_version_mismatch', 'backend_timeout', 'network', 'unconfirmed', 'index_failed']) assert.ok(codes.includes(code), code);
  assert.doesNotMatch(report, /private/);
  assert.ok(Buffer.byteLength(feedbackEmailDraft('\ud800'.repeat(4000), report)) <= MAX_FEEDBACK_BYTES);
  assert.throws(() => feedbackEmailDraft('message', 'x'.repeat(65536)), /limit/);
});

test('server log mirror preserves publication versus index failure and opaque correlation', async (t) => {
  const root = await fixture(t), store = createDiagnosticStore({ directory: path.join(root, 'store'), component: 'server' });
  const noop = () => {};
  const logger = diagnosticServerLogger({ log: noop, info: noop, warn: noop, error: noop }, store);
  const request = newDiagnosticId();
  diagnosticRequestContext.run(request, () => logger.info('remote_write_success', { path: '/memories/all/notes', saved: true, indexing_status: 'failed', stale: true, file: '/private/file' }));
  await store.flush(); const snapshot = await store.snapshot();
  assert.ok(snapshot.events.some((e) => e.code === 'saved' && e.outcome === 'ok'));
  assert.ok(snapshot.events.some((e) => e.code === 'index_state_failed' && e.outcome === 'pending'));
  assert.ok(snapshot.events.every((e) => e.request === request));
  assert.doesNotMatch(JSON.stringify(snapshot), /private/);
});

test('legacy formatter handles nested/circular objects, errors and poisoned getters without exposing named secrets', () => {
  const nested = { password: 'private', items: [{ authorization: 'private', safe: 'Bearer private' }], error: new Error('private') }; nested.loop = nested;
  const line = formatLogLine({ date: new Date(at), level: 'info', event: 'test', details: { nested } });
  assert.doesNotMatch(line, /private/);
  const logger = createFileLogger({ root: '/unused', name: 'fixture', append: async () => {} });
  assert.doesNotThrow(() => logger.info('test', { get nested() { throw new Error('private'); } }));
});

test('root-anchored diagnostics and text logs never recreate a deleted memory root', async t => {
  const base = await fixture(t), root = path.join(base, 'brain');
  await mkdir(root);
  const store = createDiagnosticStore({ directory: path.join(root, '.jumpybrain', 'logs', 'diagnostics'), createBelow: root, component: 'server' });
  store.record(event({ component: 'server' })); await store.flush();
  assert.equal((await readdir(path.join(root, '.jumpybrain', 'logs', 'diagnostics'))).length, 1);
  await rm(root, { recursive: true, force: true });
  store.record(event({ component: 'server', code: 'offline' })); await store.flush();
  const snapshot = await store.snapshot();
  assert.equal(snapshot.availability, 'degraded');
  const logger = createFileLogger({ root, name: 'server' });
  logger.info('after_delete'); await logger.flush?.();
  await new Promise(resolve => setTimeout(resolve, 50));
  await assert.rejects(stat(root), { code: 'ENOENT' });
});

const DAY = 86400000;
const later = (ms) => new Date(Date.parse(at) + ms).toISOString();

test('an old outage cannot push out the minutes before a report', () => {
  // The December 11 report: long connection loss, then a normal quarter of an hour, then the problem.
  const gateway = createDiagnosticBuffer('gateway'), offline = { component: 'gateway', operation: 'status', code: 'offline' };
  for (let i = 0; i < 2000; i++) gateway.record(event({ ...offline, at: later(i * 3000), durationMs: i === 7 ? 4001 : 3 }));
  const end = 2000 * 3000 + 900000;
  const actions = ['drawing_list', 'drawing_open', 'drawing_rename', 'document_read', 'search', 'drawing_read'];
  for (let i = 0; i < 60; i++) gateway.record(event({ component: 'gateway', operation: actions[i % actions.length], severity: 'info', outcome: 'ok', code: 'none', status: 200, at: later(end - 60000 + i * 1000) }));
  const report = supportReport([gateway.snapshot()], 21000);
  assert.ok(Buffer.byteLength(JSON.stringify(report)) <= 21000);
  assert.equal(report.events.filter((e) => e.at >= later(end - 60000)).length, 60, 'every action of the last minute is kept');
  const outage = report.events.filter((e) => e.code === 'offline');
  assert.equal(outage.length, 1, 'one outage is one entry'); assert.ok(outage[0].count > 600); assert.ok(outage[0].since < outage[0].at);
  assert.equal(outage[0].request, undefined);
});

test('distinct failures fill the rest of a report without using the share reserved for recent events', () => {
  const codes = ['conflict', 'timeout', 'offline', 'not_found', 'forbidden'], buffer = createDiagnosticBuffer('browser');
  // Too far apart to group, so each stays a separate entry.
  for (let i = 0; i < 400; i++) buffer.record(event({ code: codes[i % codes.length], at: later(i * 60000) }));
  const end = 400 * 60000 + 3600000;
  for (let i = 0; i < 30; i++) buffer.record(event({ operation: 'drawing_open', severity: 'info', outcome: 'ok', code: 'none', at: later(end + i) }));
  const report = supportReport([buffer.snapshot()], 21000);
  assert.equal(report.events.filter((e) => e.operation === 'drawing_open').length, 30);
  assert.ok(report.events.filter((e) => e.outcome === 'failed').length > 20);
  assert.ok(report.sources[0].dropped > 0);
});

test('a flood of one failure costs its own oldest entries, and merging groups keeps the earliest start', () => {
  const buffer = createDiagnosticBuffer('browser');
  buffer.record(event({ operation: 'drawing_open', code: 'drawing_missing' }));
  for (let i = 0; i < 2000; i++) buffer.record(event({ operation: 'status', code: 'offline' }));
  assert.ok(buffer.snapshot().events.some((e) => e.code === 'drawing_missing'));
  const time = (minute) => `2026-10-16T12:0${minute}:00.000Z`;
  const [group] = groupDiagnosticEvents([event({ at: time(4), since: time(3), count: 2 }), event({ at: time(5), since: time(1), count: 3 })]);
  assert.deepEqual([group.since, group.at, group.count], [time(1), time(5), 5]);
});

test('repeats group only within one session and two minutes, and never merge single actions', () => {
  const session = newDiagnosticId(), other = newDiagnosticId();
  const inputs = [event({ session }), event({ session, at: later(1000) }), event({ session: other, at: later(1500) }), event({ session, at: later(400000) }),
    ...[0, 1].map((i) => event({ session, operation: 'create', severity: 'info', outcome: 'ok', code: 'saved', at: later(2000 + i) }))];
  const report = supportReport([{ component: 'browser', availability: 'available', events: inputs, dropped: 0, failures: 0, truncatedBytes: 0 }]);
  assert.deepEqual(report.events.filter((e) => e.code === 'conflict').map((e) => e.count ?? 1).sort(), [1, 1, 2]);
  assert.equal(report.events.filter((e) => e.code === 'saved').length, 2);
  assert.equal(sanitizeDiagnosticEvent(event({ count: 'private', since: 'private' })).count, undefined);
});

test('drawing and live requests are named by purpose, with their static error code and never their content', () => {
  const operation = (method, url) => diagnosticOperation(url, method);
  assert.equal(operation('GET', '/memories/all/drawings'), 'drawing_list'); assert.equal(operation('POST', '/memories/all/drawings'), 'drawing_create');
  assert.equal(operation('GET', '/memories/all/drawings/private'), 'drawing_read'); assert.equal(operation('PUT', '/memories/all/drawings/private'), 'drawing_write');
  assert.equal(operation('PATCH', '/memories/all/drawings/private'), 'drawing_rename'); assert.equal(operation('DELETE', '/memories/all/drawings/private'), 'drawing_delete');
  assert.equal(liveDiagnosticOperation('drawing.open'), 'drawing_open'); assert.equal(liveDiagnosticOperation('private method'), 'live_session'); assert.equal(liveDiagnosticOperation('constructor'), 'live_session');
  assert.equal(responseDiagnosticCode(409, '{"error":{"code":"drawing_conflict","message":"private"}}'), 'drawing_conflict');
  assert.equal(responseDiagnosticCode(400, '{"error":{"code":"private"}}'), 'rejected'); assert.equal(responseDiagnosticCode(503, 'private'), 'unavailable'); assert.equal(responseDiagnosticCode(200, '{}'), 'none');
  const log = createFeedbackDiagnostics(() => new Date(at));
  log.live({ method: 'drawing.open', code: 'invalid_request', durationMs: 4 }); log.live({ method: 'drawing.open', durationMs: 40 });
  log.live({ method: 'drawing.update', durationMs: 4 }); log.live({ method: 'drawing.pointer', code: 'drawing_not_open' }); log.live({ method: 'edit', code: 'private note text' });
  const events = JSON.parse(log.snapshot({ view: 'drawing', connection: 'connected', companion: true }, '')).events;
  assert.ok(events.some((e) => e.operation === 'drawing_open' && e.code === 'invalid_request')); assert.ok(events.some((e) => e.operation === 'drawing_open' && e.outcome === 'ok'));
  assert.equal(events.length, 3); assert.doesNotMatch(JSON.stringify(events), /private/);
});

test('restarts continue the current segment, so a few launches cannot push out a week of history', async (t) => {
  const root = await fixture(t), directory = path.join(root, 'store'); let time = Date.now();
  const start = async (code = 'none') => {
    const store = createDiagnosticStore({ directory, component: 'gateway', now: () => time });
    store.record({ operation: 'startup', severity: code === 'none' ? 'info' : 'warn', outcome: code === 'none' ? 'ok' : 'failed', code }); await store.flush(2000); return store;
  };
  await start('native_start_failed');
  for (let i = 0; i < 25; i++) { time += 1000; await start(); }
  assert.equal((await readdir(directory)).length, 1);
  for (let day = 0; day < 5; day++) { time += DAY; await start(); }
  assert.equal((await readdir(directory)).length, 6, 'a segment covers at most a day');
  const snapshot = await (await start()).snapshot();
  assert.ok(snapshot.events.some((e) => e.code === 'native_start_failed')); assert.equal(snapshot.availability, 'available');
  time += 3 * DAY; const store = await start();
  assert.ok(!(await store.snapshot()).events.some((e) => e.code === 'native_start_failed'), 'the oldest day expired');
});

test('expired logs are deleted even when their writer never runs again; everything else stays', async (t) => {
  const base = await fixture(t), root = path.join(base, 'brain'), logs = path.join(root, '.jumpybrain', 'logs');
  const old = new Date(Date.now() - 8 * DAY), put = async (file, stale = true) => { await mkdir(path.dirname(file), { recursive: true, mode: 0o700 }); await writeFile(file, 'x', { mode: 0o600 }); if (stale) await utimes(file, old, old); };
  const segment = (component) => path.join(component, 'events-1792152000000-aaaaaaaa.jsonl');
  const gone = [path.join(logs, 'server-2026-07-10.log'), path.join(logs, 'server-2026-07-10.log.previous'), segment(path.join(logs, 'diagnostics'))], backend = path.join(root, '.jumpybrain', 'backend', 'backend.log');
  const kept = [path.join(logs, 'notes.log'), path.join(logs, 'mine-2026-07-10.log'), path.join(logs, 'server-2026-07-10.md'), path.join(root, 'notes', 'server-2026-07-10.log'), path.join(root, '.jumpybrain', 'index.json')];
  for (const file of [...gone, ...kept]) await put(file);
  await put(path.join(logs, 'server-2026-12-16.log'), false); await put(backend);
  await put(path.join(base, 'outside.log')); await symlink(path.join(base, 'outside.log'), path.join(logs, 'server-2026-07-11.log')); await link(path.join(base, 'outside.log'), path.join(logs, 'server-2026-07-12.log'));
  assert.equal(await expireMemoryLogs(root), 4); assert.equal((await stat(backend)).size, 0, 'a running backend keeps its open log file');
  for (const file of gone) await assert.rejects(stat(file), { code: 'ENOENT' });
  for (const file of [...kept, path.join(logs, 'server-2026-12-16.log'), path.join(logs, 'server-2026-07-11.log'), path.join(logs, 'server-2026-07-12.log')]) await stat(file);
  // A linked log folder is never followed, and a missing brain is never created.
  await mkdir(path.join(base, 'linked', '.jumpybrain'), { recursive: true }); await put(path.join(base, 'elsewhere', 'server-2026-07-10.log'));
  await symlink(path.join(base, 'elsewhere'), path.join(base, 'linked', '.jumpybrain', 'logs'));
  assert.equal(await expireMemoryLogs(path.join(base, 'linked')), 0); await stat(path.join(base, 'elsewhere', 'server-2026-07-10.log'));
  assert.equal(await expireMemoryLogs(path.join(base, 'absent')), 0); await assert.rejects(stat(path.join(base, 'absent')), { code: 'ENOENT' });

  const app = path.join(base, 'app'), update = path.join(app, 'update-51F0E424-85B9-4E0B-9636-7F0A25AD9BA8'), busy = path.join(app, 'update-6E17F20F-61C5-4224-AB75-9CA09026B011');
  for (const file of [segment(path.join(app, 'diagnostics', 'gateway')), segment(path.join(app, 'diagnostics', 'electron')), path.join(app, 'companion.log'), path.join(app, 'connections.json'), path.join(update, 'update.log'), path.join(update, 'launcher.log'), path.join(update, 'result.json'), path.join(busy, 'update.log'), path.join(busy, 'keep.bin')]) await put(file);
  assert.equal(await expireAppLogs(app), 6);
  assert.deepEqual((await readdir(app)).sort(), ['connections.json', 'diagnostics', path.basename(update), path.basename(busy)].sort());
  assert.deepEqual(await readdir(update), ['result.json']); assert.deepEqual(await readdir(busy), ['keep.bin']);
});

test('log retention repeats while the host runs, survives failures and stops with it', async () => {
  let runs = 0; const retention = startLogRetention(async () => { runs++; throw new Error('private'); }, 5);
  await new Promise((resolve) => setTimeout(resolve, 60)); await retention.stop();
  const stopped = runs; assert.ok(stopped > 1); await new Promise((resolve) => setTimeout(resolve, 20)); assert.equal(runs, stopped);
});

test('the text log keeps one healthy status line a minute, every failure, and live failures by purpose only', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(at) });
  const lines = [], write = (level) => (name, details) => lines.push({ level, name, ...details });
  const base = { log() {}, info: write('info'), warn: write('warn'), error: write('error') };
  const store = createDiagnosticStore({ directory: '/unused', component: 'server', persist: false });
  const logger = diagnosticServerLogger(base, store), status = (code = 200) => logger.info('http_request', { method: 'GET', path: '/memories/all/status', status: code });
  for (let i = 0; i < 20; i++) status(); status(503);
  logger.info('http_request', { method: 'GET', path: '/memories/all/documents/a', status: 200 });
  assert.deepEqual(lines.map((line) => line.status), [200, 503, 200]);
  t.mock.timers.tick(60000); status(); assert.equal(lines.at(-1).repeats, 19);
  logLiveFailure(base, store, { method: 'drawing.open', code: 'drawing_missing', durationMs: 3 });
  logLiveFailure(base, store, { method: 'private method', code: 'private code', durationMs: 3 });
  logLiveFailure(base, store, { method: 'drawing.pointer', code: 'drawing_not_open', durationMs: 3 });
  assert.deepEqual(lines.slice(-2).map((line) => [line.name, line.operation, line.error_code]), [['live_request', 'drawing_open', 'drawing_missing'], ['live_request', 'live_session', 'unknown']]);
});
