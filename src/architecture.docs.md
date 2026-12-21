# Source architecture docs

Status: adopted as the source-module documentation convention.

## Find a subsystem

Start here for architecture and technology-stack questions, then follow the owning module docs.

Before finalizing changes, [choose tests for the affected behavior and boundary](../docs/testing.md). Module check lists are coverage inventories, not unconditional full-suite gates.

| Question | Current implementation and owning docs |
| --- | --- |
| How do live edits, presence and agent updates travel? | **WebSockets** at `/ws`, JSON RPC protocol 2. Node hosts/CLI use **`ws`**; the editor uses the browser's native `WebSocket`. [Protocol and connection lifecycle](adapters/live/live.docs.md), [shared library boundary](adapters/websocket/websocket.docs.md). |
| Where are the live clients and desktop bridge? | Editor: [collaboration-client.ts](adapters/http-server/collaboration-client.ts), composed through [the browser/editor contract](adapters/http-server/browser.docs.md). CLI: [collaborate.ts](cli/collaborate.ts). Desktop: [live-gateway.mjs](../integrations/macos-companion/live-gateway.mjs), documented in [gateway WebSockets](../integrations/macos-companion/gateway.docs.md#shared-root-owners-and-websockets). |
| Who decides whether an update is saved? | [Collaboration app](app/collaboration/collaboration.docs.md) publishes canonical Markdown; [core collaboration](core/collaboration/collaboration.docs.md) owns the pure operation model. A connected socket or presence event is not a save receipt or completion signal. |
| Where are private backend operation signatures and admission declared? | [Private agreement](app/app.docs.md#private-backend-operation-agreement): `adapters/backend-protocol.ts` holds protocol types/metadata; app binds implementations, CLI/HTTP own transport and host authority. |
| What handles ordinary requests? | [HTTP server](adapters/http-server/http-server.docs.md) and [HTTP client](adapters/http-client/http-client.docs.md); CLI commands compose explicit local/remote transports through [the CLI boundary](cli/cli.docs.md). |
| Who owns the local process and Mac app? | [Root backend](app/backend-host/backend-host.docs.md), [desktop](../integrations/electron/electron.docs.md), [gateway](../integrations/macos-companion/gateway.docs.md). Local and VPS hosts run the same memory app. |
| Who manages people on a hosted brain? | The [admin and invite pages](adapters/http-server/admin.docs.md) (`/admin`, `/invite`) over [access control](adapters/access-control/access-control.docs.md): roles, invites, last use and the Mac app handoff ([desktop invites](../integrations/electron/electron.docs.md#invites)). |
| How does Claude reach a hosted brain? | Remote **MCP** at `POST /mcp` (Streamable HTTP, stateless, JSON only, no SDK): bearer auth seam, role-based `recall`/`search`/`show`/`remember` tools over server-memory operations. [MCP adapter](adapters/mcp/mcp.docs.md); outcome in [org MCP access](../tasks/done/2026-12-21_tasks-org-mcp-access.md). |
| What handles search/indexing? | [Local memory app](app/local-memory/local-memory.docs.md) and [QMD adapter](adapters/qmd/qmd.docs.md); Markdown stays canonical. |

## Module docs convention

- Put durable, local module knowledge in a co-located `*docs.md` file inside the module directory.
- Prefer `*docs.md` files over per-module `README.md` files so package/user README files remain reserved for entry-level documentation.
- Keep each module doc short and include `## Responsibilities` and `## Non-responsibilities` sections.
- Update module docs when a boundary, dependency direction, or reusable implementation pattern changes.

## Target dependency direction

The intended source layers flow downward from entrypoints and protocols into app use cases, core domain concepts, and replaceable adapters:

```text
package entrypoint
  -> runtime/app surface

CLI boundary
  -> small executable shim plus CLI command/recipe modules
  -> app/runtime seams
  -> remote HTTP client adapter
  -> public server boundary for the opt-in `serve` bootstrap
  -> policy-free WebSocket transport for the collaboration client
  -> CLI-only formatting/target selection, doctor reporting, and usage text

server boundary
  -> app/server-memory seams over a server-local memory root
  -> HTTP server adapter for protocol/auth support
  -> host package metadata injection

runtime/app surface
  -> app use-case seams for writing, local memory index/search, and processing
  -> core canonical Markdown/memory-root/writing/retrieval-policy concepts
  -> host package metadata injection

app use cases
  -> core domain policy plus approved adapters such as QMD for local index/search and processing support
  -> server-memory status/index/search/write/idempotency/auto-index workflows for protocol adapters

core/domain
  -> backend-agnostic core submodules for canonical Markdown memory semantics,
     memory-root setup/status, provenance, pure write policy, retrieval-depth policy,
     and shared public types

adapters/infrastructure
  -> QMD, HTTP client/server protocol details, logging, package metadata,
     and other replaceable host concerns
```

Core must not import CLI, server protocol code, HTTP clients, logging/package metadata adapters, app workflows, or QMD internals. CLI command parsing should call app seams rather than QMD internals directly, and the executable `src/cli.ts` should remain a shim over `src/cli/` command modules. Server protocol code lives under `src/adapters/http-server/`, should call app/server-memory seams, and must not import CLI command parsing. Legacy compatibility source directories were removed after the layered layout stabilized; use core submodules for pure domain concepts and app submodules for workflows.

The WebSocket library boundary is `src/adapters/websocket/`. It only exposes the external `ws` library and is bundled once for CLI, live RPC and native gateway consumers. Source-layer clients may import this transport without importing `src/adapters/live/`, which owns server protocol and application integration policy. The architecture guard permits only the CLI and live adapter to import this source transport layer; it does not permit CLI imports of live server policy.

The private `adapters/backend-protocol.ts` layer permits only CLI, app and HTTP-server consumers and imports only erased core types. Core, runtime exports, the process registry and HTTP clients do not depend on it. Its separate source classification preserves those boundaries without granting general CLI access to app or adapter internals.

## Graph ownership chain

Graph behavior follows the layer direction:

```text
core canonical link extraction, normalization, lookup, and target resolution
  -> app/local-memory graph assembly (plus derived QMD semantic connections) and explicit-only local overview summaries
  -> runtime graphMemory public local API
  -> app/server-memory remote-safe graph packet
  -> HTTP server browser shell, full-page WYSIWYG Markdown editor, optional graph, and JSON protocol routes
```

Core owns link semantics but not graph presentation. App code assembles document nodes and edges, then removes local-root details for remote packets. Runtime exposes the local operation. The HTTP adapter owns query parsing, authentication, JSON responses, and the content-free browser shell at `/` and `/graph`, including framework-free search, locally bundled vanilla Lexical editing, and guarded navigation state that compose the existing search and document GET/PUT protocols. Browser editing must not move canonical Markdown, protected-frontmatter, or optimistic-concurrency policy out of core/app seams.

## Feedback ownership

`src/adapters/feedback/` owns shared support-report validation and delivery for the CLI and HTTP browser hosts. The CLI calls it without selecting a memory target; HTTP hosts retain their authentication/admission handler. No canonical memory or inbox-reading behavior enters this adapter. AgentMail credentials remain operator-side, and the existing packaged feedback-config path stays compatible.

## Boundary verification

The source guard requires every scanned file and internal edge to have an
explicit approved layer. Its scanner covers `src/**/*.ts` and literal static,
type, re-export and dynamic imports; it is not a proof for computed imports,
embedded browser scripts or native integration modules. Scanner fixtures and
unknown-layer negative controls live in `test/source-graph-contracts.test.js`
and `test/architecture-boundaries.test.js`. Native/host behavior uses focused
integration tests.

Support diagnostics use a browser-safe event schema and host persistence under `src/adapters/diagnostics/`; `src/app/diagnostics/` composes explicit bounded snapshot sources. HTTP/gateway hosts supply authenticated local scope. Core never imports diagnostics, and no public hosted raw-log transport is introduced.

Deterministic source-boundary and package-entrypoint tests enforce these directions. Pure boundary property tests use fixed `fast-check` settings from `test/property-helpers.js` in normal `npm test`; they must not spawn QMD or depend on paid/model behavior. Integration tests separately verify runtime, canonical publication, and adapter behavior.

For browser changes, follow the [HTTP adapter map](adapters/http-server/http-server.docs.md) to the [browser/editor contract](adapters/http-server/browser.docs.md). For retrieval lifecycle changes, start with [local memory](app/local-memory/local-memory.docs.md), then the [QMD adapter](adapters/qmd/qmd.docs.md); remote deadlines belong to the [HTTP client](adapters/http-client/http-client.docs.md).

## Client display preferences

`adapters/client-identity` owns the optional device-local owner display name shared by desktop setup/Settings and CLI identity setup. It is infrastructure configuration outside canonical memory and does not select roots or grant access. Core validates declared actors; live application operations keep authenticated principal/client ownership separate from display provenance.

## Mac app ownership

The unified Electron bundle owns the desktop window, menu bar, login preference, and lifecycle. An internal Swift helper owns the native folder picker; remote access keys live in the shared `~/.config/jumpybrain/.env` ([credentials](adapters/credentials/credentials.docs.md)) and a child gateway over the bundled copy of this same runtime. Closing the window keeps the service available; explicit quit uses the all-tab save barrier before stopping owned children. Parent watchdogs prevent orphan services. CLI-only installation and separately hosted servers remain independent. See [the desktop boundary](../integrations/electron/electron.docs.md).

## Executable extension ownership

`src/extensions/` is the host-independent public contract. `src/adapters/extensions/` owns local package/manifest/state/cache I/O and lazy compilation; `src/app/extensions/` owns executable activation, registration, invocation and disposal. The desktop gateway composes one host and supplies scoped operations through its existing authenticated target transport. Extension code is explicitly installed and trusted; capability declarations do not sandbox same-process Node or same-origin browser code.

CLI extension-management commands use the focused app seam and are loaded only on explicit `extensions` dispatch. Normal runtime imports, CLI memory commands and ordinary hosted servers never construct the desktop extension host. Core imports none of the extension layers. Public contract, app and adapter imports have separate architecture-test classifications, keeping the new boundary explicit rather than widening general app/core dependency rules.

The shared browser owns the action dispatcher, named contribution slots and optional nonce-protected extension UI/panel lifetimes. Its executable-extension presentation bundle is embedded only in companion shells; the ordinary editor bundle keeps its existing size gate. Native capabilities, draft protection, canonical concurrency and remote write approval remain with their existing owners. See [the author guide](../docs/extensions.md) and [extension host docs](app/extensions/extensions.docs.md).

## Drawing ownership

`core/drawings` owns `drawings/<Name>.excalidraw`: standard Excalidraw JSON, safe file access and hash-checked publication. `app/drawings` names the use cases; runtime exports the local seam and `app/server-memory/drawings` exposes it to thin authenticated HTTP routes that the Mac gateway proxies under its per-brain write approval. Drawings are workspace files beside canonical Markdown memory: no index, embedding or recall reads them, and a note mentions one as `[[Name.excalidraw]]`. The CLI `drawings list|show|update` namespace and `tree` give agents explicit discovery: local reads call the runtime directly, local saves go through the root backend's `saveDrawing`, and remote calls use the same HTTP routes.

The editor is a separate application. `drawing-frame-entry.ts` bundles Excalidraw and React into `dist/adapters/http-server/drawing-app/`, served as public content-free files with their own CSP and loaded in a same-origin frame only when a drawing opens. The frame holds no credential and makes no memory request; the shell in `drawings-view.ts` owns the live session, navigation barriers and brain scoping. Co-editing is live: [`app/drawings/live.ts`](app/drawings/drawings.docs.md) keeps one server-authoritative room per open drawing, reached through `drawing.*` methods on the existing [`/ws` channel](adapters/live/live.docs.md), and writes the canonical file back on a debounce. The framework-free note editor bundle and its size gate are unchanged. See [core](core/drawings/drawings.docs.md), [browser](adapters/http-server/browser.docs.md#drawings) and [measured footprint](../docs/build-footprint.md#2026-11-10-built-in-drawing-editor).

## Board ownership

Canonical `core/boards` owns versioned JSON organization at `boards/<UUID>.json`, safe file access and hash-checked publication. `app/boards` composes layout changes and fresh bounded Markdown status evidence; runtime exports the local seam and `app/server-memory/boards` exposes it to thin authenticated HTTP routes. CLI uses ordinary local/remote transports. The Mac renderer proxies the same routes through its selected brain and write permissions. No database, app-support store, CLI-to-native dependency or board indexing is involved.

## Shared backend ownership and collaboration

The app gateway, canonical CLI mutations and repairing retrieval join one
authenticated backend per real brain root through `app/backend-host`.
`adapters/backend-host` owns private leases, descriptors, spawning and the
foreground control proxy; `server/daemon` composes its headless lifetime.
Pure inspection, import previews and strict read-only retrieval retain their
observational engine paths. Direct library/filesystem writers are external inputs.

`core/collaboration` is a pure bounded source-operation model.
`app/collaboration` owns canonical publication, external-file settlement and
recovery; `adapters/live` owns authenticated protocol-2 WebSocket RPC. HTTP and
live mutations share one publication queue. Derived QMD work keeps independent
admission. The browser binding preserves source and unaffected editor nodes;
private drafts reconnect before publishing. Markdown remains authoritative and
collaboration history is rebuildable. Access/recovery records are unique
operational state. See [behavior and limits](../docs/collaboration.md).
