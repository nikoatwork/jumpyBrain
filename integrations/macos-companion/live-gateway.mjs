import { WebSocket, WebSocketServer } from '../../dist/adapters/websocket/index.js';
import { upstreamUrl } from './connections.mjs';

// Drawing cursors are volatile presence, like note presence; drawing element and image changes are writes.
const reads = new Set(['open', 'close', 'ping', 'presence', 'stream.status', 'history.read', 'recovery.read', 'drawing.open', 'drawing.close', 'drawing.files.get', 'drawing.pointer']);
// resync can reset an unsafe session/epoch when the upstream credential writes.
// A key whose server role cannot write must not reach it through this bridge.
const writes = new Set(['edit', 'undo', 'redo', 'resync', 'title', 'stream.start', 'stream.chunk', 'stream.cancel', 'stream.finish', 'drawing.update', 'drawing.files.put']);

// Mutations pin the selected brain until acknowledgement. Reads only validate
// scope: they stay on the captured upstream and cannot dirty a switch barrier.
// Credentials are substituted here, never exposed to the renderer or URL.
// The role in the upstream hello is the server's answer for this connection's
// credential; the server closes the socket if that key is revoked or downgraded.
// The bridge passes it through unchanged and refuses writes unless that role is
// known to include write. This only ever denies: the server authorizes each RPC.
// `report` receives failed requests as method, static code and duration, never content.
export function attachCompanionLive({server, authenticate, coordinator, active, destination, destinationCurrent = () => true, invalidateDestination = () => {}, origin, roleCapabilities = () => [], report = () => {}}) {
  const sockets = new Set(), destinations = new Map();
  const wss = new WebSocketServer({noServer: true, maxPayload: 3 * 1024 * 1024, perMessageDeflate: false});
  server.on('upgrade', (request, socket, head) => {
    try {
      if (sockets.size >= 64 || request.url !== '/ws' || request.headers.origin !== origin()) throw new Error();
      authenticate(request, '/ws');
      wss.handleUpgrade(request, socket, head, client => wss.emit('connection', client));
    } catch { report({method: 'hello', code: 'rejected'}); socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); }
  });
  wss.on('connection', client => {
    sockets.add(client);
    let upstream, context, profile, dest, connected = false, authenticating = false, canWrite = false;
    const pending = new Map();
    const helloTimer = setTimeout(() => client.close(1008, 'Authenticate first'), 5000);
    const send = packet => { if (client.readyState === WebSocket.OPEN) {if (client.bufferedAmount > 6 * 1024 * 1024) client.close(1009, 'Resynchronize'); else client.send(JSON.stringify(packet));} };
    const reject = (id, code, message, method) => {report({method, code}); send({id, ok: false, error: {code, message}});};
    const release = id => {const entry = pending.get(id); if (entry) {pending.delete(id); entry.done();} if (client.readyState !== WebSocket.OPEN && !pending.size) upstream?.close();};
    const releaseReads = () => {for (const [id,entry] of pending) if (!entry.write) release(id);};
    // One entry for the connection and one for each change whose result is now unknown.
    const reportLost = () => {report({method: 'hello', code: 'offline'}); for (const entry of pending.values()) if (entry.write) report({method: entry.method, code: 'unconfirmed', durationMs: performance.now() - entry.started});};
    const admit = (id,write,method) => {const done = coordinator.enter(context.generation, context.tabId); if (!write) done(); pending.set(id, {write, method, started: performance.now(), done:write ? done : () => {}});};
    const transition = coordinator.onTransition(() => { if (context && (context.generation !== coordinator.generation || coordinator.closing)) client.close(1008, 'Brain session changed'); });
    const check = setInterval(() => { if (context && context.generation !== coordinator.generation) client.close(1008, 'Brain session changed'); }, 250); check.unref?.();
    client.on('message', async raw => {
      let packet;
      try {
        packet = JSON.parse(raw.toString());
        if (!packet || typeof packet.id !== 'string' || packet.id.length > 128 || typeof packet.method !== 'string' || !packet.params || typeof packet.params !== 'object' || Array.isArray(packet.params)) throw new Error();
        if (!connected) {
          if (authenticating || packet.method !== 'hello' || packet.params.protocol !== 2 || packet.params.token !== 'companion-session') throw new Error();
          authenticating = true;
          context = {generation: packet.params.generation, tabId: packet.params.tabId};
          admit(packet.id, false, 'hello'); profile = active();
          dest = await destination(profile);
          if (client.readyState !== WebSocket.OPEN) {release(packet.id); return;}
          destinations.set(client, dest);
          if (!destinationCurrent(dest)) throw new Error();
          const recheck = coordinator.enter(context.generation, context.tabId); recheck();
          const endpoint = upstreamUrl(dest.url, '/ws'); endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
          upstream = new WebSocket(endpoint, {origin: new URL(dest.url).origin, maxPayload: 3 * 1024 * 1024, perMessageDeflate: false, handshakeTimeout: 10000, followRedirects: false});
          upstream.on('message', raw => {
            let response; try { response = JSON.parse(raw.toString()); } catch {upstream.close(); return;}
            if (response.id === packet.id) {connected = response.ok === true; clearTimeout(helloTimer); canWrite = connected && roleCapabilities(response.result?.principal?.role).includes('write');}
            const asked = response.ok === false && pending.get(response.id);
            if (asked) report({method: asked.method, code: response.error?.code, durationMs: performance.now() - asked.started});
            if (context.generation === coordinator.generation && destinationCurrent(dest)) send(response);
            if (response.id) release(response.id);
          });
          // An interrupted upstream with dispatched writes has an uncertain
          // outcome. Keep its admissions fenced; a switch must fail visibly.
          upstream.on('close', () => {if (client.readyState === WebSocket.OPEN) {reportLost(); invalidateDestination(dest);}releaseReads();client.close(1011, pending.size ? 'Unconfirmed write; reopen the app' : 'Backend disconnected');});
          upstream.on('error', () => {if (client.readyState === WebSocket.OPEN) {reportLost(); invalidateDestination(dest);}releaseReads();client.close(1011, 'Backend unavailable');});
          upstream.once('open', () => upstream.send(JSON.stringify({...packet, params: {token: dest.key, protocol: 2}})));
          return;
        }
        if (!destinationCurrent(dest)) {client.close(1012, 'Backend changed; resynchronize'); return;}
        if (packet.method === 'hello' || pending.has(packet.id) || pending.size >= 64) throw new Error();
        if (!reads.has(packet.method) && !writes.has(packet.method)) {reject(packet.id, 'unknown_method', 'Unsupported live operation.', packet.method); return;}
        const write = writes.has(packet.method);
        if (write && !canWrite) {reject(packet.id, 'read_only', 'Your access key for this brain cannot make changes. Review access in Settings.', packet.method); return;}
        admit(packet.id, write, packet.method);
        if (upstream.readyState !== WebSocket.OPEN || upstream.bufferedAmount > 6 * 1024 * 1024) {release(packet.id); client.close(1013, 'Resynchronize'); return;}
        upstream.send(JSON.stringify(packet));
      } catch (error) {
        if (packet?.id && pending.get(packet.id)?.write === false) release(packet.id);
        if (packet?.id) reject(packet.id, error.code || 'invalid_request', error.code ? error.message : 'Invalid live request.', packet.method);
        else client.close(1008, 'Invalid live request');
      }
    });
    client.on('close', () => {clearTimeout(helloTimer); clearInterval(check); transition(); sockets.delete(client); destinations.delete(client); releaseReads(); if (!pending.size) upstream?.close();});
    client.on('error', () => client.close());
  });
  return {retireDestination: dest => { for (const [client, captured] of destinations) if (captured === dest) client.close(1012, 'Backend changed; resynchronize'); }, close: async () => {for (const socket of sockets) socket.terminate(); wss.close();}};
}
