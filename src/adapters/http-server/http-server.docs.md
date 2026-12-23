# HTTP server adapter docs

## Responsibilities

- Authenticated `POST /feedback` is a support transport, independent of canonical memory operations. `feedback-delivery.ts` bounds requests and limits concurrent/rate admission; the shared `../feedback/` adapter validates reports, forwards to one configured HTTPS relay without app credentials or redirects, and acknowledges only confirmed acceptance. The old delivery module re-exports the shared helpers for existing hosts. The standalone relay keeps AgentMail credentials server-side and fixes the recipient. See [feedback delivery](../../../docs/feedback-delivery.md). Reports are never indexed or written into a brain.

- Notes POST forwards optional untrusted `date` to app validation without string coercion or fallback. Document error mapping allowlists known domain codes; unexpected native I/O errors return generic messages so paths/content cannot escape through error text.

- Own server lifecycle, authentication, request decoding, response encoding, safe error mapping, and the content-free nonce-protected browser shell.
- Generate/validate bounded `X-JumpyBrain-Request` correlation and carry it through async request context. Mirror safe operation/status/duration/code/index-outcome facts to schema diagnostics under `.jumpybrain/logs/diagnostics`. Default persistence is bounded; a custom logger preserves the no-filesystem-write embedding contract unless an explicit store opts in. Diagnostics remain operator-only and are not exposed through the desktop browser route allowlist. Shutdown drains owned app work and performs bounded diagnostic/text-log flushing; close reports completion only after every stop and in-flight handler has settled, even when one of them fails.
- Keep routes thin: delegate memory behavior to [server-memory use cases](../../app/server-memory/server-memory.docs.md); share route literals with the HTTP client through `http-protocol.ts`.
- Authenticated `POST /memories/all/ensure-title` accepts only a safe literal `title` and an optional declared `actor` (stamped on creation only; the app sends the browser's human actor), then queues the app's complete canonical find-or-create operation alongside ordinary writes. `resolve-title` remains read-only. Ensure-title exposes minimal found/ID/created outcomes plus safe indexing guidance after actual creation, never titles, bodies or paths. Companion gateways classify ensure-title as a write so read-only profiles reject it.
- Authenticated `GET /memories/all/merge-pages` lists same-title groups (a read). `POST` accepts only `title`, `include` (at most 16 IDs), boolean `apply` and `actor`; other keys fail 400. Preview is a read; `apply: true` needs write access and runs the [page merge](../../app/page-merge/page-merge.docs.md) inside the write queue with `collaboration.beforeLegacyWrite` as its pre-write hook, so an open editor settles first or the merge fails 409 `live_edits_pending`. A completed merge notifies live sessions and the write observer; stale hashes map to 412 like other guarded updates. The root `/_backend/call` host passes the same hook to operations that declare `documentHooksAt`. The Mac gateway allowlists GET as a read and POST as a write. Notes POST also passes the hook, because a titled page draft can add to an existing page; sessions are notified when it does.
- `/mcp` is handed to the [MCP adapter](../mcp/mcp.docs.md) before the cookie/bearer auth gate: it authenticates bearer tokens only (person keys and app session secrets through the same `authenticate`, then the built-in Claude OAuth resolver, `OAuthStore.resolveAccessToken`) and answers 401 with an OAuth `resource_metadata` challenge. The host lends its write queue, collaboration pre-write/notify hooks, write/activity signals and last-use recording. `publicBaseUrl` (from `--public-base-url`) names the brain's address in that challenge.
- Claude sign-in for `/mcp` (`oauth.ts`, consent page `oauth-page.ts`): `/.well-known/oauth-*`/`openid-configuration` and `/oauth/*` are answered before the auth gate, except `/oauth/grants`, which goes through it (cookie or key, exact Origin for cookie writes, readers may disconnect their own apps). Grant state and token checks belong to [access control](../access-control/access-control.docs.md#claude-oauth-grants); routes in the [protocol](../../../docs/shared-memory-protocol.md#claude-sign-in-oauth). Revoke, key replacement and admin sign-out also end the key's grants; `/access/people` counts them per person (`claudeApps`).
- Discriminate JSON parser errors by internal class; untrusted `statusCode`/`body` fields must never become responses or logged error codes.
- Follow the [public protocol](../../../docs/shared-memory-protocol.md) for schemas, auth, CSP, compatibility, and errors; follow the [browser contract](browser.docs.md) for editor/map/companion state and verification.

- Authenticated `GET /memories/all/attention` delegates metadata selection to app/server-memory; `PATCH /memories/all/documents/:id` requires If-Match, parses strict attention intent and uses the shared write queue. Route handlers do not implement attention semantics or rewrite Markdown. See the public protocol for packets and errors.
- Authenticated `GET /memories/all/documents/:id?backlinks=1` delegates the read-only [page backlinks](../../../docs/shared-memory-protocol.md#page-backlinks) scan to app/server-memory and maps lookup errors like document reads. Companion gateways already treat document GETs as reads, so read-only profiles can list backlinks.

## Non-responsibilities

- Do not own canonical publication/frontmatter policy, app workflows, CLI parsing, or QMD internals.
- Do not run model providers.

## Companion-only browser contract

See the [owned browser contract](browser.docs.md#companion-only-browser-contract). Ordinary hosted servers do not enable companion controls.

## Index protocol boundary

See the [protocol reference](../../../docs/shared-memory-protocol.md#index-stale-state).

## Execution lifecycle

The started host owns one background index scheduler, with optional configuration or complete `autoIndex:false` opt-out. Only authenticated confirmed canonical write routes signal `onMemoryWrite`; foreground document/search routes may signal `onMemoryActivity`. Signals schedule work without granting remote clients index authority. Status includes safe host maintenance booleans; existing index timestamps/readiness describe publication. Direct server close, convenience close and listen failure stop scheduled work before runner drain. Low-level `createJumpyBrainHttpServer` retains its embedding contract and does not create its own maintenance timer. `warmSmartSearch: true` (daemon and `serve`) retains the app seam for the [warm smart-search worker](../qmd/qmd.docs.md#warm-smart-search) after listening, starts a best-effort background pre-warm and releases the worker after close drains; startup never waits for it.

See the [protocol reference](../../../docs/shared-memory-protocol.md#backend-execution-limits).

## Strict read-only retrieval

See the [protocol reference](../../../docs/shared-memory-protocol.md#creation-outcomes-and-strict-observational-reads).

## Bounded retrieval protocol

See the [protocol reference](../../../docs/shared-memory-protocol.md#post-memoriesallrecallcompact).

## Temporal retrieval protocol

See the [protocol reference](../../../docs/shared-memory-protocol.md#temporal-retrieval-options).

## Folder explorer protocol

Authenticated `GET /memories/all/files` delegates canonical metadata listing to `app/server-memory/folder-explorer.ts`, passing request cancellation and returning no-store JSON. It is read-only and does not use the write queue or signal indexing. Other methods return 405; unexpected errors return the generic `files_failed` response. See the [protocol](../../../docs/shared-memory-protocol.md#get-memoriesallfiles).

## Board protocol

Authenticated `/memories/all/drawings` and per-name routes delegate to `app/server-memory/drawings`. POST creates; PUT (scene), PATCH (rename) and DELETE require a SHA-256 If-Match and share the host write queue. PATCH also rewrites note mentions inside that queued operation, guarding each note with the collaboration hub's `beforeLegacyWrite`/`notifyCanonicalWrite` like a document write, and schedules indexing when notes changed. Only these routes accept JSON bodies up to 5 MiB; stored scenes are capped at 4 MiB. Reader credentials may list and read. `drawing-assets.ts` serves the public, content-free `/drawing-frame` page and the build-emitted `/drawing-app/*` files with a separate CSP (`script-src 'self'`, same-origin fonts, `frame-ancestors 'self'`); only files present in the build output are addressable. The shell CSP adds `frame-src 'self'` for that frame alone. `test/drawings.test.js` covers routes, limits, statics and the gateway.

Authenticated `/memories/all/boards` and per-ID/status routes delegate to `app/server-memory/boards`. POST creates; PUT/DELETE require a SHA-256 If-Match and share the host write queue. Core enforces strict schema and 64 KiB file size; unexpected I/O errors receive safe generic messages. No index mutation or desktop dependency. See [protocol](../../../docs/shared-memory-protocol.md#boards).

## Explorer mutation transport

`POST /memories/all/files/operations` is a thin authenticated decoder into `app/server-memory/folder-explorer-operations.ts`, using the existing write queue and safe document-error mapping. Folder creation accepts only `{action:"create-folder",path}`. File move/rename accepts only `{action:"move-file",id,file,destination}` with `If-Match`. Successful moves notify index maintenance; empty-folder creation does not. GET `/memories/all/files?includeFolders=1` adds visible canonical directories without changing the default packet. The companion gateway classifies file operations as writes under ordinary profile/generation/tab admission.

## Shared backend and live operations

### Selected host-policy agreement

| Operation | CLI remote policy | Hosted server | Companion |
| --- | --- | --- | --- |
| Search/recall/expand, document/board reads | Allowed on a configured read-only target | Authenticated read; observational POSTs retain read authorization | Selected target, session/Origin, tab and generation checks; no write barrier for live reads |
| Document/attention/board mutation | Configured read-only target denies before credentials/dispatch | `write` capability (writer/admin) plus domain preconditions | Refused early unless the brain's confirmed server role can write; the server authorizes again; admitted mutation drains before switching |
| Live history/recovery read | Live open/watch remain observational | Authenticated subscription/document scope | Allowed for reader keys; late old-generation reply is fenced |
| Live `resync` | Mutation command path | App/principal rules | Writer-only: sent upstream only when the role in this connection's upstream hello can write |
| Access-key list/issue/revoke | Configured read-only target denies issue/revoke | `manage_access` capability (admin) | Refused early unless the confirmed role is admin; the server authorizes again |
| List or disconnect Claude apps | No CLI command | Each person can manage their own grants, including readers | Remote profiles only. Uses the selected brain’s `/capabilities` response for MCP support and configured public address. |
| Unknown live method | No supported command | Rejected | Rejected, never treated as a permissive read |
| `/_backend/call` | Private root-owner transport only | Private local-owner token only; every issued or configured key, admin included, gets 403 | Not in browser route allowlist |

The policy owners stay separate. Existing `remote-access-policy`,
`collaboration-live`, `companion-live-gateway`, `macos-companion-gateway` and
`boards` tests exercise this matrix, including
stale generations, all-tab acknowledgments and drain. The focused contract
profile selects these suites; this table does not grant new permissions.

The host composes the collaboration hub and protocol-2 `/ws` adapter using the
same canonical publication queue as HTTP document writes. Guarded PUT/PATCH/DELETE
notify live sessions; derived QMD work retains separate admission so inference
does not hold the typing queue. Reader/writer/admin authorization applies to
every protected route. Local-owner-only `/_backend` readiness, cancellation,
local RPC, stop and sanitized diagnostics support the private owner descriptor.
These administrative endpoints never pass through the desktop browser allowlist.
Private owner calls use `../backend-protocol.ts` for canonical admission and
guarded-document preconditions, then `app/backend-rpc.ts` for use-case dispatch.
The host owns cancellation/root authority, queueing and pre-write/publication
execution; it does not maintain a second operation-name or hash-position list.
Public routes and their distinct permission/error policies are unchanged.

Hosted `/session` GET with a valid bearer credential starts an opaque server-side
browser session (`../access-control/sessions.ts`) and sets the brain-scoped
`jumpybrain_session_v3_` cookie (HttpOnly, SameSite=Strict, Secure behind HTTPS,
400 days); public `POST /session/invite` does the same for a single-use invite
code and requires the exact Origin. The auth gate resolves the cookie to a session,
then to its key's current principal; use re-issues the cookie and records last use
at most daily; a 401 leaves the cookie alone so a late reply cannot erase a newer session. The invite route refuses a browser with a live session (409) and compares the Origin scheme too. DELETE ends the session on
the server and clears the cookie. A legacy `v2` key cookie still authenticates
until it expires and is exchanged once by GET `/session`. Cookie-authenticated
mutations require exact Origin and every request revalidates authorization.
With a base path (`basePath`, from the path of `--public-base-url`; the proxy strips
it) the cookie gets `Path=<basePath>` and a name that also hashes the prefix, so
brains on one hostname keep separate sign-ins; routes themselves stay at `/`.
WS resolves the browser-session marker from the authenticated upgrade cookie
through `authenticateSession`, so a session secret is never a bearer token;
credentials never enter the socket URL. See the
[protocol](../../../docs/shared-memory-protocol.md#browser-sessions). See [collaboration](../../../docs/collaboration.md).

## Retained external versions

`document-retained-versions.ts` owns the accessible notice/dialog installed by document actions. Complete retained copies are optional history under More info → Earlier versions; a clean Saved note has no review notice or acknowledgement step. Incomplete discovery still shows a visible warning outside the disclosure. It compares a hash-verified earlier copy with a freshly read saved note using the shared bounded Added/Removed summary. Keep current note / Use earlier version are the only main choices; full copies, selection and copy tools stay under More options. Successful restoration closes the dialog. Large comparisons use individually bounded copy reads. Scope changes clear dialog text; stale comparisons and revoked/read-only credentials cannot restore.

The collaboration facade preserves a unique private draft before adopting a reviewed body/title. Storage failure leaves that draft active. Explicit restoration uses the current reviewed hash and exact revision in the serialized backend; it cannot overwrite protected frontmatter or silently rebase across a newer save. Retained files remain durable independently of browser review state. `scripts/collaboration-retained-versions-smoke.mjs` exercises the shipped shell, actual HTTP/WS credentials and raw writes.

## Participant label placement

`collaboration-labels.ts` places up to 64 peer labels independently from their caret/selection marks. It searches bounded nearby rows/columns within each clipped scroll viewport, prevents label intersections, and collapses overflow to an explicit participant count when physical space is insufficient. Source coordinates and actual caret marks never move to make room for labels. The shared participant list retains names independently of the overlay.

## Access-key routes

Admin-only `GET/POST /access` and `DELETE /access/:id` are thin decoders over `../access-control/`. POST accepts only `name` and `role` (writer default; admin allowed by owner decision 2026-11-12) and maps store validation to `invalid_credential`/`credential_limit`; other store failures use the generic handler. DELETE returns `{ revoked }`, ends that key's browser sessions and open invites, and refuses the credential authorizing the request (`cannot_revoke_current`, 409 rather than 403 so browser connection state is not reset). Admin-only `POST /access/:id/invites`, `GET /access/sessions`, `DELETE /access/sessions/:id` and `DELETE /access/:id/sessions` create invite codes and list or end browser sessions; `test/browser-session.test.js` covers them. Listing never includes secrets. `test/access-keys.test.js` covers the routes, the remote client and CLI.

The [admin page](admin.docs.md) adds admin-only `GET/POST /access/people`, `PATCH /access/:id`, `DELETE /access/:id/invites` and `POST /access/:id/key`, and public `POST /session/invite/handoff` (exact Origin) and `POST /session/app` (no Origin) for the Mac app handoff ([protocol](../../../docs/shared-memory-protocol.md#admin-page-routes-get-accesspeople-post-accesspeople-patch-accessid-post-accessidkey)). A `jbs_` bearer token authenticates only a Mac app session; the host records last use through `ActivityStore` after every successful authorization and drains it on close. `test/hosted-admin.test.js` covers the routes and stores; `scripts/hosted-admin-smoke.mjs` the pages in Chromium.
