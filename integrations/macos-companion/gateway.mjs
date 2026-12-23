// Companion-only host adapter. Never loaded by the CLI, public runtime, or hosted serve.
import http from 'node:http';
import { attachCompanionLive } from './live-gateway.mjs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { lstat, realpath, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { ConnectionStore, upstreamUrl } from './connections.mjs';
import { SwitchCoordinator, ControlError } from './switch-coordinator.mjs';
import { createExtensionGateway } from './extensions-gateway.mjs';

const MAX_BODY = 1024 * 1024;
// Matches the server's drawing transport allowance (4 MiB scene plus envelope).
const DRAWING_MAX_BODY = 5 * 1024 * 1024;
const MAX_RESPONSE = 16 * 1024 * 1024;
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const failure = (code, message, status = 400) => { throw new ControlError(code, message, status); };
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const exact = (value, fields) => object(value) && Object.keys(value).every((key) => fields.includes(key));
const safeProfile = (profile) => profile ? Object.fromEntries(Object.entries(profile).filter(([key]) => key !== 'credentialRef')) : null;

async function bytes(stream, maximum) {
  const parts = []; let count = 0;
  for await (const part of stream) {
    const data = Buffer.from(part); count += data.length;
    if (count > maximum) failure('packet_too_large', 'Request or response exceeded the companion limit.', 413);
    parts.push(data);
  }
  return Buffer.concat(parts);
}
async function jsonBody(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) failure('invalid_json', 'Use a JSON request.', 415);
  let packet;
  try { packet = JSON.parse((await bytes(request, 32768)).toString('utf8')); }
  catch (error) { if (error instanceof ControlError) throw error; failure('invalid_json', 'Invalid JSON request.'); }
  if (!object(packet)) failure('invalid_json', 'Use a JSON object.');
  return packet;
}
function json(response, status, packet, headers = {}) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  response.end(JSON.stringify(packet) + '\n');
}

// Indexing has a finite enclosing deadline with backend headroom. Node fetch's implicit five-minute
// response-header limit must not cut that operation short or label it offline.
// Other routes retain the existing fetch transport and its shorter app deadline.
export async function fetchIndexTarget(url, options = {}) {
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Unsupported target protocol.');
  const transport = target.protocol === 'https:' ? await import('node:https') : http;
  const { Readable, pipeline } = await import('node:stream');
  return new Promise((resolve, reject) => {
    const request = transport.request(target, {
      method: options.method || 'GET', signal: options.signal,
      headers: { ...options.headers, 'Accept-Encoding': 'identity' },
    });
    request.once('error', reject);
    request.once('upgrade', (_response, socket) => { socket.destroy(); reject(new Error('Target protocol upgrade refused.')); });
    request.once('response', async response => {
      try {
        const headers = new Headers();
        for (let index = 0; index < response.rawHeaders.length; index += 2) headers.append(response.rawHeaders[index], response.rawHeaders[index + 1]);
        let stream = response;
        const noBody = options.method === 'HEAD' || [204, 205, 304].includes(response.statusCode);
        const encoding = String(response.headers['content-encoding'] || '').trim().toLowerCase();
        if (!noBody && encoding && encoding !== 'identity') {
          const zlib = await import('node:zlib');
          const decoder = encoding === 'gzip' || encoding === 'x-gzip' ? zlib.createGunzip()
            : encoding === 'deflate' ? zlib.createInflate() : encoding === 'br' ? zlib.createBrotliDecompress() : null;
          if (!decoder) throw new Error('Unsupported target encoding.');
          pipeline(response, decoder, error => { if (error) decoder.destroy(error); });
          stream = decoder;
        }
        if (noBody) response.resume();
        const body = noBody ? null : Readable.toWeb(stream, { strategy: { highWaterMark: 65536, size: chunk => chunk.byteLength } });
        resolve(new Response(body, { status: response.statusCode, headers }));
      } catch (error) { response.destroy(); reject(error); }
    });
    request.end(options.body);
  });
}

// stdout/stdin are anonymous private pipes to Swift, not a local network capability.
export function nativeCredentials(input = process.stdin, output = process.stdout, { timeoutMs = 15000, lostAfterMs = 5000 } = {}) {
  let lostTimer;
  let buffer = Buffer.alloc(0), sequence = 0, closed = false;
  let diagnosticReporter = null;
  const pending = new Map();
  const reportLost = () => diagnosticReporter?.({ operation: 'bridge', severity: 'error', outcome: 'failed', code: 'bridge_lost' });
  // A quitting app closes this pipe moments before it stops the gateway. Only a gateway
  // that is still running afterwards really lost its native host.
  const ended = () => {
    if (closed) return;
    close(false); lostTimer = setTimeout(reportLost, lostAfterMs); lostTimer.unref?.();
  };
  const close = (report = true) => {
    if (!closed && report) reportLost();
    closed = true;
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new ControlError('credential_unavailable', 'Native capability unavailable.', 503)); }
    pending.clear();
  };
  const consume = (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length > 262144) { close(); return; }
    let end;
    while ((end = buffer.indexOf(10)) !== -1) {
      const frame = buffer.subarray(0, end); buffer = buffer.subarray(end + 1);
      let packet;
      try { if (frame.length > 65536) throw new Error(); packet = JSON.parse(frame.toString('utf8')); }
      catch { close(); return; }
      if (!object(packet) || !pending.has(packet.id)) { close(); return; }
      const entry = pending.get(packet.id); pending.delete(packet.id); clearTimeout(entry.timer);
      if (packet.error || (packet.result !== null && typeof packet.result !== 'string')) entry.reject(new ControlError('credential_unavailable', 'Native capability unavailable.', 503));
      else entry.resolve(packet.result);
    }
  };
  input.on('data', consume); input.on('end', ended); input.on('error', close); output.on('error', close);
  const call = (operation, fields = {}) => new Promise((resolve, reject) => {
    if (closed || pending.size >= 16) { reject(new ControlError('credential_unavailable', 'Native capability unavailable.', 503)); return; }
    const id = String(++sequence);
    const timer = setTimeout(() => { close(); }, operation === 'select-folder' ? 120000 : timeoutMs);
    pending.set(id, { resolve, reject, timer });
    output.write(JSON.stringify({ id, operation, ...fields }) + '\n');
  });
  return { setDiagnosticReporter(reporter) { diagnosticReporter = reporter; }, selectFolder: () => call('select-folder'), expectClose: () => { clearTimeout(lostTimer); diagnosticReporter = null; }, close: () => { clearTimeout(lostTimer); close(false); input.off('data', consume); input.pause(); } };
}

// Access keys live in the shared owner-only .env file (see
// src/adapters/credentials/env-file.ts); the native bridge only selects folders.
export async function appCredentials(runtimeRoot, native, options = {}) {
  const { createEnvFileCredentials } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/credentials/env-file.js')).href);
  const file = createEnvFileCredentials(options);
  return { setDiagnosticReporter: (reporter) => native.setDiagnosticReporter?.(reporter), get: file.get, set: file.set, delete: file.delete, selectFolder: () => native.selectFolder(), expectClose: () => native.expectClose?.(), close: () => native.close() };
}

// `write` marks a mutation. `capability` (default: write for mutations, none for reads)
// names what the target's role must grant; the target server remains the authority.
function allowedMemoryRoute(method, pathname) {
  if (method === 'GET' && pathname === '/capabilities') return { write: false };
  // Readers can disconnect their own Claude apps. The server checks grant ownership.
  if (method === 'GET' && pathname === '/oauth/grants') return { write: false, remoteOnly: true };
  if (method === 'DELETE' && /^\/oauth\/grants\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(pathname)) return { write: true, capability: 'read', remoteOnly: true };
  // Key management for the active brain needs the manage_access capability (an admin key).
  if (method === 'GET' && pathname === '/access') return { write: false, capability: 'manage_access' };
  if (method === 'POST' && pathname === '/access') return { write: true, capability: 'manage_access' };
  if (method === 'DELETE' && /^\/access\/[0-9a-f-]{36}$/.test(pathname)) return { write: true, capability: 'manage_access' };
  // The admin page: people with their invites, devices and last use; role changes and key replacement.
  if (method === 'GET' && pathname === '/access/people') return { write: false, capability: 'manage_access' };
  if (method === 'POST' && pathname === '/access/people') return { write: true, capability: 'manage_access' };
  if (method === 'PATCH' && /^\/access\/[0-9a-f-]{36}$/.test(pathname)) return { write: true, capability: 'manage_access' };
  if (method === 'POST' && /^\/access\/[0-9a-f-]{36}\/key$/.test(pathname)) return { write: true, capability: 'manage_access' };
  // Browser invite links and sessions for the active brain's keys (also admin-only on the server).
  if (['POST', 'DELETE'].includes(method) && /^\/access\/[0-9a-f-]{36}\/invites$/.test(pathname)) return { write: true, capability: 'manage_access' };
  if (method === 'GET' && pathname === '/access/sessions') return { write: false, capability: 'manage_access' };
  if (method === 'DELETE' && /^\/access\/(?:sessions\/[0-9a-f-]{36}|[0-9a-f-]{36}\/sessions)$/.test(pathname)) return { write: true, capability: 'manage_access' };
  if (method === 'POST' && pathname === '/memories/all/files/operations') return { write: true };
  if (method === 'GET' && /^\/memories\/all\/boards(?:\/[0-9a-f-]+(?:\/status)?)?$/.test(pathname)) return { write: false };
  if (method === 'POST' && pathname === '/memories/all/boards') return { write: true };
  if (['PUT', 'DELETE'].includes(method) && /^\/memories\/all\/boards\/[0-9a-f-]+$/.test(pathname)) return { write: true };

  // Drawing names are single path segments; the target validates them again.
  if (method === 'GET' && /^\/memories\/all\/drawings(?:\/[^/]+)?$/.test(pathname)) return { write: false };
  if (method === 'POST' && pathname === '/memories/all/drawings') return { write: true, maxBody: DRAWING_MAX_BODY };
  if (['PUT', 'PATCH', 'DELETE'].includes(method) && /^\/memories\/all\/drawings\/[^/]+$/.test(pathname)) return { write: true, maxBody: DRAWING_MAX_BODY };
  if (method === 'GET' && /^\/memories\/all\/(status|recent|attention|overview|tree|files|graph\.json|merge-pages)$/.test(pathname)) return { write: false };
  if (method === 'POST' && /^\/memories\/all\/(search|recall|recall\/compact|expand|resolve-title)$/.test(pathname)) return { write: false };
  if (method === 'GET' && /^\/memories\/all\/documents\/mem_[0-9a-f-]+$/.test(pathname)) return { write: false };
  if (['PUT', 'PATCH', 'DELETE'].includes(method) && /^\/memories\/all\/documents\/mem_[0-9a-f-]+$/.test(pathname)) return { write: true };
  if (method === 'POST' && /^\/memories\/all\/(notes|index|ensure-title|merge-pages)$/.test(pathname)) return { write: true };
  return null;
}

export async function startCompanionGateway({ runtimeRoot, directory, initialRoot, port = 3787, controlKey, credentials, switchTimeoutMs = 15000, targetTimeoutMs = 70000, localFactory, fetchImpl = fetch, hostInstance, feedbackSender, readinessOnly = false, identityFile } = {}) {
  if (!path.isAbsolute(runtimeRoot || '') || !/^[0-9a-f]{64}$/i.test(controlKey || '')) throw new Error('Invalid companion bootstrap.');
  const { memoryTransportDeadlineMs } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/core/execution-limits.js')).href);
  const localIndexDeadline = process.env.JUMPYBRAIN_INDEX_TIMEOUT_MS === undefined ? undefined : Number(process.env.JUMPYBRAIN_INDEX_TIMEOUT_MS);
  const indexTransportDeadline = memoryTransportDeadlineMs('index', localIndexDeadline);
  // /var is a legitimate macOS alias; the persistence seam itself rejects symlinks.
  directory = await realpath(directory);
  const store = await ConnectionStore.open({ directory, initialRoot, credentials });
  // Refusal reasons are fixed codes; note titles in a refusal reach only the native caller.
  const coordinator = new SwitchCoordinator({ timeoutMs: switchTimeoutMs,
    onRefusal: ({ shutdown, reason }) => diagnostics?.record({ operation: shutdown ? 'shutdown' : 'switch', severity: 'warn', outcome: 'failed', code: diagnosticCode(reason) }) });
  const { graphPageHtml } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/http-server/graph-page.js')).href);
  const { adminPageHtml } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/http-server/admin-page.js')).href);
  const { claudePageHtml, adminClaudePageHtml } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/http-server/claude-setup-page.js')).href);
  const standalonePages = new Map([['/admin', adminPageHtml], ['/claude', claudePageHtml], ['/admin/claude', adminClaudePageHtml]]);
  const { drawingStaticResponse, isDrawingStaticPath } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/http-server/drawing-assets.js')).href);
  const { brainFaviconSvg } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/http-server/favicon.js')).href);
  const { startJumpyBrainHttpServer } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/server/index.js')).href);
  const { createFeedbackForwarder, createFeedbackHandler } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/http-server/feedback-delivery.js')).href);
  const { createExtensionHost } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/app/extensions/index.js')).href);
  const { readIdentity, writeIdentity } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/client-identity/index.js')).href);
  let displayIdentity = await readIdentity(identityFile).catch(() => ({ name: "", unavailable: true }));
  const feedback = createFeedbackHandler(feedbackSender ?? createFeedbackForwarder());
  const { createDiagnosticStore, newDiagnosticId, readNativeDiagnosticSnapshot } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/diagnostics/store.js')).href);
  const { diagnosticId, diagnosticOperation, diagnosticCode, statusCode, responseDiagnosticCode, liveDiagnosticOperation, liveDiagnosticVolatile, sanitizeDiagnosticEvent } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/diagnostics/events.js')).href);
  const { validRetryAfterHeader } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/http-client/admission.js')).href);
  const { collectSupportDiagnostics } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/app/diagnostics/index.js')).href);
  const { readDiagnosticBuildInfo } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/diagnostics/build-info.js')).href);
  const runtimeInfo = readDiagnosticBuildInfo();
  const diagnostics = createDiagnosticStore({ directory: path.join(directory, 'diagnostics', 'gateway'), component: 'gateway', metadata: runtimeInfo });
  // Electron keeps its own history and sends all of it each time, so the newest packet replaces the last.
  const electronEvents = () => createDiagnosticStore({ directory: path.join(directory, 'diagnostics', 'electron'), component: 'electron', persist: false });
  let electronDiagnostics = electronEvents();
  const { expireAppLogs, expireMemoryLogs, startLogRetention } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/logging/retention.js')).href);
  diagnostics.record({ operation: 'startup', severity: 'info', outcome: 'ok', code: 'none' });
  credentials.setDiagnosticReporter?.((event) => diagnostics.record(event));
  let supportPending = null, supportAt = 0, supportCache = null, supportScope = null;
  const { ACCESS_CAPABILITIES, roleCapabilities } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/access-control/index.js')).href);
  const { ensureRootBackend } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/app/backend-host/index.js')).href);
  const { readBackendDescriptor, readBackendLease, processAlive } = await import(pathToFileURL(path.join(runtimeRoot, 'dist/adapters/backend-host/index.js')).href);
  const localStart = localFactory || (async options => {
    const backend = await ensureRootBackend(options.root, { signal: options.signal, timeoutMs: 15000, upgradeOlder: true });
    // Opening a local brain retains its existing maintenance startup behavior;
    // CLI doctor/readiness alone still never starts inference.
    const activated = await fetch(backend.url + '/_backend/activate', {method:'POST',redirect:'manual',headers:{Authorization:'Bearer ' + backend.token},signal:AbortSignal.any([options.signal || new AbortController().signal, AbortSignal.timeout(5000)])});
    await activated.body?.cancel(); if (!activated.ok) failure('offline','The local backend could not activate.',503);
    return {url: backend.url, token: backend.token, close: async () => {}, current: async () => {
      // Cheap private-registry checks on normal requests. Changed owners must go
      // through authenticated ensureRootBackend again, never a bare port probe.
      const descriptor = await readBackendDescriptor(options.root), lease = await readBackendLease(options.root);
      return !!descriptor && lease?.instanceId === backend.instanceId && lease.pid === backend.pid && processAlive(lease.pid)
        && Object.keys(backend).every(field => descriptor[field] === backend[field]);
    }}; });
  let local = null, localProfile = null, localKey = null, live;
  const rootGenerations = new Map();
  let origin, cookieName;
  const cookieToken = randomBytes(32).toString('hex');
  let health = 'offline', healthAt = 0, healthPending = null, stopping = false;
  let mutation = false;
  const controllers = new Set(), requests = new Set();
  const active = () => store.get(store.snapshot().activeId);
  const stopLocal = async () => {
    const previous = local; local = null; localProfile = null; localKey = null;
    if (previous) { previous.retired = true; live?.retireDestination(previous); await previous.close(); }
  };
  const destination = async (profile, signal) => {
    if (readinessOnly) failure('offline', 'Update readiness does not open a brain.', 503);
    if (!profile) failure('offline', 'No brain is selected.', 503);
    if (profile.kind === 'remote') {
      let key;
      try { key = await credentials.get(profile.credentialRef); }
      // File errors name the key file and a fix (e.g. chmod 600), never a key value.
      catch (error) { failure('credential_unavailable', error?.name === 'CredentialFileError' ? error.message : 'The access key file is unavailable. Re-enter this connection’s key in Settings.', 503); }
      if (typeof key !== 'string' || !key.trim()) failure('credential_unavailable', 'This connection has no saved access key. Re-enter the key in Settings.', 503);
      return { url: profile.url, key };
    }
    // Remember the selected directory generation across reconnects. Replacing a
    // folder at the same path requires deliberate selection of that new brain.
    try {
      const root = await lstat(profile.root), marker = await lstat(path.join(profile.root, 'jumpybrain.json'));
      if (!root.isDirectory() || root.isSymbolicLink() || !marker.isFile() || marker.isSymbolicLink() || marker.nlink !== 1) throw new Error();
      const generation = `${root.dev}:${root.ino}`, known = rootGenerations.get(profile.id);
      if (known && known !== generation) throw new Error();
      rootGenerations.set(profile.id, generation);
    } catch { await stopLocal(); failure('offline', 'The selected local memory folder is unavailable or changed. Select the intended brain in Settings.', 503); }
    if (local && localProfile === profile.id && !local.retired && local.current) {
      try { if (!await local.current()) await stopLocal(); }
      catch (error) { await stopLocal(); throw new ControlError(error.code || 'offline', 'The local backend ownership could not be verified. Inspect the backend and retry.', 503); }
    }
    if (!local || local.retired || localProfile !== profile.id) {
      await stopLocal();
      localKey = randomBytes(32).toString('hex');
      let candidate;
      try { candidate = await localStart({ root: profile.root, apiKeys: [localKey], host: '127.0.0.1', port: 0, signal }); }
      catch (error) { if (signal?.aborted) failure('target_timeout', 'Brain request timed out.', 504); throw new ControlError(error.code || 'offline', error.name === 'BackendHostError' ? error.message : 'The local backend is unavailable. Retry when it is ready.', 503); }
      if (stopping || signal?.aborted) { await candidate.close(); failure('target_timeout', 'Brain connection was cancelled. Retry deliberately.', 504); }
      const currentRoot = await lstat(profile.root).catch(() => null);
      if (!currentRoot || `${currentRoot.dev}:${currentRoot.ino}` !== rootGenerations.get(profile.id)) { await candidate.close(); failure('offline', 'The selected local memory folder changed during connection.', 503); }
      local = candidate;
      if (local.token) localKey = local.token;
      local.key = localKey;
      localProfile = profile.id;
    }
    return local;
  };
  const destinationCurrent = dest => !dest.retired;
  const invalidateDestination = dest => {
    if (dest && dest === local && !dest.retired) { dest.retired = true; healthAt = 0; live?.retireDestination(dest); }
  };
  // All requests to a local target are serialized through one startup promise too.
  let targetTail = Promise.resolve();
  const resolveDestination = (profile, signal) => {
    const result = targetTail.then(() => {
      if (signal?.aborted) failure('target_timeout', 'Brain request timed out.', 504);
      return destination(profile, signal);
    });
    targetTail = result.catch(() => {});
    return result;
  };
  const targetFetch = async (profile, route, options = {}, deadline = targetTimeoutMs) => {
    const started = performance.now();
    const diagnosticRequest = diagnosticId(options.headers?.['X-JumpyBrain-Request']);
    const controller = new AbortController(); controllers.add(controller);
    const abort = () => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    const timer = setTimeout(abort, deadline);
    let dest;
    try {
      dest = await resolveDestination(profile, controller.signal);
      if (options.signal?.aborted) failure('extension_cancelled', 'Extension operation was cancelled.', 409);
      if (controller.signal.aborted) failure('target_timeout', 'Brain request timed out.', 504);
      const transport = fetchImpl === fetch && route.split('?')[0].endsWith('/index') ? fetchIndexTarget : fetchImpl;
      const response = await transport(upstreamUrl(dest.url, route).href, { ...options, headers: { ...options.headers, Authorization: 'Bearer ' + dest.key }, redirect: 'manual', signal: controller.signal });
      if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); failure('unsafe_redirect', 'Memory server redirects are not followed.', 502); }
      let body;
      try { body = await bytes(response.body || [], MAX_RESPONSE); }
      catch (error) { controller.abort(); throw error; }
      if (options.signal?.aborted) failure('extension_cancelled', 'Extension operation was cancelled.', 409);
      if (controller.signal.aborted) failure('target_timeout', 'Brain request timed out.', 504);
      if (!destinationCurrent(dest)) failure('backend_replaced', 'The backend changed during this request. Retry after reviewing any unconfirmed write.', 409);
      // Do not send upstream cookies, authentication challenges, or redirects to the shell.
      // Only a validated Retry-After hint is carried beyond status, body and content type.
      // A forwarded page request is recorded once, when it is answered; only the gateway's own requests are recorded here.
      const errorCode = response.ok ? 'none' : responseDiagnosticCode(response.status, body.length <= 65536 ? body.toString('utf8') : '');
      if (!diagnosticRequest) diagnostics.record({ operation: diagnosticOperation(route, options.method), status: response.status, durationMs: performance.now() - started,
        severity: response.ok ? 'info' : 'warn', outcome: response.ok ? 'ok' : 'failed', code: errorCode });
      const retryAfter = response.ok ? undefined : validRetryAfterHeader(response.headers.get('retry-after'));
      return { status: response.status, body, errorCode, contentType: response.headers.get('content-type') || 'application/json', ...(retryAfter ? { retryAfter } : {}) };
    } catch (error) {
      // Never replay a request with an ambiguous outcome, including mutations.
      if (!(error instanceof ControlError) && !controller.signal.aborted) invalidateDestination(dest);
      if (!diagnosticRequest) diagnostics.record({ operation: diagnosticOperation(route, options.method), durationMs: performance.now() - started,
        severity: 'warn', outcome: 'failed', code: error instanceof ControlError ? diagnosticCode(error.code) : controller.signal.aborted ? 'target_timeout' : 'offline' });
      if (options.signal?.aborted) failure('extension_cancelled', 'Extension operation was cancelled.', 409);
      if (error instanceof ControlError) throw error;
      failure(controller.signal.aborted ? 'target_timeout' : 'offline', controller.signal.aborted ? 'Brain request timed out.' : 'The selected brain is unavailable.', controller.signal.aborted ? 504 : 503);
    } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); controllers.delete(controller); }
  };
  // Effective access. A local folder belongs to this device's user. A remote brain's
  // role comes only from its server (`/capabilities`), never from profile data. The
  // result is advisory: it explains and denies early, but every forwarded request is
  // still authorized by the server from the credential itself. Unknown fails closed.
  const LOCAL_ACCESS = Object.freeze({ source: 'local', role: 'admin', capabilities: Object.freeze([...ACCESS_CAPABILITIES]) });
  const unknownAccess = (reason) => ({ source: 'server', role: null, capabilities: [], reason });
  const accessCache = new Map(); let accessGeneration = -1;
  const ACCESS_MAX_AGE = 30000;
  const resolveAccess = async (profile, signal, deadline = 4000) => {
    if (!profile) return null;
    if (profile.kind === 'local') return LOCAL_ACCESS;
    const generation = coordinator.generation;
    if (generation !== accessGeneration) { accessCache.clear(); accessGeneration = generation; }
    // Saving a replacement key allocates a new reference. An edit to a referenced
    // .env variable keeps its reference and may retain this advisory role for up
    // to 30 seconds; the server still authorizes every forwarded request afresh.
    const key = profile.id + ':' + profile.credentialRef, cached = accessCache.get(key);
    if (cached && Date.now() - cached.at <= ACCESS_MAX_AGE) return cached.access;
    let access;
    try {
      const response = await targetFetch(profile, '/capabilities', { signal }, deadline);
      let packet = null; try { packet = JSON.parse(response.body); } catch {}
      const role = packet?.principal?.role, granted = roleCapabilities(role);
      if ([401, 403].includes(response.status)) access = unknownAccess('authentication_failed');
      else if (response.status !== 200 || !object(packet) || !granted.length) access = unknownAccess(response.status >= 500 ? 'offline' : 'unsupported');
      else {
        // Prefer the server's own statement of this key's set; older servers send only the role.
        const stated = Array.isArray(packet.capabilities) ? ACCESS_CAPABILITIES.filter((name) => packet.capabilities.includes(name)) : [...granted];
        const name = typeof packet.principal.name === 'string' ? packet.principal.name.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 100) : '';
        access = { source: 'server', role, capabilities: stated, ...(name ? { name } : {}) };
      }
    } catch (error) {
      access = unknownAccess(['credential_unavailable', 'backend_version_mismatch'].includes(error?.code) ? error.code : 'offline');
    }
    // Only a confirmed role is remembered, and only for the brain it was confirmed on.
    if (access.role && generation === coordinator.generation && accessGeneration === generation) accessCache.set(key, { access, at: Date.now() });
    return access;
  };
  const requireCapability = async (profile, capability, signal) => {
    // A change waits longer for the role than the status probe does: a slow server is not a refusal.
    const access = await resolveAccess(profile, signal, 15000);
    if (access?.capabilities.includes(capability)) return;
    if (!access) failure('offline', 'No brain is selected.', 503);
    if (!access.role) {
      if (access.reason === 'offline') failure('offline', 'The selected brain is unavailable, so its access could not be confirmed.', 503);
      if (access.reason === 'credential_unavailable') failure('credential_unavailable', 'This connection has no usable access key. Re-enter the key in Settings.', 503);
      failure('access_unconfirmed', 'This brain did not confirm what your access key may do, so the change was not sent. Review access in Settings.', 403);
    }
    if (capability === 'manage_access') failure('admin_required', 'Managing access keys needs an admin key for this brain. Review access in Settings.', 403);
    failure('read_only', 'Your access key for this brain has ' + access.role + ' access, which cannot make changes. Review access in Settings.', 403);
  };
  const extensionHost = await createExtensionHost({ directory: path.join(directory, 'extensions'), safeMode: readinessOnly });
  const extensions = createExtensionGateway({ host: extensionHost, coordinator, active, targetFetch, requireCapability, jsonBody, json });
  const testProfile = async (profile) => {
    // Inactive local testing is an observational marker check; never switch/start a second engine.
    if (profile?.kind === 'local' && profile.id !== store.snapshot().activeId) {
      try { const info = await lstat(path.join(profile.root, 'jumpybrain.json')); return info.isFile() && info.nlink === 1 ? 'available' : 'offline'; }
      catch { return 'offline'; }
    }
    try {
      const response = await targetFetch(profile, '/memories/all/status', {}, 4000);
      if ([401, 403].includes(response.status)) return 'authentication_failed';
      let packet; try { packet = JSON.parse(response.body); } catch { return 'offline'; }
      return response.status === 200 && packet.memory === 'all' ? 'connected' : 'offline';
    } catch (error) { return ['credential_unavailable', 'backend_version_mismatch'].includes(error.code) ? error.code : 'offline'; }
  };
  // Health plus the role that goes with it. Anything short of a connected server leaves a
  // remote role unknown, named by the reason.
  const probeProfile = async (profile) => {
    const next = await testProfile(profile);
    if (!profile || profile.kind === 'local') return { health: next, access: profile ? LOCAL_ACCESS : null };
    if (next === 'connected') return { health: next, access: await resolveAccess(profile) };
    // A failed check also forgets any role confirmed earlier, so the next change is checked afresh.
    accessCache.delete(profile.id + ':' + profile.credentialRef);
    return { health: next, access: unknownAccess(next) };
  };
  const accessScope = (profile) => coordinator.generation + ':' + profile.id + ':' + (profile.credentialRef || '');
  let access = null, accessFor = null;
  const refreshHealth = async () => {
    if (readinessOnly || coordinator.pending || stopping) return;
    if (!healthPending && Date.now() - healthAt > 2000) {
      const profile = active(), id = store.snapshot().activeId, generation = coordinator.generation;
      healthPending = probeProfile(profile).then((next) => {
        if (id === store.snapshot().activeId && generation === coordinator.generation) {
          health = next.health; healthAt = Date.now();
          access = next.access; accessFor = profile ? accessScope(profile) : null;
        }
      }).finally(() => { healthPending = null; });
    }
    await healthPending;
  };
  const activeAccess = (profile) => !profile ? null : profile.kind === 'local' ? LOCAL_ACCESS
    : accessFor === accessScope(profile) && access ? access : unknownAccess('checking');
  const state = () => {
    const snapshot = store.snapshot(); const profile = active();
    return { ...snapshot, identity: displayIdentity, profiles: snapshot.profiles.map(safeProfile), active: safeProfile(profile), access: activeAccess(profile), ...coordinator.state(), extensions: extensions.signal(), health, ...(hostInstance ? { hostInstance } : {}),
      target: profile?.kind === 'remote' ? profile.url : null };
  };
  const change = async (operation) => {
    if (mutation || coordinator.pending || coordinator.closing || stopping) failure('switch_busy', 'Another connection change is in progress.', 409);
    mutation = true;
    try { return await operation(); } finally { mutation = false; }
  };
  // Observational only: a local profile whose folder or marker is gone is listed
  // as unavailable. Nothing here creates, repairs or writes into that folder.
  const localAvailable = async (root) => {
    try { const folder = await lstat(root), marker = await lstat(path.join(root, 'jumpybrain.json')); return folder.isDirectory() && !folder.isSymbolicLink() && marker.isFile(); }
    catch { return false; }
  };
  const connectionState = async () => {
    const { version, revision, activeId, profiles } = store.snapshot();
    return { version, revision, activeId, profiles: await Promise.all(profiles.map(async (profile) => profile.kind === 'local'
      ? { ...safeProfile(profile), available: await localAvailable(profile.root) } : safeProfile(profile))) };
  };
  const remoteAddition = (profile) => object(profile) && profile.kind === 'remote'
    && Object.keys(profile).every((key) => ['name','kind','url','key','allowWrites'].includes(key))
    && typeof profile.name === 'string' && typeof profile.url === 'string' && typeof profile.key === 'string'
    // The removed write flag is still accepted from older CLIs; the store ignores it.
    && (profile.allowWrites === undefined || typeof profile.allowWrites === 'boolean');
  const checkRevision = (revision) => {
    if (!Number.isSafeInteger(revision) || revision < 0 || revision !== store.snapshot().revision) failure('REVISION_CONFLICT', 'Connections changed. List connections and retry deliberately.', 409);
  };
  const switchTo = (id, revision) => change(async () => {
    if (revision !== undefined) checkRevision(revision);
    if (!store.get(id)) failure('not_found', 'Connection not found.', 404);
    if (id === store.snapshot().activeId) return state();
    await coordinator.switch(id, async () => {
      // Finish observational startup/probes as well as registered memory request scopes.
      await healthPending;
      await targetTail;
      await store.setActive(id, revision); // Commit selected identity before attempting its availability.
      health = 'offline'; healthAt = 0; access = null; accessFor = null;
      try { await stopLocal(); } catch { /* Selection remains committed and safely offline. */ }
    });
    void extensions.scopeChanged();
    await refreshHealth();
    return state();
  });
  const authenticate = (request, pathname) => {
    const authorization = request.headers.authorization;
    const native = typeof authorization === 'string' && equal(authorization, 'Bearer ' + controlKey);
    const cookies = (request.headers.cookie || '').split(';').map((value) => value.trim());
    const browser = cookies.some((value) => equal(value, cookieName + '=' + cookieToken));
    const requestOrigin = request.headers.origin;
    if (request.headers.host !== new URL(origin).host || (requestOrigin && requestOrigin !== origin)
        || (!native && request.headers['sec-fetch-site'] === 'cross-site')) failure('untrusted_origin', 'Untrusted companion origin.', 403);
    if (!native && request.method !== 'GET' && requestOrigin !== origin) failure('untrusted_origin', 'Use the companion browser session.', 403);
    if (pathname === '/companion/session') return { native: false };
    if (!native && !browser) failure('unauthorized', 'Open this page from the companion menu.', 401);
    return { native };
  };

  const handler = async (request, response) => {
    const url = new URL(request.url || '/', origin);
    const started = performance.now();
    const requestId = diagnosticId(request.headers['x-jumpybrain-request']) || newDiagnosticId();
    let errorCode = 'none';
    response.setHeader('X-JumpyBrain-Request', requestId);
    try {
      // A content-free shell is public, but never on an attacker-controlled Host.
      if (request.headers.host !== new URL(origin).host) failure('untrusted_origin', 'Untrusted companion host.', 403);
      const standalonePage = standalonePages.get(url.pathname);
      if (request.method === 'GET' && (standalonePage || ['/','/graph','/graph/','/settings','/settings/'].includes(url.pathname))) {
        const nonce = randomBytes(18).toString('base64url');
        const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
        response.end(standalonePage ? standalonePage(nonce, { companion: true }) : graphPageHtml(nonce, url.pathname.startsWith('/graph') ? 'graph' : url.pathname.startsWith('/settings') ? 'settings' : 'home', { companion: true })); return;
      }
      // Public, content-free drawing editor frame and bundled files, like the shell.
      if (isDrawingStaticPath(url.pathname)) {
        const packet = drawingStaticResponse(request.method, url.pathname, request.headers['if-none-match']);
        response.writeHead(packet.status, packet.headers); response.end(packet.body); return;
      }
      if (request.method === 'GET' && url.pathname === '/favicon.svg') {
        response.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' }); response.end(brainFaviconSvg); return;
      }
      if (request.method === 'GET' && url.pathname === '/health') { json(response, 200, { ok: !stopping }); return; }
      const auth = authenticate(request, url.pathname);
      if (await extensions.handle(request, response, url, auth)) return;
      if (url.pathname === '/feedback') {
        const finish = coordinator.enter(auth.native ? coordinator.generation : Number(request.headers['x-companion-generation']), request.headers['x-companion-tab'], auth.native);
        try { await feedback(request, response); } finally { finish(); }
        return;
      }
      if (url.pathname === '/companion/diagnostics' && request.method === 'GET') {
        const finish = coordinator.enter(auth.native ? coordinator.generation : Number(request.headers['x-companion-generation']), request.headers['x-companion-tab'], auth.native);
        try {
          const profile = active();
          const scope = String(coordinator.generation) + ':' + profile?.id;
          if (!supportPending && (!supportCache || supportScope !== scope || Date.now() - supportAt > 2000)) {
            const absent = (component) => ({ component, availability: 'unavailable', events: [], dropped: 0, failures: 0, truncatedBytes: 0 });
            supportPending = collectSupportDiagnostics([
              { component: 'gateway', snapshot: () => diagnostics.snapshot() },
              { component: 'server', snapshot: async () => {if (profile?.kind !== 'local') return absent('server'); if (local?.diagnostics && localProfile === profile.id) return local.diagnostics.snapshot(); try { const packet = await targetFetch(profile, '/_backend/diagnostics'); return packet.status === 200 ? JSON.parse(packet.body) : absent('server'); } catch {return absent('server');}} },
              { component: 'native', snapshot: () => readNativeDiagnosticSnapshot(path.join(directory, 'native-diagnostics.json')) },
              { component: 'electron', snapshot: async () => { const source = await electronDiagnostics.snapshot(); return source.events.length ? source : absent('electron'); } },
            ]).then((sources) => { supportCache = { schema: 1, runtime: runtimeInfo, sources }; supportScope = scope; supportAt = Date.now(); return supportCache; }).finally(() => { supportPending = null; });
          }
          json(response, 200, supportPending ? await supportPending : supportCache);
        } finally { finish(); }
        return;
      }
      if (url.pathname.startsWith('/companion/')) {
        displayIdentity = await readIdentity(identityFile).catch(() => ({ name: "", unavailable: true }));
        if (url.pathname === '/companion/connections') {
          if (!auth.native) failure('unauthorized', 'Native connection control required.', 403);
          if (request.method === 'GET') { json(response, 200, await connectionState()); return; }
          if (request.method !== 'POST') failure('method_not_allowed', 'Use GET or POST.', 405);
          const body = await jsonBody(request);
          checkRevision(body.revision);
          if (body.action === 'select' && exact(body, ['action','id','revision'])) {
            if (store.get(body.id)?.kind !== 'local') failure('invalid_request', 'Select a local app profile.');
            await switchTo(body.id, body.revision);
          } else await change(async () => {
            checkRevision(body.revision);
            if (body.action === 'add' && exact(body, ['action','profile','revision']) && ((exact(body.profile, ['name','kind','root']) && body.profile.kind === 'local') || remoteAddition(body.profile))) {
              if (store.snapshot().activeId === null) { await coordinator.switch(null, () => store.save(body.profile, body.revision)); void extensions.scopeChanged(); }
              else await store.save(body.profile, body.revision);
            } else if (body.action === 'remove' && exact(body, ['action','id','revision']) && store.get(body.id)) await store.remove(body.id, body.revision);
            else failure('invalid_request', 'Use add (local or remote), remove or local select with a current revision.');
          });
          json(response, 200, await connectionState()); return;
        }
        if (url.pathname === '/companion/state' && request.method === 'GET') { await refreshHealth(); json(response, 200, state()); return; }
        if (request.method !== 'POST') failure('method_not_allowed', 'Use POST for companion actions.', 405);
        const body = await jsonBody(request);
        switch (url.pathname) {
          case '/companion/identity': {
            if (!exact(body, ['name'])) failure('invalid_request', 'Provide your display name.');
            try { displayIdentity = await writeIdentity(body.name, identityFile); }
            catch (error) { if (error.code === 'invalid_identity') failure('invalid_request', 'Use a display name of at most 48 characters without control characters.'); throw error; }
            json(response, 200, displayIdentity); return;
          }

          case '/companion/shutdown': {
            if (!auth.native) failure('unauthorized', 'Native shutdown capability required.', 403);
            if (exact(body, ['action']) && body.action === 'prepare') {
              const id = await change(() => coordinator.prepareShutdown());
              json(response, 200, { id }); return;
            }
            if (exact(body, ['action', 'id']) && body.action === 'cancel' && typeof body.id === 'string') {
              coordinator.cancelShutdown(body.id); json(response, 200, { ok: true }); return;
            }
            if (exact(body, ['action']) && body.action === 'force') {
              coordinator.forceShutdown(); json(response, 200, { ok: true }); return;
            }
            if (exact(body, ['action', 'id']) && body.action === 'commit' && typeof body.id === 'string') {
              coordinator.commitShutdown(body.id); json(response, 200, { ok: true }); return;
            }
            failure('invalid_request', 'Invalid shutdown request.');
            return;
          }
          case '/companion/diagnostics':
            if (!auth.native) failure('unauthorized', 'Native diagnostics capability required.', 403);
            if (!exact(body, ['events']) || !Array.isArray(body.events) || body.events.length > 64) failure('invalid_request', 'Invalid diagnostic packet.');
            electronDiagnostics = electronEvents();
            for (const input of body.events) {
              // The event store sanitizes before persistence. Only authenticated
              // native wrappers may submit; never accept filenames or raw logs.
              const event = sanitizeDiagnosticEvent(input);
              if (event?.component === 'electron') electronDiagnostics.record(event);
            }
            supportCache = null;
            json(response, 200, { ok: true }); return;
          case '/companion/session':
            if (!exact(body, ['token']) || !equal(body.token, controlKey)) failure('unauthorized', 'Open from the companion menu.', 401);
            json(response, 200, { ok: true }, { 'Set-Cookie': `${cookieName}=${cookieToken}; HttpOnly; SameSite=Strict; Path=/` }); return;
          case '/companion/register':
            if (!exact(body, ['tabId','generation'])) failure('invalid_request', 'Invalid tab registration.');
            coordinator.register(body.tabId, body.generation); json(response, 200, state()); return;
          case '/companion/poll':
            if (!exact(body, ['tabId','generation'])) failure('invalid_request', 'Invalid tab poll.');
            coordinator.poll(body.tabId, body.generation); json(response, 200, state()); return;
          case '/companion/unregister':
            if (!exact(body, ['tabId','generation'])) failure('invalid_request', 'Invalid tab registration.');
            coordinator.unregister(body.tabId, body.generation); json(response, 200, { ok: true }); return;
          case '/companion/ack':
            if (!exact(body, ['tabId','switchId','ok','blocker'])) failure('invalid_request', 'Invalid save acknowledgement.');
            coordinator.acknowledge(body.tabId, body.switchId, body.ok, body.blocker); json(response, 200, { ok: true }); return;
          case '/companion/switch':
            if (!exact(body, ['id'])) failure('invalid_request', 'Invalid switch request.');
            json(response, 200, await switchTo(body.id)); return;
          case '/companion/profiles': {
            if (!exact(body, ['profile','revision']) || !object(body.profile)) failure('invalid_request', 'Invalid connection request.');
            await change(async () => {
              const current = active(); const input = body.profile;
              const changesActiveTarget = current && input.id === current.id && (input.kind !== current.kind || input.root !== current.root || input.url !== current.url
                || input.key !== undefined);
              if (changesActiveTarget) {
                // Key repair on the only/offline profile uses exactly the same save
                // barrier as selecting another brain. A replaced key can carry another
                // role, so open tabs restart in a new generation.
                await coordinator.switch(input.id, async () => {
                  await healthPending; await targetTail;
                  await store.save(input, body.revision);
                  health = 'offline'; healthAt = 0; access = null; accessFor = null;
                  try { await stopLocal(); } catch {}
                });
                void extensions.scopeChanged();
              } else await store.save(input, body.revision);
            });
            json(response, 200, state()); return;
          }
          case '/companion/remove':
            if (!exact(body, ['id','revision'])) failure('invalid_request', 'Invalid remove request.');
            await change(() => store.remove(body.id, body.revision)); json(response, 200, state()); return;
          case '/companion/test': {
            if (!exact(body, ['id'])) failure('invalid_request', 'Invalid test request.');
            if (coordinator.pending || mutation) failure('switch_busy', 'Wait for the connection change to finish.', 409);
            const profile = store.get(body.id); if (!profile) failure('not_found', 'Connection not found.', 404);
            // Pin the selected engine while test runs; inactive remotes do not change it.
            const finish = coordinator.enter(coordinator.generation, null, true);
            try { json(response, 200, await probeProfile(profile)); } finally { finish(); }
            return;
          }
          case '/companion/select-folder':
            if (!exact(body, [])) failure('invalid_request', 'Invalid folder request.');
            json(response, 200, { path: await credentials.selectFolder() }); return;
          default: failure('not_found', 'Unknown companion action.', 404);
        }
      }
      const policy = allowedMemoryRoute(request.method, url.pathname);
      if (!policy) failure('not_found', 'Unsupported companion memory operation.', 404);
      const generation = Number(request.headers['x-companion-generation']);
      const finish = coordinator.enter(generation, request.headers['x-companion-tab'], auth.native);
      try {
        const profile = active();
        if (policy.remoteOnly && profile?.kind !== 'remote') failure('not_found', 'Claude setup requires a hosted brain.', 404);
        // Deny early when this profile's role is known to lack the capability, or cannot
        // be confirmed. Passing this check grants nothing: the request below carries the
        // credential and the server authorizes it again.
        if (policy.write || policy.capability) await requireCapability(profile, policy.capability ?? 'write');
        const body = ['POST','PUT','PATCH','DELETE'].includes(request.method) ? await bytes(request, policy.maxBody ?? MAX_BODY) : undefined;
        const headers = {};
        for (const name of ['content-type','if-match','idempotency-key']) if (request.headers[name]) headers[name] = request.headers[name];
        headers['X-JumpyBrain-Request'] = requestId;
        const packet = await targetFetch(profile, url.pathname + url.search, { method: request.method, headers, body }, url.pathname.endsWith('/index') ? indexTransportDeadline : targetTimeoutMs);
        errorCode = packet.errorCode;
        // Response payloads preserve existing protocol; only static gateway failures are generated here.
        response.writeHead(packet.status, { 'Content-Type': packet.contentType.startsWith('application/json') ? 'application/json; charset=utf-8' : 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(packet.retryAfter ? { 'Retry-After': packet.retryAfter } : {}) });
        response.end(packet.body);
      } finally { finish(); }
    } catch (error) {
      // Runtime attributes factory failures, retaining trusted transport errors as causes.
      // Unwrap only this adapter's own error class, never arbitrary extension status fields.
      const seen = new Set();
      for (let cause = error; cause && !seen.has(cause) && seen.size < 8; cause = cause.cause) {
        if (cause instanceof ControlError) { error = cause; break; }
        seen.add(cause);
      }
      errorCode = diagnosticCode(error?.code);
      const extensionError = error?.name === 'ExtensionPackageError';
      const known = error instanceof ControlError || error?.name === 'ConnectionError';
      const extensionCode = ['extension_permission_denied', 'extension_stale'].includes(error?.code) ? error.code : 'extension_failed';
      const status = error instanceof ControlError ? error.status : extensionError ? (extensionCode === 'extension_permission_denied' ? 403 : extensionCode === 'extension_stale' ? 409 : 400) : error?.code === 'REVISION_CONFLICT' ? 409 : known ? 400 : 500;
      json(response, status, error instanceof ControlError && error.packet ? error.packet : { error: { code: known ? error.code : extensionError ? extensionCode : 'companion_failed', message: known ? error.message : extensionError ? 'Extension operation failed. Check the installed package or reload extensions.' : 'Companion operation failed.' } });
    } finally {
      if (url.pathname !== '/health' && !standalonePages.has(url.pathname) && !['/', '/graph', '/settings', '/favicon.svg', '/companion/diagnostics'].includes(url.pathname) && !isDrawingStaticPath(url.pathname)) diagnostics.record({
        operation: diagnosticOperation(url.pathname, request.method), request: requestId, status: response.statusCode,
        durationMs: performance.now() - started, outcome: response.statusCode >= 400 ? 'failed' : 'ok',
        severity: response.statusCode >= 400 ? 'warn' : 'info', code: errorCode === 'none' ? statusCode(response.statusCode) : errorCode,
      });
    }
  };
  const server = http.createServer((request, response) => {
    const operation = handler(request, response).catch(() => { response.destroy(); });
    requests.add(operation); void operation.finally(() => requests.delete(operation));
  });
  live = attachCompanionLive({server, authenticate, coordinator, active, destination: resolveDestination, destinationCurrent, invalidateDestination, origin: () => origin, roleCapabilities,
    report: ({ method, code, durationMs }) => { if (!liveDiagnosticVolatile(method)) diagnostics.record({ operation: liveDiagnosticOperation(method), code: diagnosticCode(code), durationMs, severity: 'warn', outcome: 'failed' }); }});
  // Every known local brain, not only the open one: a brain nobody opens has no server to expire its logs.
  const retention = readinessOnly ? null : startLogRetention(async () => {
    await expireAppLogs(directory);
    for (const profile of store.snapshot().profiles) if (profile.kind === 'local') await expireMemoryLogs(profile.root);
  });
  server.requestTimeout = 30000; server.headersTimeout = 15000;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
  } catch (error) { await extensions.dispose(); throw error; }
  origin = `http://127.0.0.1:${server.address().port}`; cookieName = 'jumpybrain_companion_' + server.address().port;
  // A private pointer lets local CLI management find this exact support-directory host.
  // The native control capability remains in api-key; never publish it here.
  const controlFile = path.join(directory, 'extensions-control.json');
  const controlIdentity = randomBytes(16).toString('hex');
  const controlPacket = JSON.stringify({ version: 1, directory, origin, pid: process.pid, identity: controlIdentity });
  const controlTemporary = controlFile + '.' + controlIdentity;
  try {
    await writeFile(controlTemporary, controlPacket, { mode: 0o600, flag: 'wx' });
    await rename(controlTemporary, controlFile);
  } catch (error) {
    await unlink(controlTemporary).catch(() => {});
    server.closeAllConnections(); server.close(); await extensions.dispose(); throw error;
  }
  void extensions.scopeChanged();
  return { url: origin, server, store, coordinator, state, diagnostics,
    close: async () => {
      stopping = true; coordinator.close(); extensions.cancel(); await live.close();
      for (const controller of controllers) controller.abort();
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections(); // Also abort incomplete request-body receipt before draining handlers.
      await Promise.allSettled([...requests]);
      await extensions.dispose();
      await healthPending; await targetTail; await stopLocal(); await retention?.stop();
      server.closeAllConnections(); await closed;
      try { if (await readFile(controlFile, 'utf8') === controlPacket) await unlink(controlFile); } catch {}
      diagnostics.record({ operation: 'shutdown', severity: 'info', outcome: 'ok', code: 'none' });
      await diagnostics.flush();
    } };
}

// Node resolves entrypoint symlinks (notably macOS /var -> /private/var).
const entryPath = process.argv[1] ? await realpath(process.argv[1]).catch(() => path.resolve(process.argv[1])) : null;
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  const [runtimeRoot, directory, initialRoot, port] = process.argv.slice(2);
  const native = nativeCredentials();
  const credentials = await appCredentials(runtimeRoot, native);
  const parentPID = process.ppid;
  let gateway;
  const stop = async () => {
    clearInterval(watchdog); credentials.expectClose();
    await gateway?.close(); credentials.close(); process.exit(0);
  };
  const watchdog = setInterval(() => { if (parentPID <= 1 || process.ppid !== parentPID) void stop(); }, 1000);
  watchdog.unref();
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
  try {
    gateway = await startCompanionGateway({ runtimeRoot, directory, initialRoot, port: Number(port), controlKey: process.env.JUMPYBRAIN_SERVER_API_KEYS, credentials, hostInstance: process.env.JUMPYBRAIN_DESKTOP_INSTANCE, readinessOnly: process.env.JUMPYBRAIN_READINESS_ONLY === '1' });
  } catch { process.stderr.write('Companion gateway could not start. Check private profile data and runtime installation.\n'); credentials.close(); process.exit(1); }
}
