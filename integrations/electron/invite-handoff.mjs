// Mac app side of an invite: the landing page opens jumpybrain://invite?server=…&handoff=…
// with a short-lived, single-use handoff code (never the invite code or a key). After the
// user confirms, the app exchanges it at that server for an app session secret and saves the
// connection through the same setup path as a pasted key. Contract: electron.docs.md#invites.
import { activateRemoteBrain, companionControl } from './setup.mjs';

const HANDOFF = /^jbh_[A-Za-z0-9_-]{43}$/;

/** `{ server, handoff, label }` for a well-formed invite URL, otherwise null. `server` is canonical (no trailing slash). */
export function parseInviteUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\u0000- \u007f]/.test(value)) return null;
  let url, server;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'jumpybrain:' || url.hostname !== 'invite' || url.username || url.password || url.hash) return null;
  const keys = [...url.searchParams.keys()];
  if (keys.length !== 2 || !keys.includes('server') || !keys.includes('handoff')) return null;
  const handoff = url.searchParams.get('handoff'), raw = url.searchParams.get('server');
  // Dot segments are refused before URL parsing would resolve them into another path.
  if (!HANDOFF.test(handoff || '') || !raw || raw.includes('\\') || /\/\.\.?(?:[/?#]|$)/.test(raw) || /%2e/i.test(raw)) return null;
  try { server = new URL(raw); } catch { return null; }
  // Same rule as a pasted connection: HTTPS, or HTTP only on this Mac.
  if (!['https:', 'http:'].includes(server.protocol) || server.username || server.password || server.search || server.hash
    || (server.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(server.hostname))) return null;
  if (!/^(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*\/?$/.test(server.pathname)) return null;
  const canonical = server.origin + server.pathname.replace(/\/+$/, '');
  return { server: canonical, handoff, label: server.host + server.pathname.replace(/\/+$/, '') };
}

/** Exchange a handoff for an app session at its server. No Origin header: only native clients may redeem. */
export async function redeemHandoff({ server, handoff }, { fetch = globalThis.fetch, timeoutMs = 20000 } = {}) {
  let response;
  try {
    response = await fetch(server + '/session/app', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ handoff }) });
  } catch { throw new Error('Couldn’t reach that brain. Check your connection and open the invite again.'); }
  let packet = null; try { packet = await response.json(); } catch {}
  if (response.status === 410) throw new Error('This invite link no longer works. Ask for a new one.');
  if (response.status === 404) throw new Error('That brain needs a newer jumpyBrain to accept app invites. Use Continue in browser.');
  const secret = packet?.secret, principal = packet?.principal;
  if (!response.ok || typeof secret !== 'string' || !/^jbs_[A-Za-z0-9_-]{43}$/.test(secret) || typeof principal?.name !== 'string')
    throw new Error('The brain didn’t accept the invite. Open it again, or use Continue in browser.');
  return { secret, principal };
}

/**
 * Accept an invite URL: confirm, redeem, save and switch. Returns the new state, or null when
 * the user cancelled. An existing connection to the same brain is only replaced after the
 * user says so; nothing is spent before confirmation.
 */
export async function acceptInvite(value, { connection, confirm, retry = async () => false, control = companionControl, fetch, activate = activateRemoteBrain }) {
  const invite = parseInviteUrl(value);
  if (!invite) throw new Error('This invite link is incomplete. Open it again from the invite page.');
  const state = await control(connection);
  const existing = state.profiles.find(item => item.kind === 'remote' && item.url === invite.server);
  const accepted = await confirm(existing
    ? { message: 'Replace your access to “' + existing.name + '”?', detail: invite.label + '\nThis Mac will use the invited access instead.', action: 'Replace' }
    : { message: 'Add ' + invite.label + '?', detail: 'Opens this shared brain in jumpyBrain.', action: 'Add brain' });
  if (!accepted) return null;
  const { secret } = await redeemHandoff(invite, { fetch });
  // The invite is spent now: a failed switch (an editor still saving) can be retried with the same access.
  for (;;) {
    try { return await activate(connection, { url: invite.server, key: secret }, { control }); }
    catch (error) { if (!await retry(error)) throw error; }
  }
}
