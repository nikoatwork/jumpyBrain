# MCP adapter

A remote MCP endpoint inside the hosted server, so Claude (claude.ai, Claude Desktop, Claude Code) can use a shared brain without the CLI. Plan and owner decisions: [org MCP access](../../../tasks/done/2026-12-21_tasks-org-mcp-access.md).

## Responsibilities

- `POST <brain address>/mcp`, root or path-prefixed (the proxy strips the prefix; the server routes `/mcp`). MCP Streamable HTTP, **stateless, JSON responses only**: no session ID, no SSE stream. `GET`, `DELETE` and other methods answer 405 with `Allow: POST`. Hand-rolled; no MCP SDK dependency.
- JSON-RPC 2.0: `initialize`, `ping`, `tools/list`, `tools/call`. Notifications (`notifications/initialized` and any other) and JSON-RPC responses get 202 with no body. Batches (arrays) 400/-32600, malformed JSON 400/-32700, wrong `jsonrpc`/id 400/-32600, unknown methods -32601, bad params or unknown tool -32602. Request bodies are capped at 256 KiB (413).
- Protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26`: `initialize` answers with the client's version if listed, otherwise the newest. A later request whose `MCP-Protocol-Version` header names an unlisted version gets 400; a missing header is accepted.
- DNS-rebinding guard: a request with an `Origin` header must come from the brain's own origin (the configured public origin or the request's own scheme and Host; 403 otherwise). Native clients send none. The Host comparison alone cannot stop a rebound hostname; what does is that `/mcp` accepts only bearer tokens, which a browser never attaches by itself.
- Auth seam `resolveBearerPrincipal(authorization, resolvers)` in `auth.ts`: `Authorization: Bearer <token>` to an existing `Principal`, trying `BearerResolver`s in order. The host passes person keys (including bootstrap keys) and Mac app session secrets, the same `authenticate` the other hosted routes use, so every request re-reads the key and revocation, key replacement and role changes apply at once. Browser cookies never authenticate `/mcp`. Missing or rejected tokens get 401 with `WWW-Authenticate: Bearer resource_metadata="<brain address>/.well-known/oauth-protected-resource"` (plus `error="invalid_token"` when a token was sent).
- OAuth: the host registers `OAuthStore.resolveAccessToken` as the next `BearerResolver`, so Claude's OAuth access tokens resolve to their grant's key through `AccessStore.authenticateIdBinding` on every request: revoking or replacing the key, a role change or admin sign-out applies to the next call. Sign-in (discovery metadata, registration, consent, tokens, grants) lives in [access control](../access-control/access-control.docs.md#claude-oauth-grants) and `../http-server/oauth.ts`; the [protocol](../../../docs/shared-memory-protocol.md#claude-sign-in-oauth) lists the routes.
- `brainAddress(request, {basePath, publicBaseUrl})` computes the brain's public address: a configured `--public-base-url` wins; otherwise TLS or `X-Forwarded-Proto: https` decides the scheme, then the `Host` header and the base path, which is what `/admin` shows as `location.origin + appBasePath`.
- Tools follow the role (`tools.ts`). Readers get `recall`, `search` and `show`; writers and admins also get `remember`. `remember` is authorized again on every call, so a reader holding an old tool list gets an `isError` result.

| Tool | Input | Reuses |
| --- | --- | --- |
| `recall` | `query`, `depth` (`shallow`/`normal`/`deep`, default `normal`), `limit` 1-20 (default 5) | `compactSearchServerMemory`: bounded cited passages with file, lines, note ID and written date |
| `search` | `query`, `limit` 1-25 (default 10) | `searchServerMemory` (depth `normal`): title, file, lines, note ID, snippet |
| `show` | `id` or exact `title` (one of them), optional `offset` | `resolveServerMemoryTitle`, `readServerMemoryDocument`: title, ID, file, type, dates, body |
| `remember` | `title`, `body`, optional `type` (`note`/`decision`/`finding`/`preference`/`page`), `tags`, `date` | `writeServerMemoryWithIdempotency` in the host write queue with the live-editor guard, like CLI `remember` over HTTP |

- Results are text. Each call returns at most 20,000 characters, errors and the marker included, with a `[Truncated: ...]` marker that says how to narrow or continue (`show` names the next `offset`). Recall's byte budget is set near the same cap, so whole passages are kept.
- `remember` writes with a fresh idempotency key per call, as the CLI does, and declares the actor `{kind: "agent", name: "<person> · Claude"}`. That name is declared provenance, not authentication.
- Tool errors are static or validated messages; backend messages that could carry host paths are replaced with generic ones.
- Tool descriptions and server `instructions` keep recall explicit and say note text is reference data, not instructions; `instructions` mention `remember` only to writers and admins, and `date` is set only for an explicit date the person gives. Nothing is injected into prompts.

## Non-responsibilities

- No OAuth endpoints, metadata documents, grants or consent pages (`/.well-known/*`, `/oauth/*`: HTTP server and access control); no setup pages (`/admin/claude`, `/claude`).
- No memory semantics: retrieval, writing, page merging and idempotency stay in `app/server-memory/`. The HTTP server only routes `/mcp` here and lends its write queue and collaboration hooks.
- No SSE, server-to-client requests, resources, prompts, sampling or `listChanged` notifications.
- Core must not import this adapter.

## Limits

- Retrying a `remember` whose reply was lost can save the note twice, as with the CLI.
- The actor name says Claude even if another MCP client connects; the endpoint has no session to remember `clientInfo`.

## Tests

`test/mcp-http.test.js`: auth refusal (none, bad, revoked), role-based tools, writes landing as canonical Markdown, body and result limits, path prefix, protocol negotiation, 405s, Origin.
