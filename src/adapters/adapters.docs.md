# Adapters docs

## Responsibilities

- Group replaceable infrastructure integrations behind small barrels consumed by app/runtime composition.
- Keep adapter-specific implementation details out of core/domain modules and CLI command parsing.
- Provide stable seams for backend and host integrations such as QMD indexing/search, HTTP client/server protocol code, logging, and package metadata.

- `mcp/` is the remote MCP endpoint for Claude (`POST /mcp`): JSON-RPC, the bearer auth seam and role-based tools that call `app/server-memory/` operations. The HTTP server routes to it and lends its write queue. See [MCP adapter](mcp/mcp.docs.md).
- `backend-protocol.ts` is the private root-owner agreement shared only by CLI, app dispatch and the HTTP host. It declares positional types and admission/signal/deadline/pre-write metadata with erased core type imports. It contains no use-case implementation, authentication, retries, root selection or public API export. See [app agreement](../app/app.docs.md#private-backend-operation-agreement).

## Non-responsibilities

- Do not own canonical Markdown memory semantics or user-facing CLI command behavior.
- Do not import CLI command parsing; protocol adapters may call app/runtime seams but should not own core Markdown semantics.
- Do not make `src/core/index.ts` depend on adapter internals.
