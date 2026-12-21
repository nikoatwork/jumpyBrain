# Org-wide access to a shared brain from Claude via MCP

Priority: P2. Status: **done 2026-12-21** (reactivated by the owner that day; parked 2026-11-18). Planned 2026-11-17 from feedback. Implemented by subagents; the main thread orchestrated. Not released: pending in [release-next](../todo/release-next.md).

## Before this work

- The CLI was the only supported way to reach a shared brain: each member installs it and points it at the hosted server (`--target-url` plus their own access key).
- claude.ai in the browser cannot run the CLI, so it had no access until an MCP surface exists.

## Owner decisions 2026-12-21

- **Lean and modular.** A remote MCP endpoint inside the hosted server, built on the existing server-memory operations. No second engine, no new heavy dependency, no separate service.
- **Sign-in: OAuth plus key header.** A small built-in OAuth 2.1 flow lets claude.ai, Claude Desktop and Claude Code connect. The person approves Claude once while signed in to the brain (browser session or their own key). Claude Code may also send the person's existing access key as `Authorization: Bearer`. Every grant maps to one person's existing key, role and revocation.
- **Tools follow the role.** Can view: recall, search, show. Can edit: also explicit remember/write. Admin gets no extra MCP tools. Same write rules as the CLI.
- **Pages.** A separate admin page explains how to set up Claude for the brain's people. Every person also gets their own setup page. This supersedes the 2026-12-15 "no setup instructions on the page" rule for these two new pages only; `/admin` itself stays lean and links to them.

## Shared contract (agents must keep to it)

- Endpoint `POST <brain address>/mcp`, root or path-prefixed: MCP Streamable HTTP, stateless, JSON responses (no SSE stream required). `GET`/`DELETE /mcp` answer 405.
- Code: protocol and tool definitions in `src/adapters/mcp/` (with `mcp.docs.md`). Tools call `src/app/server-memory/` operations; HTTP routes stay thin. Core must not import it.
- Auth seam: one function resolves `Authorization: Bearer <token>` to the existing principal (person key, app session secret, or OAuth access token). Unauthenticated → 401 with `WWW-Authenticate: Bearer resource_metadata="<address>/.well-known/oauth-protected-resource"`.
- OAuth state lives with access control (private `.jumpybrain/` state file, hashed secrets, locked writes, bounded). Revoking a key, replacing a key, a role change or "Sign out devices" takes effect on MCP at once.
- Pages: `/admin/claude` (admins: connector URL and setup steps per Claude surface, for sending to people) and `/claude` (signed-in person: their role, what Claude can do for them, their setup steps, their connected Claude apps with Disconnect). Both are content-free HTML in the style of `admin-page.ts`.

## Goal

Everyone in an organisation can use one shared product brain from Claude (claude.ai, Claude Desktop and Claude Code) without each person installing and configuring the CLI. Keep the existing access, write-protection and privacy rules.

## Evidence

- [Nov 17 feedback](https://console.agentmail.to/dashboard/inboxes/jumpybrain%40agentmail.to?thread=30de429a-3525-4496-93b3-4f5524fae940) (diagnostics attached): "i want this product brain … to be accessible to everyone in the org via mcp in claude".
- The [Nov 17 dependency follow-up](https://console.agentmail.to/dashboard/inboxes/jumpybrain%40agentmail.to?thread=4869826a-f384-4700-999f-41dd1684c3eb) also suggests an MCP server could be worth exposing.
- Conflicts with current rules: `AGENTS.md` says the CLI is the supported interface for hosted memory and agents should not call the hosted API directly. Product guardrails avoid automatic prompt injection and prefer explicit recall. Access keys are per-user files today; claude.ai custom connectors expect a remote MCP server with OAuth or no auth.

## Relevant files

- `AGENTS.md`, `docs/product-vision.md`, `docs/cloud-shared-memory.md`, `docs/shared-memory-protocol.md`, `docs/collaboration.md` (around line 238)
- `src/adapters/http-server/` - existing hosted API and access keys
- `src/cli/` - commands an MCP tool set would mirror (recall, search, show, write)

## Tasks

- [x] 1.0 Decide the product direction (owner decisions above)
  - [x] 1.1 Surfaces: claude.ai, Claude Desktop and Claude Code through one remote endpoint.
  - [x] 1.2 Writes follow the person's role.
  - [x] 1.3 Per-person keys; OAuth grants map to them.
  - [x] 1.4 Update the CLI-only rule. `AGENTS.md` (Local / hosted boundary) and `docs/product-vision.md` (deployment paragraph and "Agent-independent") now keep the CLI as the general agent interface and allow Claude through `/mcp`. `docs/cloud-shared-memory.md` already documents the Claude connector; `docs/technical.md` had no contradicting statement.
- [x] 2.0 MCP endpoint (agent A)
  - [x] 2.1 `src/adapters/mcp/` (`protocol.ts`, `index.ts`, `mcp.docs.md`): JSON-RPC 2.0, `initialize`, `tools/list`, `tools/call`, `ping`, notifications, version negotiation, batch/malformed refusal, body limit.
  - [x] 2.2 `tools.ts`: `recall`, `search`, `show`, plus `remember` for Can edit and Admin, over server-memory operations with depth and provenance; 20,000-character result cap.
  - [x] 2.3 `POST /mcp` route and `auth.ts` bearer seam (person key, app session, OAuth access token); `GET`/`DELETE` 405; 401 with `resource_metadata`.
  - [x] 2.4 `test/mcp-http.test.js`: auth refusal, reader cannot write, size limits, path prefix.
- [x] 3.0 OAuth (agent B, after A)
  - [x] 3.1 `src/adapters/http-server/oauth.ts` and `oauth-page.ts`: protected-resource and authorization-server metadata, dynamic client registration, consent page, token endpoint (authorization code + PKCE S256, refresh rotation with authenticated token families).
  - [x] 3.2 `src/adapters/access-control/oauth.ts`: grant store bound to the key binding; revoke, replace, role change and Sign out devices cascade; list and disconnect per person.
  - [x] 3.3 `test/mcp-oauth.test.js`: PKCE, redirect URI checks, code reuse, expiry, refresh reuse, cascade.
- [x] 4.0 Pages (agent C, after A, in parallel with B)
  - [x] 4.1 `/admin/claude`, linked from `/admin` (**Connect Claude**).
  - [x] 4.2 `/claude`, linked from the invite flow and the browser app; shows role, steps and connected Claude apps with Disconnect.
  - [x] 4.3 `test/claude-setup-pages.test.js`, `scripts/claude-setup-smoke.mjs`; `admin.docs.md`, `shared-memory-protocol.md`, `docs/cloud-shared-memory.md`, `docs/testing.md` updated.
- [x] 5.0 Verify and finalize
  - [x] 5.0a Package budget raised once (owner-approved): packed 3,450,000 B, unpacked 9,500,000 B, runtime 7,860,000 B, 816 files; measurements in [build footprint](../../docs/build-footprint.md).
  - [x] 5.1 Independent review loop, 4 rounds, approved.
  - [x] 5.2 Real Claude Code client against a disposable brain (see Verification).
  - [x] 5.3 [Email index](../feedback.md) rows updated, pending release note added, finalized under [task workflow](../../docs/task-workflow.md).

## Outcome

- **Endpoint and tools.** `POST <address>/mcp`, stateless MCP Streamable HTTP with JSON responses, hand-rolled with no new dependency. Tools: `recall`, `search` and `show`, plus `remember` for Can edit and Admin, built on server-memory operations; results are capped at 20,000 characters.
- **Auth.** A bearer person key or app session, or the built-in OAuth 2.1 flow: metadata, dynamic client registration, consent, PKCE S256, and refresh rotation with authenticated token families. Grants are bound to the key binding; revoking or replacing a key, a role change and Sign out devices end or update them at once.
- **Pages.** `/admin/claude` for admins (connector URL and setup steps) and `/claude` for each person (role, steps, connected Claude apps with Disconnect).
- **Package budget** raised once, owner-approved; numbers in `docs/build-footprint.md`.
- **Rules.** The CLI stays the general supported agent interface; Claude may connect through `/mcp` (`AGENTS.md`, `docs/product-vision.md`).

## Verification

Snapshot: `master` at `d8c7e026` plus this change, uncommitted, on macOS arm64.

- `npm run build`: passed.
- `npx tsc -p tsconfig.json --noEmit`: passed.
- `node --test test/mcp-http.test.js test/mcp-oauth.test.js test/claude-setup-pages.test.js test/hosted-admin.test.js test/browser-session.test.js test/architecture-boundaries.test.js test/server-http.test.js test/lexical-bundle.test.js test/package-footprint.test.js`: 82 tests, 82 passed.
- `npx --package=playwright node scripts/claude-setup-smoke.mjs`: 16 steps passed (root and `/team` prefix, no console errors, narrow layout).
- `npx --package=playwright node scripts/hosted-admin-smoke.mjs`: 27 steps passed (root and `/team` prefix).
- `git diff --check`: clean.
- Independent review loop, 4 rounds, approved.
- A real Claude Code 2.1.347 client against a disposable brain: reader and writer via the key header, read-only enforcement, a writer save, key revocation, a path-prefixed brain, the full OAuth flow via `claude mcp login`, refresh rotation, disconnect, and key revocation ending the OAuth connection.

## Remaining limits and follow-ups

- claude.ai and Claude Desktop are untested (they need a public HTTPS address). Also untested: the interactive in-session `/mcp` sign-in with a real browser consent click, a role change on a live OAuth connection, and HTTPS behind a proxy (`X-Forwarded-Proto`).
- The Mac app gateway does not serve `/admin/claude` or `/claude`.
- No rate limiting on `/oauth/register` and `/oauth/token`.
- No Client ID Metadata Documents.
- Path-prefixed brains: a first-time `claude mcp login` fails unless the client has connected once or the proxy forwards root `/.well-known/*`.
- Two concurrent refreshes with the same token end the grant (an RFC 9700 reuse-detection trade-off).
- Grant records from pre-commit dev builds lack `familyHash`; reset `oauth.json` on such dev deployments. Never released, so no migration (review nit P2, declined).
