# Backend access control

## Responsibilities

Persist separately revocable, named reader/writer/admin credentials as hashes in private operational access.json. Authenticate against freshly read state so another process's revocation takes effect. Explicit host bootstrap keys are operator capabilities; they are not inferred human identities and remain usable for administrative recovery when root/access state is unavailable. Root resolution is lazy so constructing a host does not create an unhandled filesystem rejection. Issue returns the secret once; lists and persisted state contain no raw tokens.

Roles are three fixed, named capability sets; there are no custom roles and no per-credential overrides:

| Role | Capabilities |
| --- | --- |
| `reader` | `read` |
| `writer` | `read`, `write` |
| `admin` | `read`, `write`, `manage_access` |

`ROLE_CAPABILITIES`, `roleCapabilities(role)` and `hasCapability(principal, capability)` are the single definition, used by the HTTP server for enforcement and published in `GET /capabilities`. An unknown or missing role has no capabilities. `read` covers every observational route; `write` every mutation of notes, boards, drawings, files, attention and the index; `manage_access` listing, issuing and revoking keys. Private `/_backend/` operation is outside the roles: it needs the local-owner token (`isLocalOwner`), so no admin key can use it remotely.

Serialize cooperating mutations and atomically publish fsynced private state. Malformed, unsupported, public-permission, symlinked or oversized state fails closed. A nonpersistent change observer lets hosts invalidate idle sessions; every operation still authenticates current state.

`state-files.ts` holds the shared private-state helpers (`withPrivateStateLock`, `publishPrivateState`, `privateStateDirectory`) used by the access, session and OAuth stores. An exclusive hard link publishes an already complete lock candidate, so a killed writer leaves a recoverable PID/nonce rather than an empty lock. Confirmed dead locks are recovered under a generation-specific reaper guard. An interruption inside the short reaper critical section fails closed and requires operator inspection of that generation's guard; a second writer never guesses that an uncertain live owner is dead.

## Browser sessions and invites

`sessions.ts` (`BrowserSessionStore`) persists hosted-browser sign-in in private `.jumpybrain/sessions.json` with its own lock: per session the SHA-256 of an opaque `jbs_` secret, the key ID, role, a short device label and created/last-used times; per invite only the hash of a single-use `jbi_` code, its key ID and a 7-day expiry. Raw secrets are returned once and never stored. A session authorizes nothing by itself: hosts resolve it and then call `AccessStore.authenticateId(keyId)`, which re-reads `access.json` (or matches a bootstrap/owner key), so revocation ends sessions immediately. Last use is written at most once a day (`SESSION_RENEW_MS`); a session unused for `SESSION_INACTIVITY_MS` (400 days, the cookie lifetime) ends; there is no other cap. Redeeming an invite deletes it and re-checks the key inside the same locked change. At the session limit, sessions of keys that no longer authenticate (for example revoked on the host) give way first. Writes prune inactive sessions and expired invites and are skipped when nothing changed; unknown or spent codes are refused on the read path. The store is bounded: 32 sessions per key (that key's least recently used goes first, never another key's), 4096 in all (`session_limit`), 1024 open invites. Reads reuse a parse while the file's inode/size/mtime are unchanged. Malformed, public-permission or symlinked state fails closed. `test/browser-session.test.js` covers it with an injected clock.

Owner decisions 2026-11-25: sessions last as long as browsers allow and renew on use; invite links are single-use, expire after 7 days and are tied to one personal key (one key per person, no shared multi-reader links).

Threats and answers:

- **Stolen cookie.** It carries a session, not the key: it cannot be used as a bearer key, sign-out or admin sign-out ends it server-side, and revoking the key ends it. Until then it works for up to 400 days of use, as any long-lived session would. HttpOnly keeps it from page scripts.
- **Forwarded invite link.** Whoever opens it first in a browser that is not signed in gets a session for that key (a signed-in browser never switches identity from a link); it works once and for 7 days. The admin sees the extra browser under the key and can sign it out or revoke the key. Send links privately.
- **Lost device.** An admin uses **Sign out** on that browser, **Sign out everywhere** for the key, or revokes the key.
- **Revoked key.** Every HTTP request and live-socket revalidation re-reads the key, so its sessions and sockets end at once; revoke also deletes its sessions and open invites.

## Claude OAuth grants

`oauth.ts` (`OAuthStore`) persists Claude sign-in (OAuth 2.1 for `/mcp`) in private `.jumpybrain/oauth.json` with its own lock: registered apps (public clients: ID, untrusted display name, redirect URIs), pending authorization codes (hash, app, key ID, key binding, exact redirect, PKCE S256 challenge, 5-minute expiry, use marker) and grants (key ID, key binding, app, created/last-used, hashes of the current access and refresh token and of the grant's family secret). `jboc_`, `jboa_` and `jbor_` secrets are returned once and never stored; a refresh token is `jbor_<grant id>.<family secret>.<rotating secret>`, where the family secret is random per grant, kept across rotations and stored only as a hash. The HTTP routes, discovery documents and consent page are in `../http-server/oauth.ts` and `oauth-page.ts`; the [protocol](../../../docs/shared-memory-protocol.md#claude-sign-in-oauth) lists them.

A grant authorizes nothing by itself. `resolveAccessToken` (the host registers it as a `/mcp` `BearerResolver`) checks the access token's hash and 1-hour expiry, then calls `AccessStore.authenticateIdBinding(keyId)`, which re-reads `access.json` and returns the current principal plus a binding: a hash of the key's stored hash that changes when its secret is replaced. The token works only while the key is active and its binding unchanged, and with the key's current role. Code exchange and refresh re-check the same way. OAuth tokens authenticate `/mcp` only; every other route uses keys, app sessions or the browser cookie.

Owner decisions 2026-12-21: every grant maps to one person's existing key; Admin gets no extra MCP tools. Decision for this implementation: replacing a key also disconnects its Claude apps (they must be approved again), while browser and Mac app sessions stay; a key replacement is the answer to a leaked key, and an app approved with it should not outlive it. Admin **Sign out devices** ends the key's sessions and its Claude grants. After a replacement or revoke, deleting the grants is cleanup (the binding or revocation already stopped them): the host logs a failure instead of failing the request, so the new secret is never lost. Sign-out has no other effect on Claude grants, so its deletion must succeed.

`createCode` re-reads the approving browser session (`approver`) and the key inside the OAuth lock, and `endForKey` always takes that lock: a sign-out either ends the session before the approval's locked step (refused) or removes the code after it.

Bounds: 1024 apps (registration is open; at the bound the longest-idle app without a grant or pending code gives way, an app without either is forgotten after 30 days idle, and when all are in use registration answers 503), 256 pending codes, 32 grants per key (that key's least recently used grant gives way, never another person's), 1024 grants in all (grants that no longer work go first, judged per grant against its key's current binding, then `grant_limit`, which the token endpoint answers with 503 `temporarily_unavailable`). The admin count includes only grants that still work. A grant unused for 90 days ends. Last use is written at token issuance and at most hourly while an access token is used. Reads reuse a parse while inode/size/mtime are unchanged. Malformed, public-permission, hard-linked, symlinked or oversized state fails closed; deleting the file disconnects every Claude app. `test/mcp-oauth.test.js` covers it with an injected clock.

Stored fields are bounded so the largest possible state fits the 4 MiB read limit, and no valid write can produce a file that later fails to load. Names follow one rule at registration and load (`oauthClientName`: at most 80 code points, each at most 6 bytes in JSON, a lone surrogate being `\uXXXX`). Redirect URIs: at most 4 per app, each at most 256 printable ASCII characters other than `"` and `\`, so JSON never escapes them. Worst case, measured with the store's `JSON.stringify(state, null, 2)` at every maximum (80 lone-surrogate names, all optional code fields): app 1,761 bytes, code 787, grant 1,179, so 1024 × 1,761 + 256 × 787 + 1024 × 1,179 = 3,212,032 bytes (3,212,105 with the wrapper object, 3.06 MiB) of 4,194,304. The former caps (8 URIs of 512 characters, 4096 grants) allowed about 11.1 MB.

Threats and answers:

- **Stolen access token.** Works for at most an hour and only at `/mcp`, with the key's current role; revoking the key, replacing it, admin sign-out or Disconnect on `/claude` ends it at once.
- **Stolen refresh token.** Rotation replaces it on each use, and only the grant's current refresh token works. Every refresh token names its grant and carries the grant's family secret, which integrity-protects that name (token-family identification, RFC 9700 section 4.14.2). Presenting any other issued token of that grant, however many rotations ago it was replaced, ends the whole grant: whichever of thief and Claude refreshes second ends it, and the person approves Claude again. Grant IDs are not secret (they appear on the owner's `/claude` page and in `DELETE /oauth/grants/<id>` URLs, so possibly in proxy logs), but a token whose family secret does not match is refused with `invalid_grant` and leaves the grant untouched: an outsider who knows a grant ID cannot end it, and only someone holding a token issued for that grant can trigger the reuse response. A token naming no existing grant, malformed, or in an earlier unreleased format (`jbor_<secret>` or `jbor_<grant id>.<secret>`) is refused the same way.
- **Intercepted authorization code.** Useless without the PKCE verifier; it works once, for 5 minutes, only with the exact redirect and app it was issued for. Any failed attempt spends it, and a second use ends the grant it created.
- **Malicious app registration or redirect.** Redirects are exact registered URIs (https, or http on loopback with any port). Registration is open, so authorization errors never redirect: the brain shows them on its own page. Only the signed-in person's own Allow or Cancel returns to the app. The consent page shows the untrusted name escaped, the host the browser returns to, and a warning when every redirect is on this computer (any local program can register one). Registration spam churns only idle apps and cannot evict apps in use.
- **Approval forgery (CSRF, clickjacking).** The decision is a same-origin JSON POST with the exact Origin and the SameSite=Strict session cookie; the page cannot be framed. Approving or cancelling requires being signed in, and the decision names the key ID and role the page showed: if someone else is signed in by then (another tab), the server answers 409 and the page shows consent again.
- **Token reuse at another brain or route.** Tokens are opaque and live only in this brain's state file, so another brain never accepts them; `resource`, when sent, must be this brain's `<address>/mcp`; other routes do not accept them.
- **Lost device or departed person.** Disconnect the app on `/claude`, use **Sign out devices** on `/admin`, or remove the person.

## People, invites and the Mac app (admin page)

One access entry per person: a credential with a name (or email) label and a role. Owner decisions 2026-12-15 for the hosted admin page:

- `issueOnce({name, role, requestId})` makes invite creation retry-safe: a repeated client `requestId` (stored only on the credential, never listed) returns the existing entry without a token. A removed entry is never revived: its `requestId` throws `request_used`, so a retry after someone removed the person cannot quietly restore access; a new invite uses a new ID.
- `setRole(id, role)` changes an active entry in place; `replaceToken(id)` swaps its secret (old one stops at once) while ID, role and sessions stay. Hosts refuse both on the caller's own entry or key.
- One open invite per person: `createInvite(id, {replace: true})` cancels the earlier link in the same locked change; `cancelInvites(id)`; `listInvites()` returns open invites without codes.
- Mac app handoff: `createHandoff(inviteCode)` mints a `jbh_` code (10 minutes, never past the invite, hash only, at most 256 waiting) without spending the invite. `redeemHandoff(code)` spends the invite and every handoff for it inside one locked change, re-checks the key and starts a session with `kind: "app"`. Concurrent redemption yields exactly one session. An app session secret is accepted as a bearer token by hosts; a browser session secret is not.
- `activity.ts` (`ActivityStore`) records last successful use per issued person key in private `.jumpybrain/activity.json` (bootstrap keys and the local owner are not recorded, so their requests write nothing): at most hourly per credential, bounded to 2048 entries, written on its own lock so recording use never triggers access-change observers. Recording never throws; `close()` stops recording and drains a write in progress at host shutdown. Entries used before this file existed have no observed use until their next request; the admin list falls back to session use and marks it approximate.

Session and access files written by this version remain readable by older builds (extra fields are ignored; `handoffs` is an optional array). Older builds ignore `kind`, so an app session secret is not a bearer credential there.

## Non-responsibilities

No HTTP routing, CLI parsing, per-note ACLs, canonical memory writes or verified author attribution. Local filesystem ownership remains more powerful than protocol roles. This operational state must survive index/cache rebuilds and upgrades.

## Management surfaces

The same store is reached by `jumpybrain access --root` on the host, and by admin principals through the HTTP `/access` routes used by `access --target-url`, the hosted admin page (`/admin`), the hosted browser dialog and desktop Settings. Keys never expire. Last use is the activity store's (hourly, any client); browser sessions also record their own last use (at most daily).
