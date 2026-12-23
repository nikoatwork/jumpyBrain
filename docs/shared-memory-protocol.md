# Shared-memory protocol and implementation reference

For operator setup, start with the [shared-memory quickstart](cloud-shared-memory.md). This document is the implementer reference for storage layout, HTTP routes, response shapes, idempotency, graph transport, errors, and V1 constraints.

Cloud/shared memory keeps the normal jumpyBrain model: Markdown files are canonical, and indexes/support state are rebuildable. The remote server is a small self-hostable HTTP process over one server-local memory root.

V1 is intentionally single-namespace: every remote request addresses `/memories/all/...`.

Remote create endpoints are append-only. Remote document read/update endpoints provide the optimistic-concurrency edit contract for ID-addressed canonical Markdown documents while keeping server filesystem paths private.

## Server command and configuration

The server command is:

```bash
JUMPYBRAIN_SERVER_API_KEYS=<private-host-secret> \
  jumpybrain serve --root /srv/jumpybrain/memory --host 127.0.0.1 --port 3787
```

Equivalent env vars:

```bash
JUMPYBRAIN_SERVER_ROOT=/srv/jumpybrain/memory
JUMPYBRAIN_SERVER_HOST=127.0.0.1
JUMPYBRAIN_SERVER_PORT=3787
JUMPYBRAIN_SERVER_API_KEYS=key-one,key-two
JUMPYBRAIN_PUBLIC_BASE_URL=https://memory.example.com # optional; a path such as /product serves the brain under that prefix
JUMPYBRAIN_QMD_BIN=/path/to/qmd                     # optional
```

When `JUMPYBRAIN_PUBLIC_BASE_URL` (or `--public-base-url`) has a path, the reverse proxy strips that prefix and the server keeps its routes at `/`. The server uses the prefix only for the browser UI's URLs and the session cookie `Path`; see [one hostname, one path per brain](vps-deploy.md#one-hostname-one-path-per-brain).

Server startup should fail if the memory root is missing or incompatible. Use an explicit one-time flag to create it:

```bash
jumpybrain serve --root /srv/jumpybrain/memory --init
```

Do not auto-initialize a server root without `--init`.

## Client target and API key

Remote CLI selection is URL-only in V1:

```bash
JUMPYBRAIN_API_KEY=client-key \
  jumpybrain recall --target-url https://memory.example.com --topic "release planning"
```

`--target-url` and `--remote-url` are equivalent. Do not store API keys in committed `jumpybrain.json` files.

An installer-created CLI may mark selected remote origins read-only in device-local `cli-config.json`. For a match, retrieval remains available while all canonical and derived-index mutations are rejected before credentials, input files, or HTTP requests are touched. The read allowlist includes compact recall/search and `expand`, including `run memory:expand`. Direct commands and `run memory:*` recipes share the same classifier.

This policy is advisory accidental-write protection, not server authorization. A user can bypass it by changing local config, using a different CLI, or calling HTTP directly. Enforce actual access control at the server/proxy layer. Policy identity is the normalized HTTP(S) origin because V1 routes use absolute `/memories/all/...` paths; paths, queries, fragments, default ports, and trailing slashes collapse to the origin, while DNS aliases, redirects, alternate proxy origins, and non-default ports remain distinct.

## Auth

Authenticated endpoints use:

```http
Authorization: Bearer <api-key>
```

`GET /health` is unauthenticated and must not expose memory content or server filesystem paths. All `/memories/all/...` endpoints require auth.

### For agents calling HTTP directly

Prefer the CLI: `jumpybrain <command> --target-url <origin>` sends the right header, resolves the key (`JUMPYBRAIN_API_KEY`, then `~/.config/jumpybrain/.env`) and explains rejections. `jumpybrain status --target-url <origin>` shows which key it uses without printing it. Notes, drawings and boards each have CLI commands (`show`/`update`, `drawings`, `board`), and `jumpybrain diff` compares a local brain with a server.

If you must call a route yourself:

- Send the key only as `Authorization: Bearer <key>`. `X-API-Key`, `Api-Key` and query parameters are not accepted and return `401 auth_required`, whose message names the header. A wrong key returns `401 invalid_api_key`; a reader key on a write route returns `403 read_only`.
- The Mac app's local address (`http://127.0.0.1:<port>`) is a private control surface for the app, not this API. Use the server's own origin.
- Main routes: `GET /memories/all/status`; `GET /memories/all/files?hashes=true` (every note with its ID, path, content hash and dates); `GET|PUT /memories/all/documents/<mem_id>` (whole-file read; `PUT` needs `If-Match: <contentHash>`); `GET /memories/all/drawings` and `GET|PUT /memories/all/drawings/<name>` (`PUT` needs `If-Match`). Response shapes are documented below.

## Canonical disk layout

```text
remote-memory/
  jumpybrain.json
  notes/
  sessions/
  findings/
  decisions/
  preferences/
  pages/
  boards/
    <uuid>.json          # canonical organization, not derived state
  drawings/
    <Name>.excalidraw    # Excalidraw JSON workspace files; never indexed
  .jumpybrain/
    index.json           # published generation manifest
    qmd-cache/qmd/       # transactional QMD SQLite state
    qmd-config/          # derived CLI collection/model configuration
    remote/
      index-state.json
      idempotency/
        <sha256-key>.json
```

Only Markdown under canonical memory directories is memory. `.jumpybrain/remote/` is support/derived state and can be rebuilt or repaired from canonical Markdown where possible.

## Remote-created Markdown frontmatter

Remote-created files use the existing Markdown format plus a file-level `id`:

```md
---
id: "mem_550e8400-e29b-41d4-a716-446655440000"
type: "note"
title: "Example memory"
source: "jumpybrain-remote"
created_at: "2026-06-30T12:00:00.000Z"
updated_at: "2026-06-30T12:00:00.000Z"
confidence: "user-reviewed"
tags: ["example"]
---
```

Rules:

- Generate IDs with `crypto.randomUUID()` and prefix them with `mem_`.
- Include `id`, `type`, `title`, `source`, `created_at`, `updated_at`, `confidence`, and `tags`.
- Use `source: "jumpybrain-remote"` for remote-created notes and wrapups.
- Do not record author names, API-key labels, or secrets in frontmatter for V1.
- File names should be safe, human-readable, and collision-resistant, e.g. `notes/2026-06-30-example-memory-550e8400.md`.
- File creation stages and fsyncs complete bytes, then publishes with an exclusive same-directory hardlink: never expose a partial final Markdown file or overwrite an existing one. Unsupported hardlinks fail closed. Directory identities are rechecked; directory fsync is best-effort. Crashes can leave hidden staging, and external ancestor swaps remain outside this guarantee.

## Backend execution limits

Index/search/recall/compact recall share bounded async backend admission: one active operation per root, two process-wide, sixteen queued. Queue saturation/cross-process busy returns **503 `execution_overloaded`**, total deadline exhaustion **504 `execution_timeout`**, connected cancellation **499 `execution_aborted`**. Failed backend operations remain errors, not empty results; independently successful query branches may retain the existing labeled fallback. Disconnect/shutdown cancels owned work; an individual joined index caller does not cancel peers. Interrupted jobs leave readiness/remote freshness stale. No query bodies, credentials, stderr or server paths appear in these diagnostics.

Execution admission is capacity protection, not a request quota: the server enforces no requests-per-minute limit. A reverse proxy may add its own rate limit (often 429, or nginx's default 503), which never reaches jumpyBrain. Clients classify a 429 as `rate_limited`, a code-less 503 as `service_unavailable` and keep `execution_overloaded` distinct on any status, using static messages and an optional validated `Retry-After` delay; see [HTTP client admission](../src/adapters/http-client/http-client.docs.md#admission-refusals). Clients make one attempt per operation and do not retry automatically.

Deadlines are server-local configuration, not request JSON fields: search/compact 60 seconds, index 600 seconds by default; query commands additionally 30 seconds. Body/header receipt has a separate 30-second Node timeout. See [QMD execution](../src/adapters/qmd/qmd.docs.md#bounded-execution) for admission, capture caps, shutdown/process-group portability and non-preemptible input-work limits; [HTTP-client](../src/adapters/http-client/http-client.docs.md) owns the separate transport deadline.

Request disconnects (unfinished response close/body abort) propagate cancellation through app operations. Server close cancels its request scopes and shared index runner, drains handlers including disconnected sockets, waits for owned child/index work, and destroys incomplete request streams. It does not cancel unrelated local operations; disconnected sockets receive no attempted error packet.

## Creation outcomes and strict observational reads

Append-only notes/wrapups preserve old fields and add `saved:true`, canonical `id`/`file`, `indexed:false`, and `indexing.status: pending | failed` (hosted indexing is deferred). Post-save derived-index bookkeeping or replay-record persistence failure returns the saved identity with safe diagnostics and HTTP success, never a misleading creation failure. `creation_replay_failed` warns that repeating creation/reusing its key may not be safe. Canonical errors and pre-save replay lookup errors still fail; this does not make Markdown and replay storage a transaction or resolve abrupt crash/lost-response uncertainty.

Rich search/recall and compact recall accept optional boolean `readOnly`. Strict retrieval never acquires/reaps locks, initializes schema/cache, recovers publication or runs models. It uses pinned QMD lexical APIs with immutable read-only SQLite and refuses any nonempty WAL, lock, pending marker, missing/mismatched/corrupt or changed generation. This is change detection, not a snapshot. Successful warnings include `read_only_index` and semantic omission when applicable; no ordinary fallback. Safe `read_only_busy`/`read_only_changed` errors use 503, other prerequisite errors 409.

Unconstrained successful empty discovery may use at most two meaningful singleton lexical queries in spare slots of the existing eight-call budget; partial `keyword_query_relaxed` reports topic relaxation, never full-answer completeness. Strict matches/constraints/depth/root/temporal policy remain intact; token-only temporal backfill is suppressed for constrained queries.

Rich and compact results may add the advisory warning code `no_matches_try_fewer_keywords` when a completed, fresh, lexical-only search of two or more keywords returned nothing. It is an ordinary string in the existing open `retrieval.warnings` list: no new field, route or version, so compact version-1 clients and older clients accept it unchanged. It never sets `status: "partial"` by itself, and clients must not treat it as a failure or retry on it. Stale, failed, temporal, semantic and budget-omitted outcomes do not carry it.

## Index stale state

Remote writes do not synchronously update the index. After each successful remote write, mark the index stale in `.jumpybrain/remote/index-state.json`:

```json
{
  "version": 1,
  "stale": true,
  "lastWriteAt": "2026-06-30T12:00:00.000Z",
  "lastIndexedAt": "2026-06-30T11:30:00.000Z",
  "documents": 42,
  "qmdCollection": "jumpybrain"
}
```

The server auto-indexes stale remote memory every 5 minutes by default. The auto-indexer runs inside the server process, calls the same local runtime indexing code as the HTTP endpoint, and never requires a public self-call, OS cron, or Coolify scheduled job. If an auto-index attempt fails, the server keeps running and tries again on the next 5-minute tick while the state remains stale.

After either the auto-indexer or `POST /memories/all/index` succeeds, update `lastIndexedAt`, `documents`, and `qmdCollection`. Clear `stale` only if covered: writes during the run or stale local readiness keep it true. Failure never marks a generation fresh. Manual indexing remains available for immediate maintenance.

Status/index/search retain legacy `index` metadata and add safe `readiness`: `freshness` (`missing|fresh|stale|unknown`), `modes` (available `lexical`/`semantic`), `embedding` (`disabled|complete|incomplete|unknown`), and optional `lastFailure: { code, at }` (`index_failed` or `interrupted_update`). No model paths/hashes, credentials, backend stderr, or server roots are included. Status scans file/manifest stats without model inference/download; it is not a DB-integrity probe.

Search/recall also add `retrieval: { status: "complete" | "partial", warnings: string[] }`. Warnings can include `index_not_fresh`, `semantic_coverage_incomplete`, `lexical_query_failed`, or `semantic_query_failed_lexical_fallback`. Servers before the 2026-12 topic-page change could also report `dream_query_failed`; current servers never do. Intentional lexical mode is not an outage. Total ordinary-backend failure is HTTP 500 `search_failed`, not an empty `results` array; title supplements cannot conceal it. Index results add `work: { added, updated, unchanged, removed, embedded }`, with embeddings counted as chunks.

The same [local lifecycle/recovery rules](technical.md#indexing) govern remote work: persistent server-local policy, transactional reuse/rollback, pending publication recovery on next search/index, and a five-second busy PID lock rather than cross-process reader snapshots. One server process per root remains the deployment boundary.

## Idempotency

Remote create endpoints require:

```http
Idempotency-Key: <client-generated-key>
```

The browser's New note flow retains the exact request and key for retries of an unconfirmed creation within the current tab. This does not provide reload/crash recovery. Canonical creation and idempotency-receipt persistence are separate writes; a server crash between them can still permit a duplicate on retry.

The CLI generates a new key for each create-command invocation. The current CLI has no automatic retry loop. The server can deduplicate repeated delivery of that same HTTP request and key, but a separately invoked manual retry receives a new key and is not deduplicated against the first invocation. Users do not provide idempotency keys manually.

Store records under `.jumpybrain/remote/idempotency/<sha256-key>.json` without storing the raw key:

```json
{
  "version": 1,
  "keyHash": "sha256:...",
  "requestHash": "sha256:...",
  "method": "POST",
  "path": "/memories/all/notes",
  "result": {
    "id": "mem_550e8400-e29b-41d4-a716-446655440000",
    "file": "notes/2026-06-30-example-memory-550e8400.md",
    "type": "note",
    "title": "Example memory"
  },
  "createdAt": "2026-06-30T12:00:00.000Z"
}
```

Behavior:

- Missing idempotency key: `400 idempotency_key_required`.
- Same key + same effective request: return the original create result.
- Same key + different effective request: `409 idempotency_conflict`.
- A tiny in-process write mutex is enough for V1; document V1 as one Node process over one local disk root.

## HTTP API

All JSON responses use either a success object or this error shape:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "Human-readable message.",
    "details": {}
  }
}
```

### `GET /health`

Unauthenticated liveness check.

```json
{
  "ok": true,
  "service": "jumpybrain-server",
  "version": "0.1.0"
}
```

### `GET /memories/all/status`

Authenticated status for the shared memory.

```json
{
  "memory": "all",
  "canonical": "markdown",
  "initialized": true,
  "compatible": true,
  "index": {
    "stale": false,
    "lastIndexedAt": "2026-06-30T12:00:00.000Z",
    "documents": 42,
    "qmdCollection": "jumpybrain"
  }
}
```

Do not expose the server's absolute filesystem root by default.

### `POST /memories/all/index`

Authenticated incremental update of server-derived state using its persisted `jumpybrain.json` policy. Request body may be empty or `{}`; `{ "rebuild": true }` explicitly regenerates vectors/query cache in-place. `rebuild` must be boolean. All other fields, including model paths/indexing policy, are rejected with 400; configure policy on the server-local root. Rebuild is not SQLite corruption repair.

Default request:

```json
{}
```

Response:

```json
{
  "memory": "all",
  "root": "remote:all",
  "documents": 42,
  "qmdCollection": "jumpybrain",
  "index": {
    "stale": false,
    "lastIndexedAt": "2026-06-30T12:00:00.000Z",
    "documents": 42,
    "qmdCollection": "jumpybrain"
  }
}
```

### `GET /memories/all/overview`

Authenticated memory overview for CLI `tree`/`overview` rendering.

Query parameters:

- `showFiles=1` includes bounded file summaries with relative path, bucket, title, type, tags, timestamps, and indexed status.
- `limit=25` changes the file-summary limit when `showFiles` is enabled.
- `connections=1` includes explicit Markdown/wiki-link graph stats derived from canonical Markdown bodies without returning body snippets.

Response:

```json
{
  "memory": "all",
  "target": "remote",
  "root": "remote:all",
  "canonical": "markdown",
  "documents": 42,
  "buckets": [{ "bucket": "pages", "count": 3, "newest": "2026-07-04T12:00:00.000Z" }],
  "types": [{ "name": "finding", "count": 12 }],
  "tags": [{ "name": "architecture", "count": 4 }],
  "index": {
    "present": true,
    "stale": false,
    "indexedDocuments": 42,
    "qmdCollection": "jumpybrain",
    "unindexedDocuments": 0
  },
  "connections": {
    "nodes": 42,
    "edgeCount": 8,
    "markdownLinks": 3,
    "wikiLinks": 5,
    "unresolvedLinks": 1,
    "orphans": 34,
    "topHubs": [{ "file": "pages/remote-memory.md", "degree": 5 }],
    "edges": [{ "source": "pages/remote-memory.md", "target": "decisions/api.md", "kind": "wiki-link", "count": 1 }]
  },
  "drawings": { "count": 2, "skipped": 0, "names": ["Auth flow", "Roadmap"] },
  "warnings": []
}
```

`drawings` lists Excalidraw file names in `drawings/`, newest first and bounded by `limit` (default 10); it is omitted for an incompatible root. Remote overview output must never expose the server's absolute filesystem root or memory body content. Connection stats are an explicit-link graph only; they are not marketed as an embedding mesh.

### `GET /` and `GET /graph`

These unauthenticated browser entrypoints serve the same content-free, nonce-CSP-protected HTML shell. The shell contains no API key, filesystem path, note title, metadata, or body. The Node package serves HTML, CSS, and locally bundled vanilla Lexical JavaScript under the nonce; no React, CDN, separate frontend service, or asset deployment is required.

The content-free `/favicon.svg` supports public GET/HEAD with a one-day cache and remains same-origin under CSP.

`/` is the primary entrance; `/graph` and `/graph/` remain compatible map entrypoints. A note opens at `/?note=mem_<uuid>` and uses authenticated document GET/PUT with `If-Match`. API keys must never appear in query parameters or generated links. The ordinary shell prompts for a key or accepts an invite link `#invite=<code>` ([browser sessions](#browser-sessions)); local smoke fixtures may supply `#apiKey=<key>`, which is not sent to the server. Companion mode uses its separate gateway session.

Editor/save/conflict behavior, exact-title references, Ember System/Light/Dark appearance, guarded navigation, search freshness, and companion state are owned by the [browser contract](../src/adapters/http-server/browser.docs.md). Public document/title/notes endpoint schemas below remain authoritative. The resettable demo's admission, rate limits, and reseeding remain deployment concerns.

### `GET /memories/all/graph.json`

Authenticated graph data combining explicit Markdown/wiki links and strong inferred semantic connections when the local index is ready.

Query parameters:

- `focus=pages/topic.md` limits to a local graph around a file, title, or basename.
- `depth=2` controls local graph traversal depth when `focus` is set.
- `query=release`, `path=pages/`, `type=page`, and `tags=architecture,graph` filter nodes.
- Repeated `files=pages/topic.md&files=notes/source.md` selects exact root-relative files before focus/orphan filtering and the node cap. `files=` explicitly selects no nodes; omitting `files` leaves file selection unrestricted. Paths are compared against canonical graph nodes, never read as arbitrary file paths.
- Opt-in repeated `seeds=pages/topic.md&seeds=notes/source.md` selects ranked direct matches followed by their actual one-hop neighbors in either link direction. `seeds=` explicitly selects nothing. Direct matches retain supplied order and precede context; duplicates/missing paths are ignored. Nodes add `match:"direct"` or `match:"context"`. `neighborLimit=60` bounds additional context (default 60; zero disables it); expansion gives each ranked seed a turn before a hub gets another neighbor. Eligibility filters, including exact `files` when supplied, apply before expansion; unresolved targets remain noneditable virtual nodes. Shared search supplies ranked seeds without reapplying the literal metadata `query` filter.
- `edgeTypes=wiki-link,markdown-link,semantic-link` filters connection kinds. Omit it to include all kinds; selecting only explicit kinds skips semantic work.
- `includeUnresolved=0` hides virtual unresolved-link targets.
- `includeOrphans=0` hides document nodes with no visible edges.
- `limit=500` caps rendered nodes.
- `includeSnippets=0` opts into lean delivery: omit snippets and stat-only timestamp fallbacks, while keeping canonical metadata. Lean requests have ceilings of 10,000 nodes, 20,000 edges and an 11 MiB node/edge JSON budget below the companion's 16 MiB transport cap. Whole records are omitted instead of shortening meaningful fields. This bounds output graph data, not source scanning or arbitrary caller-supplied options.
- `edgeLimit=20000` optionally caps visible edges; zero returns no edges. Without lean delivery the existing default has no added edge cap.

Response nodes use root-relative file IDs for Markdown documents plus virtual `unresolved:<target>` IDs for missing link targets. Markdown/wiki edges are directed explicit links; backlinks reverse these edges. Inferred `semantic-link` edges are undirected, carry `similarity` (raw document cosine, not a probability), and never replace Markdown content. Explicit connections take precedence for the same pair. Degrees describe returned edges only; `degree` includes semantic neighbors while `inDegree`/`outDegree` remain explicit-only. `stats.semanticLinks` counts inferred edges. If selected nodes, edges or byte data exceed a response cap, optional `truncation:{nodes:boolean,edges:boolean,bytes:boolean}` and warnings disclose the omission. Seed/context budgets are view selection, never a claim that retrieval found every relevant note. Each authoritative request freshly scans canonical links; there is no persistent graph cache or filesystem snapshot guarantee. Request disconnect/shutdown cancellation propagates through canonical scanning and asynchronous link/snippet reads; synchronous parsing and OS-uninterruptible I/O remain nonpreemptible. The optional `semantic` envelope reports `state` (`ready`, `partial`, `disabled`, `stale`, `unavailable`), `comparedDocuments` and `totalDocuments`. Inferred links require fresh published embeddings and mutual top-three similarity >= 0.70. The comparison covers at most 1,000 documents (focus/seeds first, then stable paths), 8,192 chunks total, 64 complete chunks per note and 4,096 dimensions; skipped notes report partial coverage. Semantic work has a ten-second deadline, never repairs an index or runs models, and falls back to explicit links with warnings when unavailable. This is a bounded related-note view, not an exhaustive or calibrated knowledge graph.

### Graph UI smoke validation

See [browser verification](../src/adapters/http-server/browser.docs.md#browser-verification) for production editor/reference/map smokes, fixture setup, and manual rollout limits.

### `GET /memories/all/attention`

Authenticated observational discovery returns `{ memory: "all", target: "remote", root: "remote:all", notes: [...], settled: [...], total, settledTotal }`, with independently capped 100-entry active and settled lists of canonical notes containing `id`, `title`, root-relative `file`, optional valid `updatedAt`/`createdAt`, resolved `attentionAt` when dated, and `preview`: derived plain display text for sidebar rows, capped at 160 characters (empty when the note has no readable text). Selection scans fresh canonical metadata without QMD. No whole body, frontmatter value or Markdown source is returned: previews come from a bounded 16 KiB leading read of each returned note only (at most 200), cleaned by the same rule the browser uses, and held in a disposable stat-keyed cache so unchanged files are not reread. `preview` is additive: older clients ignore it, and a client must treat a missing field as an older server and read notes individually. The CLI omits it from `attention list` output. Responses use `Cache-Control: no-store`. Settled notes with `attention_settled_hash` compare the semantic revision using a bounded disposable stat-keyed digest cache (full snapshots on cache misses); changed revisions return to active without modifying Markdown. Unstable snapshot reads retain the metadata classification for one poll; disappeared files are skipped. Legacy null-only settlement has no historical content revision. Bare frontmatter `attention_at: null` puts unchanged notes into `settled`, sorted by edit/creation recency and path; future timezone-explicit timestamps exclude snoozed notes until due. Missing fields follow edit/creation recency; invalid external values conservatively follow recency. Active notes sort by effective attention time descending, then stable path; undated notes sort last. Eligibility excludes hidden paths and ambiguous IDs before limiting. Optional `nextWakeAt` is the earliest eligible future deadline across the entire scan. Optional `warnings: [{ code: "invalid_attention_at", id }]` covers displayed invalid overrides without echoing values/content. Unknown query limits do not change the cap. Other methods return 405; failures return generic 500 `attention_failed`. This is separate from Home recent activity, search and knowledge validity.

### `PATCH /memories/all/documents/:id`

Authenticated attention-only changes require `If-Match: sha256:<64 hex>` from a prior document read and exactly one intent:

- `{ "action": "settle" }` writes explicit YAML null.
- `{ "action": "snooze", "until": "2026-12-01T09:00:00.000Z" }` writes a future timezone-explicit instant normalized to UTC. Calendar rollover, timezone-free/date-only, invalid/past/equal-now timestamps and extra fields are rejected.
- `{ "action": "reactivate" }` removes the override and follows ordinary edit recency again.

Publication uses the same queue, guarded file identities and atomic replacement as content saves. Attention changes preserve body bytes, unknown metadata/comments, title and edit timestamps. Settle also records `attention_settled_hash`, a semantic digest excluding attention and contributor fields; Snooze/Bring back remove it. Saved body/title changes remove existing null settlement overrides, including when the submitted whole document retains the old null. No-op saves remain settled, snoozes survive content edits, and explicit snooze values remain editable. Success returns the complete published GET document packet (`content`, `frontmatter`, `contentHash`, identity/title/type/file and safe target fields), plus `oldContentHash`, `newContentHash`, `indexed: false`, and conservative stale `index` state. The packet describes publication directly; it does not re-read a potentially newer revision. Missing If-Match returns 428, stale/unsafe identity 412, invalid intent 422, missing ID 404 and duplicate ID 409. Unsupported media/body errors follow PUT. Stale attempts never recreate deleted notes or overwrite later content. The companion gateway admits PATCH only for an authorized writable target and live registered tab/generation, including its bounded request body and If-Match.

### `GET /memories/all/files`

Authenticated, read-only canonical metadata for the folder explorer:

```json
{"files":[{"id":"mem_12345678-1234-4234-8234-123456789abc","file":"notes/projects/architecture.md","title":"Architecture","updatedAt":"2026-11-10T09:00:00.000Z","createdAt":"2026-10-01T08:00:00.000Z"}]}
```

Every eligible Markdown file under the editor's canonical memory buckets is listed, including settled and snoozed notes. Paths are root-relative; optional titles come from frontmatter. Optional presentation-only dates support folder sorting: `createdAt` is valid declared `created_at`/legacy `createdAt` and is never inferred; `updatedAt` is valid declared `updated_at`/`updatedAt`, or file mtime only when the note declares neither date. Neither is evidence time. Older servers omit both; clients then keep name order. Missing, invalid or duplicated IDs return `id: null`, preserving the file's presence without suggesting it can be opened. Hidden paths are omitted; hidden duplicate IDs still make visible occurrences unopenable. Indexes and retrieval-only `indexRoot` do not affect the listing. No server root, body, canonical write or index update is included.

Optional `?hashes=1` adds per file `contentHash` (sha256 over the exact file bytes, as document reads report it), `bodyHash` (sha256 over the exact text after the frontmatter) and `editedAt` (declared `updated_at`, else declared creation date; never mtime). The CLI's `diff` and `migrate remote` use it; older servers omit the fields and those commands ask for an upgrade. Hashing reads every listed file.

By default directories are inferred from listed Markdown paths. Optional `?includeFolders=1` adds a `folders` array of visible canonical relative directories, including empty and attachment-only directories; hidden/technical directories and symlinks remain excluded. This endpoint has no limit or pagination: scan work and packet count grow with the corpus; the companion gateway retains its existing 16 MiB response cap. Cancellation stops request work. Fresh reads reflect external changes; discovery and subsequent document opening are not atomic. Other methods return 405; failures return a generic `files_failed` error. Responses use `Cache-Control: no-store`.

### `POST /memories/all/files/operations`

Authenticated explorer writes run through the same server write queue and companion permission/generation gates as document editing. The body accepts exactly one of the following operations:

```json
{"action":"create-folder","path":"notes/projects/New folder"}
```

```json
{"action":"move-file","id":"mem_12345678-1234-4234-8234-123456789abc","file":"notes/projects/architecture.md","destination":"notes/archive/architecture.md"}
```

```json
{"action":"copy-in","notes":[{"path":"notes/projects/architecture.md","content":"---\nid: \"mem_…\"\n---\n# Architecture\n"}]}
```

`copy-in` (used by `jumpybrain migrate remote`) writes exact copies of 1–100 notes from another brain in one request (within the 1 MiB request limit). Each needs a new visible canonical Markdown path (imported vault notes that discovery shows despite an ignored name pattern are accepted too) and frontmatter with a valid memory ID used by no note here or earlier in the batch. Missing folders inside the bucket are created. Files are published by no-clobber link, never replacing an existing path; bytes are not stamped or merged. One ID scan covers the batch. It returns `{copied, results, indexing?}` with one result per note in order: `{ok:true,id,file,contentHash}` or `{ok:false,file,code,message}` (`validation_failed` for existing/unsafe paths, `invalid_id`, `duplicate_id`); a refused note does not stop the others. Copies dirty derived indexing.

Folder creation requires an existing canonical parent and returns `{created:true,folder}` without indexing. Move/rename requires `If-Match: sha256:<64 hex>` from a current document read and the exact prior `file` path. It returns `{moved,id,file,previousFile,contentHash,indexing?}`; identical source/destination is an explicit `moved:false` no-op. Successful moves preserve bytes/identity and dirty derived indexing. Index bookkeeping failure retains `moved:true,indexing.status:failed`. Destination collisions, unsafe/hidden/non-Markdown paths and extra fields fail closed. No server roots are returned. Existing document error statuses apply (428 missing hash, 412 changed source/hash, 422 validation; unexpected I/O failures use generic 500 errors).

This endpoint manages individual Markdown files and new folders, not note titles, arbitrary attachments, folder moves or recursive deletion. Source/destination locks coordinate cooperating writers. Exclusive link/unlink publication never overwrites an existing destination; a brief duplicate-link window and a crash leaving both paths are possible. External filesystem writers can still race final checks. Filename links may need manual repair; no backlink rewrite or operation replay ledger is implied. Deletion uses the existing document preview/DELETE routes.

### `GET /memories/all/recent`

Authenticated read-only recent-note discovery scans canonical Markdown through server-memory, without consulting the search index. The response is `{ memory: "all", target: "remote", root: "remote:all", notes: [...] }`, with at most eight unique-ID notes containing `id`, `title`, root-relative `file`, and optional `updatedAt`/`createdAt` from valid update/creation metadata. Evidence `date` is not a file-activity timestamp. Each file appears once with its current metadata; no event history, editor identity, or deletion log is retained. The cap is not query-configurable; no body, frontmatter, index status, or server filesystem root is returned. Other methods return 405 after authentication; failures return generic 500 `recent_failed`. Ordering and canonical eligibility belong to the [server-memory contract](../src/app/server-memory/server-memory.docs.md).

### `POST /memories/all/search`

Authenticated search.

Request:

```json
{
  "query": "release notes",
  "limit": 10,
  "depth": "normal"
}
```

Response mirrors `SearchMemoryResult` and adds remote/index metadata:

```json
{
  "memory": "all",
  "target": "remote",
  "root": "remote:all",
  "query": "release notes",
  "depth": "normal",
  "index": { "stale": false },
  "results": [
    {
      "id": "qmd-c2VhcmNoLWhpdC1pZGVudGl0eQ",
      "score": 0.82,
      "snippet": "Release notes are stored in the canonical page.",
      "provenance": {
        "file": "pages/releases.md",
        "lineStart": 10,
        "lineEnd": 10,
        "metadata": {
          "id": "mem_550e8400-e29b-41d4-a716-446655440000",
          "title": "Release notes"
        }
      }
    }
  ]
}
```

Search runs against the real derived index across every canonical memory bucket; retrieval depth shapes ranking rather than limiting search to graph nodes or `notes/`. Indexed frontmatter enables title-only matches, while canonical Markdown enables body matches. A result's top-level `id` identifies the QMD hit and may represent a passage, so it is deliberately distinct from the canonical document ID. Document readers/editors must validate and use `provenance.metadata.id`; if that field is absent or invalid, the result is searchable evidence but cannot safely become an ID-addressed editor link.

### `POST /memories/all/recall`

Authenticated recall. `topic` and `query` are both accepted; `topic` is the normal recall wording.

Request:

```json
{
  "topic": "release planning",
  "limit": 5,
  "depth": "shallow"
}
```

Response mirrors search, with `mode: "recall"` for CLI JSON compatibility:

```json
{
  "memory": "all",
  "target": "remote",
  "root": "remote:all",
  "mode": "recall",
  "query": "release planning",
  "depth": "shallow",
  "index": { "stale": false },
  "results": []
}
```

### Temporal retrieval options

Rich `/search`, `/recall`, and `/recall/compact` accept optional `temporal: { from?, to?, referenceDate?, order? }`. Values are real ISO dates or timezone-explicit timestamps with at most three fractional-second digits (millisecond precision); `t-Nd` bounds require an explicit `referenceDate` UTC date. `order` is `relevance` (default) or `chronological`; a bound or chronological order is required. Unknown temporal keys, malformed dates/types, and empty/reversed intervals return static safe **400 `invalid_temporal`** errors before search.

An explicit temporal response includes:

```json
{
  "temporal": {
    "interval": { "basis": "evidence", "timezone": "UTC", "from": "2025-01-01T00:00:00.000Z", "toExclusive": "2025-01-09T00:00:00.000Z", "order": "chronological" },
    "coverage": { "eligibleDocuments": 12, "excludedUndated": 2, "excludedInvalid": 1, "backfillBudget": 10, "backfilledDocuments": 3, "unvisitedDocuments": 0 }
  }
}
```

Bounds resolve to a half-open UTC interval. Date-only `to` includes its entire day; timestamp `to` is exclusive. `referenceDate` is echoed when supplied; absent bounds remain absent. Evidence provenance is `{ basis: "declared" | "filename", value }` or `{ basis: "unknown", reason: "missing" | "invalid" | "synthesis" }`, never creation/mtime or inferred fact-validity. Coverage counts describe bounded manifest discovery, not matching claims or guaranteed complete answers; honor `retrieval` partial warnings and readiness.

New rich and compact clients validate returned interval fields against local `resolveTemporalQuery`, including order/reference date. A missing or mismatched scope is unsupported, with upgrade guidance and **no unfiltered fallback**, including old servers that silently ignore the request field. Compact schemas additionally reject unsolicited temporal additions and validate evidence dates against the requested interval.

### `POST /memories/all/recall/compact`

Authenticated, additive read endpoint for CLI `recall --compact` and `search --compact`. Existing `/recall`, `/search`, text, and rich JSON contracts are unchanged. Agents use the CLI, not HTTP directly.

Request fields (unknown fields, including caller-supplied roots, are rejected):

```json
{ "query": "release planning", "limit": 5, "depth": "normal", "maxBytes": 8192, "diagnostics": false }
```

`query` is required (not `topic`); optional `limit` is a positive integer, `depth` is `shallow|normal|deep`, `diagnostics` is boolean, optional boolean `readOnly` follows the strict observational contract, and optional `temporal` follows the contract above. The CLI maps recall topics to `query`; its defaults remain 5 recall results and 10 search results.

Both bounded endpoints return their version-1 packet directly, **without a remote wrapper**, using `JSON.stringify(packet) + "\n"` and `Cache-Control: no-store`. `maxBytes` is an integer **1024–65536**, default **8192**, capping actual serialized UTF-8 bytes, not tokens. The entire successful envelope, JSON escaping, diagnostics, and trailing LF count; HTTP headers and error packets do not. Compact CLI stdout uses the same framing even without `--json`, with no banners.

Compact packet fields:

| Field | Contract |
| --- | --- |
| `version`, `kind` | `1`, `"recall"` for both compact recall and search. |
| `query`, `depth`, `maxBytes` | Effective request and byte cap. |
| `scope`, `partial` | `"selected_passages"`, `true`: never a complete-document/answer assertion. |
| `readiness`, `retrieval` | Safe readiness and retrieval status/warnings, as above. |
| `temporal` | Only for an explicit temporal request: resolved `interval` and `coverage` above. |
| `passages` | Ordered selected evidence units; oversized units are skipped, not shortened by the packer. |
| `omitted` | `{ results, passages }`: candidate-relative omissions, including upstream passage omissions, not unseen corpus coverage. |
| `diagnostics` | Opt-in `{ candidateResults, candidatePassages, budgetOmittedPassages }`; consumes the same budget. |

Each passage contains:

- `filePath`, `pathBasis: "canonical_root" | "index_root"`, inclusive 1-based `startLine`/`endLine`, `text`, `scope: "excerpt"`, and `partial: true`. Paths are relative to the stated basis, never server absolute roots.
- `date: { basis: "written", value, field: "created_at" | "createdAt" }` from valid creation metadata, otherwise `{ basis: "unknown" }`. This written date never falls back to evidence-date, filename, or mtime.
- Only for an explicit temporal request: `evidenceDate` as above and optional `relationships: { conflicts_with?: string | string[], supersedes?: string | string[] }`. Preserve source declarations verbatim; never infer or resolve relations. Temporal candidate verification omits changed frontmatter/body-start coordinates and incomplete headers (including ID-less sources) with a partial `source_changed` warning; compact hash verification additionally rejects newly changed evidence. These fields count toward the same budget; oversized declarations can omit the entire passage.
- Optional `documentId` validated against the current unique canonical source; this alone does not imply expansion is available.
- `expansion: { available: true, id, expectedContentHash, startLine, endLine }` only when current source identity and cited excerpt match. Use these ID/hash fields, **never a QMD hit ID**, for expansion.
- Otherwise `expansion: { available: false, reason }`, where reason is `missing_id`, `invalid_id`, `duplicate_id`, `source_unavailable`, `source_changed`, `source_mismatch`, `invalid_utf8`, or `outside_canonical_root`. Reads never stamp or repair IDs.
- Opt-in `diagnostics: { hitId, score, scoreBreakdown?, metadata? }`, inside the same cap. Diagnostics are not additional evidence or truth guarantees.

A budget that cannot fit the query/readiness/minimum envelope fails with `422 budget_too_small`; an empty passage list may instead mean all candidate units were omitted. Preserve warnings and omission counts rather than treating either outcome as proof that memory is absent.

### `POST /memories/all/expand`

Authenticated, read-only canonical source expansion. No idempotency key, write queue, index update, ID stamping, or support-state mutation. Both bounded endpoints use existing read authentication; HTTP POST does not make them writes.

```json
{ "id": "mem_550e8400-e29b-41d4-a716-446655440000", "expectedContentHash": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "startLine": 20, "endLine": 40, "maxBytes": 8192 }
```

`id` and `expectedContentHash` are required. The hash is SHA-256 over exact full-file bytes from available compact expansion metadata or a prior document read; unlike document PUT, it is a **JSON body field**, not an `If-Match` header. CLI exposes it as `--if-match`. Unknown fields are rejected.

Optional positive integer `startLine`/`endLine` select inclusive 1-based lines including frontmatter, defaulting to first/last document lines. Alternatively `sectionLine` is a body-line anchor for the innermost enclosing heading section, including subsections; it cannot combine with line bounds. A pre-heading anchor selects the body preamble. No bounds selects whole-document scope, still byte-bounded.

Response fields:

| Field | Contract |
| --- | --- |
| `version`, `kind` | `1`, `"expansion"`. |
| `id`, `filePath`, `contentHash` | Canonical ID, root-relative path, and matched full-file hash. |
| `scope` | `"lines"` or `"section"`. |
| `requestedStartLine`, `requestedEndLine` | Resolved requested scope. |
| `startLine`, `endLine`, `totalLines` | Actual returned citation and source line count. |
| `text` | Exact whole source lines, retaining CRLF/whitespace/final-newline presence. |
| `partial`, `omittedLines` | Budget truncation within the requested scope only, not whole-document or answer completeness. |
| `continuationLine` | Present only when partial; next unread line (`endLine + 1`). |
| `maxBytes` | Effective serialized byte cap, with the same framing as compact recall. |

Continue partial evidence with `startLine: continuationLine`, `endLine: requestedEndLine`, and the **same hash**, omitting `sectionLine`. Cite actual returned bounds: a bounded section prefix may not reach its anchor. Missing hash is 428; stale hash or changed identity is 412 and requires refreshed recall/source evidence, not precondition bypass. Missing/duplicate IDs are 404/409 and never authorize read-time mutations. Invalid range/hash/budget is 400; an unfit envelope/first whole line or invalid UTF-8 is 422. Lines are never silently cut to fit.

New clients validate packet version/kind/shape, declared budget, and serialized size. Unsupported endpoints (404/405/501) or malformed bounded packets fail with upgrade guidance, **without automatic full-document fallback**; expansion `404 missing_id` remains a document error. Explicit CLI `show` remains the whole-document editing/broader-context workflow, not an expansion retry strategy.

### `POST /memories/all/notes`

Authenticated append-only `remember` write. Requires `Idempotency-Key`.

A `type: "page"` draft with a title and a body that an existing page's title matches (same normalization as `resolve-title`) is added to that page instead of creating a second one; same-title duplicates are merged first (see `merge-pages` below). The response then carries the existing page's `id`/`file` plus `addedToExisting: true` (and `mergedPages` when a merge ran). Other types, daily capture and pages that cannot be merged still create.

Optional `date` is a real ISO calendar date (`YYYY-MM-DD`) or timezone-explicit ISO timestamp. The server and CLI client reuse core metadata validation; invalid, empty, null, nonstring, impossible, and timezone-less values fail before publication (HTTP 422 `validation_failed`). Without daily quick capture, omission adds no evidence date. Writers preserve the exact date/offset while generating current writing timestamps and filename prefixes. Request-body `date` participates in the existing idempotency fingerprint. It declares document evidence time, not verified events or a validity interval. Explicit `dailyDate` quick capture supplies that selected browser-local day as date-only canonical `date`; a separately supplied `date` must exactly equal `dailyDate`, otherwise creation returns HTTP 422 `validation_failed`. Timestamp representations also conflict. No existing note or replayed creation is backfilled.

Request:

```json
{
  "type": "finding",
  "title": "Remote writes are append-only",
  "body": "Durable Markdown memory body.",
  "tags": ["cloud-memory"]
}
```

For browser quick capture, send `{ "type": "note", "body": "", "dailyDate": "2026-09-27" }` without `title`. `dailyDate` must be a real `YYYY-MM-DD` date and is only valid with a blank string body and `type: "note"`; conflicting explicit titles are rejected. Inside the existing idempotency callback and server write queue, fresh canonical frontmatter titles determine `September 27, 2026`, then `September 27, 2026 · 2`, and so on (maximum matching suffix plus one; no index/counter). The plain date counts as 1; legacy `2026-09-27_note_N` titles also count toward the same sequence. The body heading is `How is your day?`, separate from title metadata. Titles across all canonical buckets count, including ID-less records and case/whitespace/Unicode-equivalent matches. Replay keeps the original title/ID; changing the request under the same key conflicts. This is a single-server-queue guarantee, not a lock against external writers or multiple server processes. Existing notes are not renamed, and explicit-title requests without `dailyDate` remain unchanged.

Allowed `type` values: `note`, `finding`, `decision`, `preference`, and `page`. Session files should be written through `/wrapups` in V1. Remote `note` creation accepts an empty/whitespace-only body for quick capture; the canonical writer still emits a heading (the writing prompt for `dailyDate` capture, otherwise the title). Findings, decisions, preferences, wrapups, and local CLI note writes retain non-empty-content validation.

Response:

```json
{
  "memory": "all",
  "target": "remote",
  "id": "mem_550e8400-e29b-41d4-a716-446655440000",
  "file": "findings/2026-06-30-remote-writes-are-append-only-550e8400.md",
  "type": "finding",
  "title": "Remote writes are append-only",
  "saved": true,
  "indexed": false,
  "indexing": { "status": "pending" },
  "index": { "stale": true }
}
```

### `POST /memories/all/wrapups`

Authenticated append-only session wrapup write. Requires `Idempotency-Key`.

Related-memory preflight remains a CLI workflow in V1: the remote CLI should call `/recall` first when `--topic` is supplied, show the results, then call `/wrapups`. The create endpoint stores `recallTopic` but does not perform hidden recall.

Request:

```json
{
  "title": "Cloud memory session wrapup",
  "body": "## Findings\n- ...\n\n## Decisions\n- ...\n\n## Conflicts / Corrections\n- None captured.\n\n## Open Questions\n- None captured.",
  "tags": ["cloud-memory"],
  "recallTopic": "cloud memory"
}
```

Response:

```json
{
  "memory": "all",
  "target": "remote",
  "id": "mem_550e8400-e29b-41d4-a716-446655440000",
  "file": "sessions/2026-06-30-cloud-memory-session-wrapup-550e8400.md",
  "title": "Cloud memory session wrapup",
  "recallTopic": "cloud memory",
  "validation": {
    "valid": true,
    "missingSections": [],
    "emptySections": []
  },
  "index": { "stale": true }
}
```

### `POST /memories/all/resolve-title`

Authenticated, read-only exact-title lookup used by editor reference navigation. Request: `{ "title": "Exact Page Title" }`. POST keeps titles out of request URLs; no idempotency key is needed. Responses use `Cache-Control: no-store`:

- `200 { "status": "found", "id": "mem_<uuid>" }` — one title match with an openable unique canonical ID.
- `200 { "status": "missing" }` — no title match (including blank input).
- `200 { "status": "ambiguous" }` — multiple matching titles, even when a match lacks a valid ID.
- `200 { "status": "unopenable" }` — unique match lacks a valid/unique ID, fails a reread, or the canonical scan/read fails.

Matching shares rename normalization: NFKC, trim, lowercase, NFC. Each lookup scans canonical Markdown at the editor memory root, not retrieval `indexRoot` or indexed search. There is no filename, heading, path, or fuzzy fallback, no target creation, and no ID stamping. Responses never include candidate lists, titles, paths, bodies, or index state.

Authentication is required before method/body validation. Missing/non-string titles or invalid JSON return 400; unsupported media types return 415; other methods return 405. Root/configuration failures return a generic 500 `resolve_title_failed`, without filesystem diagnostics.

Title scan, ID scan, final read, and later editor GET are separate operations, not an atomic uniqueness guarantee against concurrent writes. Target file/ID/title changes detected during reread produce `unopenable`, but existing scanner policy can skip disappearing directories. Renames can break title references; later title reuse can retarget them. Graph wiki references share eligible exact metadata-title resolution before legacy filename/ID fallback. The browser uses this endpoint only for activation; inline suggestions merge confirmed tab-local writes with potentially stale indexed search and do not imply canonical title uniqueness.

### `POST /memories/all/ensure-title`

Authenticated canonical find-or-create for an explicitly entered page reference. Request: `{ "title": "Exact Page Title" }` plus an optional declared `actor` (`{ "kind": "human" | "agent", "id"?, "name"? }`, as for notes POST), with no other fields or idempotency key. A newly created page records the actor as its creator and last editor so the sidebar can mark it; finding an existing page never changes its attribution. Unlike `resolve-title`, this is a write: read-only clients/proxies must reject it, and global/team/remote memory still requires explicit write authorization. Responses use `Cache-Control: no-store`:

- `200 { "status": "found", "id": "mem_<uuid>", "created": false }` reuses a unique openable exact-title match.
- `200 { "status": "found", "id": "mem_<uuid>", "created": true, "indexing": { "status": "pending", ... } }` confirms a newly published page. Derived index-state failure instead returns the same saved identity with `indexing.status: "failed"` and safe `index_state_failed` guidance.
- `200 { "status": "ambiguous" }` or `200 { "status": "unopenable" }` refuses creation when canonical lookup cannot establish a missing title.

Titles must be nonempty, already trimmed strings without brackets, ASCII control characters, DEL, `|`, `#`, slash or backslash, matching literal reference eligibility. Invalid titles, extra fields or invalid JSON return 400; an invalid `actor` returns 422 `invalid_actor` and creates nothing; unsupported media types return 415; other methods return 405. Authentication precedes method/body validation. Root/publication failures return generic 500 `ensure_title_failed`, without server paths or private content. Retry the same title to determine its current canonical target after an uncertain response.

The operation uses fresh normalized exact-title lookup at the editor memory root, independently of QMD/search/index freshness. Only a confirmed missing title publishes canonical Markdown under `pages/`, with a normal generated ID, `type: page`, the exact display title, standard creation/update/source/confidence metadata, and an empty body (frontmatter only; the title is not repeated as an H1). Ordinary notes POST validation continues to reject blank page bodies.

The host queues lookup and publication together with ordinary canonical writes. Concurrent same-title requests through that queue reuse the first page, including normalized-title variants and uncertain-response retries. This is single-host coordination, not a transaction against other server processes or external filesystem writers. Deletion or rename after creation can invalidate a result; fetch/validate the target before navigation. Rename/delete can also make a later retry create a new page with the old title. No persistent title lock, replay ledger or automatic index job is added.

### `GET|POST /memories/all/merge-pages`

Authenticated listing and merging of pages that share a title. `GET` returns `{ "groups": [{ "title", "files": [{ "id"?, "file", "title" }] }] }` and is a read.

`POST` accepts only `{ "title": "...", "include"?: ["mem_<uuid>", ...], "apply"?: boolean, "actor"? }` (`include` adds up to 16 pages by ID, used when a rename gives a page an existing title). Other keys return 400. Without `apply: true` it previews and is a read; with it, it is a write and requires write access. Results:

- `{ "status": "missing" }` or `{ "status": "single", "id", "file" }` — nothing to merge.
- `{ "status": "unmergeable", "reason": "missing_id" | "duplicate_id", "files": [...] }` — a page without a unique ID blocks the merge; nothing is written.
- `{ "status": "preview" | "merged", "title", "id", "file", "removed": [{ "id", "file", "title", "retainedAs"? }], "redirected": [file...], "boards"?: [...], "indexing"? }` — the surviving page (oldest `created_at`, undated last, ties by path), the pages folded into it and the pages and boards whose links were updated. Merged responses retain each removed file under `.trash/merged-pages/<time>/<path>` and report `indexing.status: pending` (or `failed` when index bookkeeping alone failed).

Open live editors save first; an editor that cannot settle returns 409 `live_edits_pending`. A page that changes during the merge returns 412 and leaves every page intact or already merged into the survivor; rerun to finish. The merge is ordered (survivor, then link updates, then retirement) but not atomic across files, and it is coordinated by the host write queue, not against other server processes.

### `GET /memories/all/documents/:id`

Authenticated document read by file-level `mem_<uuid>` ID. The response contains safe remote metadata and must not expose the server's absolute filesystem root. `contentHash` is `sha256:<hex>` over the exact Markdown file bytes currently on disk.

Request:

```http
GET /memories/all/documents/mem_550e8400-e29b-41d4-a716-446655440000 HTTP/1.1
Authorization: Bearer <api-key>
```

Supported CLI workflow:

```bash
JUMPYBRAIN_API_KEY=client-key \
  jumpybrain show --target-url https://memory.example.com --id mem_550e8400-e29b-41d4-a716-446655440000
```

Response:

```json
{
  "memory": "all",
  "target": "remote",
  "root": "remote:all",
  "id": "mem_550e8400-e29b-41d4-a716-446655440000",
  "file": "findings/2026-06-30-remote-writes-are-append-only-550e8400.md",
  "type": "finding",
  "title": "Remote writes are append-only",
  "frontmatter": {
    "id": "mem_550e8400-e29b-41d4-a716-446655440000",
    "type": "finding",
    "title": "Remote writes are append-only",
    "source": "jumpybrain-remote",
    "created_at": "2026-06-30T12:00:00.000Z",
    "updated_at": "2026-06-30T12:00:00.000Z",
    "confidence": "user-reviewed",
    "tags": ["cloud-memory"]
  },
  "content": "---\nid: \"mem_550e8400-e29b-41d4-a716-446655440000\"\ntype: \"finding\"\n...\n---\n\n# Remote writes are append-only\n\nDurable Markdown memory body.\n",
  "contentHash": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
}
```

Read failures use the shared error shape. Invalid IDs return `400 invalid_id`, unknown IDs return `404 missing_id`, and duplicate IDs return `409 duplicate_id` so operators can repair canonical Markdown instead of the server silently choosing one file.

### `PUT /memories/all/documents/:id`

Authenticated whole-document replacement by file-level `mem_<uuid>` ID. Requests must send JSON and must include `If-Match: <contentHash>` from a prior document read. The request body is intentionally small:

```http
PUT /memories/all/documents/mem_550e8400-e29b-41d4-a716-446655440000 HTTP/1.1
Authorization: Bearer <api-key>
Content-Type: application/json
If-Match: sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
```

```json
{
  "content": "---\nid: \"mem_550e8400-e29b-41d4-a716-446655440000\"\ntype: \"finding\"\ntitle: \"Edited title\"\n...\n---\n\n# Edited title\n\nRevised durable Markdown body.\n"
}
```

Supported CLI workflow:

```bash
cat revised.md | JUMPYBRAIN_API_KEY=client-key \
  jumpybrain update --target-url https://memory.example.com \
  --id mem_550e8400-e29b-41d4-a716-446655440000 \
  --if-match sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
```

Update semantics:

- Missing `If-Match` returns `428 precondition_required` with an actionable message to re-read the document before retrying.
- Stale `If-Match` returns `412 precondition_failed`; safe details may include `id`, root-relative `file`, and current `contentHash` but never memory body content.
- Non-JSON requests return `415 unsupported_media_type`; malformed JSON or missing/invalid `content` returns `400 bad_request` or `422 validation_failed` depending on parse versus validation failure.
- The server preserves protected metadata from the existing file (`id`, canonical `type`, `created_at`, `source`, and similar structural fields), refreshes `updated_at`, keeps the same root-relative `file`, writes atomically on the server-local filesystem, and marks the remote index stale.
- Replacement stages/fsyncs complete bytes before rename and rechecks original bytes, ID, single-link regular-file identity, and non-symlink directory identities. Updates serialize per real root in-process; an exclusive `.<filename>.replace.lock` guards final validation/publication among cooperating processes, failing closed on contention. This is not filesystem compare-and-swap: external writers ignoring locks or swapping ancestors can still race, and title uniqueness is not locked across processes. Directory fsync is best-effort. Handled failures clean owned staging/locks; after a crash, remove a stale lock only after confirming no writer is active. These guards do not expand V1 beyond one server process per local root.
- Exact unchanged updates return `unchanged:true` without hosted stale-index mutation.
- Remote update does not require `Idempotency-Key` in the MVP contract; concurrency is guarded by `If-Match`.

Successful response:

```json
{
  "memory": "all",
  "target": "remote",
  "root": "remote:all",
  "id": "mem_550e8400-e29b-41d4-a716-446655440000",
  "file": "findings/2026-06-30-remote-writes-are-append-only-550e8400.md",
  "oldContentHash": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "newContentHash": "sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
  "updatedAt": "2026-06-30T12:30:00.000Z",
  "indexed": false,
  "index": { "stale": true }
}
```

### `GET /capabilities`

Describes the authenticated key. Any valid key may call it.

```json
{
  "protocol": 2,
  "brainId": "<sha256 of the server's memory root>",
  "live": true,
  "mcp": {},
  "principal": { "id": "<credential id>", "name": "Alice", "role": "writer" },
  "capabilities": ["read", "write"],
  "roles": { "reader": ["read"], "writer": ["read", "write"], "admin": ["read", "write", "manage_access"] },
  "maxDocumentBytes": 2097152
}
```

- The `mcp` object advertises [Claude setup](../src/adapters/http-server/admin.docs.md#claude-setup-pages). Older servers omit it. When configured, `mcp.publicBaseUrl` gives the public brain address including any path prefix, without a trailing slash. Otherwise clients append `/mcp` to the address they used to connect.
- `principal.role` is `reader`, `writer` or `admin`. `capabilities` is that role's named set; `roles` lists every set. The three sets are fixed: there are no custom roles.
- `read` permits every observational route, including the read requests sent as POST (search, recall, expand, title lookup). `write` permits every mutation of notes, boards, drawings, files, attention and the index. `manage_access` permits the `/access` routes below.
- `capabilities` and `roles` were added after `principal`; a server without them still reports `principal.role`, from which a client derives the same set. A client that sees no role, or a role it does not know, must treat the key as having no capabilities.
- The server authorizes each request from the key itself. A reader key receives **403 `read_only`** for memory changes but may disconnect its own Claude apps. Access management requires an admin key. A revoked key receives **401**.

### `GET /access`, `POST /access`, `DELETE /access/:id`

Access-key management for this brain needs the `manage_access` capability (an admin key); a writer receives **403
`admin_required`**, and a reader **403 `read_only`** for the two mutations and `admin_required` for the list. Responses use `Cache-Control: no-store`.

- `GET /access` returns `{ "credentials": [{ "id", "name", "role", "createdAt", "revokedAt"? }] }`, including revoked keys. It never returns a secret or hash.
- `POST /access` accepts only `{ "name", "role"? }`: a trimmed name of 1–100 characters without control characters, and `reader`, `writer` (default) or `admin`. It returns **201** `{ "credential", "token" }`; the token is the only copy of the secret. Invalid input returns **400 `invalid_credential`**; a full store returns **409 `credential_limit`**. There is no idempotency key: after an unconfirmed response, list the keys and revoke an unwanted one.
- `DELETE /access/:id` returns `{ "revoked": true }`, or `{ "revoked": false }` for an unknown or already revoked ID. Revoking the credential that authorizes the request returns **409 `cannot_revoke_current`**. Bootstrap keys have no ID and are rotated through server configuration.

The CLI, the hosted browser dialog and the Mac app's Settings panel use these routes; see [Separate access](collaboration.md#separate-access).

`DELETE /access/:id` also ends that key's browser sessions, unused invite links and [Claude apps](#claude-sign-in-oauth). The admin routes below serve the hosted dialog and the Mac app's Settings (the gateway allowlists the same paths); they need `manage_access` too:

- `POST /access/:id/invites` returns **201** `{ "code", "expiresAt", "credential": { "id", "name", "role" } }` for an active issued key, or **404 `not_found`**. The `jbi_` code is single-use, valid for 7 days and tied to that one key; only its SHA-256 is stored. Each person has at most one open link: a new one cancels the previous one. More than 1024 open invites returns **409 `invite_limit`**. Clients build the link as `<address>/invite#<code>` (the [landing page](#invite-landing-and-mac-app-handoff)); links issued before it as `<address>/#invite=<code>` keep working. The fragment never reaches the server, proxy logs or `Referer`.
- `DELETE /access/:id/invites` cancels that key's open invites (`{ "cancelled": <count> }`); sessions already started from one stay.
- `GET /access/sessions` returns `{ "sessions": [{ "id", "keyId", "role", "label", "createdAt", "lastSeenAt", "current"? }] }`, most recently used first. `id` is a public handle, never the secret; `label` is a short device description such as `Safari on iPhone`; `current` marks the session making the request.
- `DELETE /access/sessions/:id` ends one session (`{ "ended": true|false }`). `DELETE /access/:id/sessions` signs a key out everywhere: every session, open invite and connected Claude app for it (`{ "ended": <sessions>, "claudeApps": <grants> }`). The key itself keeps working.

### Admin page routes: `GET /access/people`, `POST /access/people`, `PATCH /access/:id`, `POST /access/:id/key`

The hosted admin page (`<address>/admin`) uses these; they need `manage_access` like every `/access` route. The Mac gateway forwards them for the selected brain, so the app shows the same page in its own window.

- `GET /access/people` returns `{ "you", "operator", "people": [{ "id", "name", "role", "createdAt", "revokedAt"?, "lastUsedAt"?, "lastUsedApproximate"?, "invite"?: { "createdAt", "expiresAt" }, "devices": [<session>], "claudeApps": <count> }] }`. `you` is the caller's credential ID; `operator` is true when the caller is a configured bootstrap key (deployment-managed, not in the list). `devices` are the person's browser and Mac app sessions (`kind: "app"`). `lastUsedAt` is the last observed successful request from any client (hourly granularity, [last use](#last-use)); entries without one fall back to their latest session use, marked `lastUsedApproximate`. No secret or hash is returned.
- `POST /access/people` accepts only `{ "name", "role"?, "requestId" }` (`reader` by default; `requestId` a client-generated UUID) and returns **201** `{ "person", "invite": { "code", "expiresAt" }, "token", "replayed": false }`. Repeating the same `requestId` after a lost response returns **200** with the same `person`, a fresh invite that cancels the lost one, no `token` and `"replayed": true`: no second entry is created. A `requestId` whose person was removed meanwhile returns **409** `request_used`. Other errors as for `POST /access`.
- `PATCH /access/:id` accepts only `{ "role" }` and returns `{ "credential" }`. The change applies to every client at its next request or live revalidation (within a second); a downgrade to reader closes open live sockets. Changing your own entry returns **409 `cannot_change_current`**; an unknown or revoked ID **404 `not_found`**.
- `POST /access/:id/key` replaces the key's secret and returns `{ "credential", "token" }`. The old secret stops working at once; ID, name, role, browser and Mac app sessions stay. Its Claude apps are disconnected (they must be approved again). Replacing the key that authorizes the request returns **409 `cannot_replace_current`**.

### Invite landing and Mac app handoff

`GET /invite`, `GET /admin`, `GET /admin/claude` and `GET /claude` are public, content-free pages (`Referrer-Policy: no-referrer`, nonce CSP); other methods get **405**. The two Claude setup pages read `GET /capabilities` (`/admin/claude` needs `manage_access`) and `/claude` lists and disconnects the signed-in person's Claude apps through the OAuth grant routes; with a configured `--public-base-url` both show that address, otherwise the page's own ([Claude setup pages](../src/adapters/http-server/admin.docs.md#claude-setup-pages)). The landing page reads the code from its fragment and offers **Open in Mac app** and **Continue in browser** (which hands the code to the shell's `#invite=` flow).

- `POST /session/invite/handoff` with `{ "code" }` needs the exact browser Origin. It returns `{ "handoff", "expiresAt" }`: a `jbh_` code valid for 10 minutes (never longer than the invite), single-use, bound to that invite and stored as a hash. The invite itself stays unused, so opening the page or failing to launch the app spends nothing. Unknown, used or expired invites return **410 `invite_invalid`**; more than 256 waiting handoffs **503 `handoff_limit`**.
- The page then opens `jumpybrain://invite?server=<address>&handoff=<code>`. The app confirms with the user, then calls `POST /session/app` with `{ "handoff" }` and no `Origin` header (a request with one gets **403 `untrusted_origin`**). It returns `{ "protocol": 2, "secret", "principal", "session" }`, spends the invite and every handoff for it, and starts an app session (`kind: "app"`, label `Mac app`) for the invite's key. A second redemption, or one after the invite was used, cancelled or revoked, returns **410**.
- The app sends the `jbs_` secret as `Authorization: Bearer` (HTTP and live `hello`). It authorizes like a browser session: the key is re-read on every request, so role changes, **Sign out** and removal apply at once; ending the session closes only that client's sockets. It cannot start a browser cookie session.

### Last use

Private `.jumpybrain/activity.json` keeps `{ "version": 1, "lastUsed": { "<credential id>": "<ISO time>" } }`: the last successful authorization per issued person key from any client, written at most once an hour per key and bounded to 2048 entries. Bootstrap (setup) keys and the Mac app's local owner are not recorded, so their requests, including reads, write no activity state. It is advisory: a failure to record never fails a request, and a malformed file is reported to admins rather than repaired. Credentials used before this existed show no observed use until their next request.

### Browser sessions

The hosted browser never keeps an access key. `GET /session` with `Authorization: Bearer <key>` (the Connect dialog) starts a session; `POST /session/invite` with `{ "code" }` exchanges an invite code for one. Both return `{ "protocol": 2, "principal", "session"? }` and set `jumpybrain_session_v3_<brain>`: an opaque `jbs_` secret, `HttpOnly; SameSite=Strict; Path=/`, `Secure` behind HTTPS (`X-Forwarded-Proto: https`), `Max-Age` 400 days (the browser maximum). A new session replaces this browser's previous one in the same change; signing in again with the same key keeps the current session. Each key keeps at most 32 sessions (its least recently used one ends first; other keys are never affected); a brain-wide limit of 4096 returns **503 `session_limit`**.

- **Storage.** Private `.jumpybrain/sessions.json` keeps per session the SHA-256 of the secret, the key ID, role, a device label and created/last-used times, and per invite only the code's hash. It is operational state beside `access.json`: back it up with it; deleting it signs every browser out.
- **Authorization.** Every request and every live-socket revalidation resolves the session and then re-reads its key, so revoking the key ends the session at once. A session secret is not a bearer credential.
- **Renewal and expiry.** Use renews the session: last use is written, and the cookie re-issued with a fresh 400 days, at most once a day. A session unused for 400 days ends. There is no other limit; sign-out (`DELETE /session`, exact Origin) and admin sign-out end it server-side, so a copied cookie stops working too. A request with a dead session gets 401 but its cookie is left alone (a late reply must not erase a newer session another tab installed); the next sign-in overwrites it.
- **Invites.** `POST /session/invite` is public but needs the exact browser Origin (login CSRF protection). The shell redeems a link only after `GET /session` answers 401; a signed-in browser keeps its identity, says so, and leaves the code unused. A fresh browser that opens someone else's link is signed in as that link's key: send links privately. A browser with a live session gets **409 `already_signed_in`** and the code stays unused. Unknown, used or expired codes, and codes for a revoked key, return **410 `invite_invalid`**; a redeemed code is deleted at once. The Origin comparison includes the scheme (`https` when the socket is TLS or `X-Forwarded-Proto: https`).
- **Writes.** Cookie-authenticated mutations require the exact Origin (**403 `untrusted_origin`**); reader keys stay view-only (**403 `read_only`**).

### Claude sign-in (OAuth)

Claude (claude.ai, Claude Desktop, Claude Code) adds a brain as a custom connector by the URL `<address>/mcp` and signs in with a small built-in OAuth 2.1 authorization server: issuer = the brain's address (`--public-base-url`, else scheme from TLS or `X-Forwarded-Proto` plus `Host` and the path prefix). Every grant belongs to one person's existing key; tokens are opaque, stored only as SHA-256 hashes in private `.jumpybrain/oauth.json`, and accepted only by `/mcp` (never by other routes). [Threats and answers](../src/adapters/access-control/access-control.docs.md#claude-oauth-grants).

- **Discovery.** An unauthenticated `/mcp` request gets **401** `WWW-Authenticate: Bearer resource_metadata="<address>/.well-known/oauth-protected-resource"`. That document (also at `/.well-known/oauth-protected-resource/mcp`) is `{ "resource": "<address>/mcp", "authorization_servers": ["<address>"], "bearer_methods_supported": ["header"], "resource_name": "jumpyBrain" }`. RFC 8414 metadata is at `/.well-known/oauth-authorization-server`: `authorization_endpoint`, `token_endpoint`, `registration_endpoint` under `<address>/oauth/`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`, grants `authorization_code` and `refresh_token`, `authorization_response_iss_parameter_supported`. `/.well-known/openid-configuration` serves the same plus the OIDC-required `jwks_uri` (`/oauth/jwks`, an empty key set), `subject_types_supported` and `id_token_signing_alg_values_supported: ["none"]`; no ID tokens are issued. No Client ID Metadata Documents: Claude then registers dynamically.
- **Path prefixes.** For an issuer with a path, MCP clients probe `https://host/.well-known/oauth-authorization-server/team`, then `https://host/.well-known/openid-configuration/team`, then `https://host/team/.well-known/openid-configuration`. A proxy that forwards only `/team/*` (stripped) delivers just the last one, which the brain answers. If the proxy also forwards root-level well-known requests unstripped, the brain answers `/.well-known/oauth-authorization-server/team`, `/.well-known/openid-configuration/team` and `/.well-known/oauth-protected-resource/team/mcp` too. Whatever serves the host root must answer the probes it does not forward with a 4xx, not an HTML 200.
- **`POST /oauth/register`** (RFC 7591, JSON up to 16 KiB). `redirect_uris`: 1–4 `https` URIs, or `http` on `localhost`, `127.0.0.1` or `[::1]`, each at most 256 printable ASCII characters other than `"` and `\`; no fragments or user info (**400 `invalid_redirect_uri`**). `grant_types`/`response_types`, when sent, must include `authorization_code`/`code` (**400 `invalid_client_metadata`**). Every client is public: the **201** answer always says `"token_endpoint_auth_method": "none"` and carries no secret. `client_name` is untrusted display text (control and direction characters removed, at most 80 code points). Registration is open and bounded at 1024 apps: the longest-idle app without a grant gives way; apps unused for 30 days without a grant are forgotten; when every slot is in use, **503 `temporarily_unavailable`**.
- **`GET /oauth/authorize`** needs `client_id`, the exact registered `redirect_uri` (a loopback redirect may use any port), `response_type=code`, `code_challenge` with `code_challenge_method=S256`, optional `state` (echoed), `scope` (ignored: the role decides) and `resource` (if sent, it must be `<address>/mcp`). Every error (unknown app, unregistered redirect, `invalid_request`, `unsupported_response_type`, `invalid_target`) gets a **400** page naming it and no redirect: registration is open, so redirecting errors would make the brain a redirector. Otherwise the consent page (nonce CSP, `form-action 'none'`, `frame-ancestors 'none'`, no referrer, `no-store`) names the brain, the app, the host it returns to (with a warning when every redirect is on this computer), the signed-in person, their role and what the app may do. It learns who is signed in from `GET /session`, because the `SameSite=Strict` cookie is not sent on the cross-site navigation that opens it; signed out, it offers the same key exchange as `/admin`.
- **`POST /oauth/authorize`** is the page's decision: JSON `{ ...the request, "decision": "approve" | "deny", "key_id", "role" }`, exact Origin (**403 `untrusted_origin`**), the browser session (**401 `auth_required`**), and `key_id`/`role` of the person the page showed, equal to the session's now (**409 `signed_in_changed`**: the page shows consent again). An invalid request answers **400** without a redirect. Otherwise it answers `{ "redirect" }`: `code`, `state` and `iss`, or `error=access_denied`. The `jboc_` code is single-use and expires after 5 minutes.
- **`POST /oauth/token`** takes `application/x-www-form-urlencoded` only (16 KiB), with `client_id` in the body (or HTTP Basic with an empty secret); an unknown client gets **401 `invalid_client`**. `authorization_code` needs `code`, the same `redirect_uri` and `code_verifier` (PKCE S256); a wrong verifier, redirect or client, an expired code or any second use answers **400 `invalid_grant`**, spends the code, and a second use ends the grant it created. `refresh_token` rotates: each use returns a new refresh token and access token and retires the old pair. Refresh tokens are opaque to clients but name their grant and carry a per-grant secret that proves they were issued for it: only the grant's current one works, presenting any earlier issued one ends the grant (reuse detection), and a token without that grant's secret is refused with `invalid_grant` and leaves the grant untouched, so knowing a grant ID is not enough to end it. `resource`, if sent, must be `<address>/mcp` (**400 `invalid_target`**). Success: `{ "access_token", "token_type": "Bearer", "expires_in": 3600, "refresh_token" }` with `Cache-Control: no-store`. A grant unused for 90 days ends.
- **`GET /oauth/grants`** (browser session cookie or bearer key) returns `{ "grants": [{ "id", "clientName", "createdAt", "lastUsedAt" }] }`: the caller's own key's connected apps, most recently used first, no secrets. `lastUsedAt` is the last token issuance or use, recorded at most hourly. **`DELETE /oauth/grants/<id>`** disconnects one of them (**204**; another person's or unknown ID **404**); cookie requests need the exact Origin, and readers may disconnect their own apps. OAuth access tokens do not authenticate these routes.
- **Cascade.** An access token resolves only through its key's current state: revoking the key, replacing its secret (the grant stores a binding to it), a role change (tools follow the new role) and admin **Sign out devices** apply on the next `/mcp` request. Revoke, replace and sign-out also delete the grants (after revoke or replace this is cleanup: a failure is logged, not returned).

## Error codes

| HTTP | Code | Meaning |
| --- | --- | --- |
| 400 | `bad_request` | Malformed JSON, invalid query/body shape, or invalid parameter. |
| 400 | `invalid_budget` | Bounded-read byte budget is not an integer from 1024 to 65536. |
| 400 | `invalid_expansion` | Invalid expansion hash or line/section bounds. |
| 400 | `invalid_id` | Document ID is not shaped as `mem_<uuid>`. |
| 400 | `idempotency_key_required` | Create request omitted `Idempotency-Key`. |
| 401 | `auth_required` | Missing `Authorization: Bearer ...`. |
| 401 | `invalid_api_key` | API key is present but not accepted. |
| 404 | `not_found` | Unknown route or memory collection other than `all`. |
| 404 | `missing_id` | No canonical Markdown document has the requested document ID. |
| 405 | `method_not_allowed` | Known route with unsupported method. |
| 409 | `duplicate_id` | More than one canonical Markdown document has the requested document ID. |
| 409 | `idempotency_conflict` | Same idempotency key used for a different request. |
| 412 | `precondition_failed` | Update `If-Match` or expansion `expectedContentHash` is stale, or source identity changed; refresh evidence before retrying. |
| 415 | `unsupported_media_type` | Non-JSON body for JSON endpoint. |
| 422 | `budget_too_small` | Minimum bounded packet envelope cannot fit. |
| 422 | `line_too_large` | First requested whole source line cannot fit; increase budget or choose another range. |
| 422 | `invalid_utf8` | Exact expansion is unavailable for invalid UTF-8 source. |
| 422 | `validation_failed` | Valid JSON but invalid memory draft/wrapup/document content. |
| 428 | `precondition_required` | Update omitted `If-Match`, or expansion omitted `expectedContentHash`. |
| 499 | `execution_aborted` | The connected caller canceled the backend operation. |
| 500 | `index_failed` | Server-side index update/rebuild failed. |
| 500 | `overview_failed` | Server-side overview/tree generation failed. |
| 500 | `search_failed` | Server-side search/recall failed. |
| 500 | `server_misconfigured` | Server root/API key/QMD configuration is invalid. |
| 500 | `update_failed` | Server-side document replacement failed after validation/precondition checks. |
| 503 | `execution_overloaded` | Search/index execution queue is full (capacity, not a request quota). Also used with 429 when private cancellation admission is full. |
| 503 | `read_only_busy`, `read_only_changed` | Strict read-only retrieval found active writers or a changed index generation. |
| 504 | `execution_timeout` | Server-local backend deadline was exhausted. |

Never include API keys or memory body content in error messages or logs.

A reverse proxy in front of the server may also answer 429/503 without a jumpyBrain body. Those statuses are proxy policy, not entries in this table; see [proxy rate limits](vps-deploy.md#request-rate-limits-belong-to-your-proxy).

## Deployment notes

Recommended deployment guides:

- [`vps-deploy.md`](vps-deploy.md) for direct systemd + reverse proxy hosting.
- [`coolify-deploy.md`](coolify-deploy.md) for Dockerized hosting with persistent storage.
- [`vercel-deploy.md`](vercel-deploy.md) documents why Vercel is not a supported production target for the V1 memory server.

Safety baseline:

- Run the server on localhost or a private interface; put HTTPS, compression, rate limits, and request-size limits at the reverse proxy.
- Keep API keys only in private host/provider secret storage; do not commit them, pass them in shell history/process arguments for production, or write them to memory Markdown.
- Back up canonical Markdown, canonical boards/configuration, and private operational state. `.jumpybrain/access.json` contains individually revocable credential hashes; `.jumpybrain/sessions.json` holds browser and Mac app session, invite and handoff hashes; `.jumpybrain/activity.json` holds coarse last use; `.jumpybrain/recovery/` contains unique retained versions. Both are durable data, not disposable index/cache. Include interrupted `.pending` recovery directories in backups.
- Rotate configured bootstrap/operator API keys through server env/config and restart. Named reader/writer credentials are individually revocable through the authenticated access commands; revocation is checked on each HTTP/WS operation and active WS sessions are revalidated, without restarting the server.
- Run one server process against one local disk memory root for V1; do not horizontally scale this server yet.
- Server auto-indexing is enabled by default and checks stale remote memory every 5 minutes. Manual `POST /memories/all/index` is still useful when operators want an immediate update.
- Server request and operation logs are written to `.jumpybrain/logs/server-YYYY-MM-DD.log` under the memory root. Logs are compact text lines with method/path/status/duration, write/index metadata, and stable error codes. Access logs over SSH or host filesystem tooling; V1 intentionally does not expose a developer logs HTTP endpoint.

## Remaining scope limits

- Named target registries/default remote targets.
- Multiple memories, team/project/repo namespaces, per-note permissions, accounts, invitations, and dashboards. Root-scoped named reader/writer credentials are implemented.
- Block IDs and hidden Markdown comments. Guarded deletion, path moves/renames and live source operations are implemented in the sections below.
- Client-side remote mirrors or sync engines.
- Multi-process/horizontally scaled server semantics.

## Page backlinks

Authenticated `GET /memories/all/documents/:id?backlinks=1` is read-only and derived. It scans the server memory root's canonical buckets (not a retrieval-only `indexRoot`, an index or a cache) and returns every note whose wiki/title links or relative Markdown links resolve to this page under the same core policy as the graph, so links written before the page existed count once it does. The packet has safe `root:"remote:all"` / target / memory fields, the page's ID/file/title, exact `count` of distinct linking notes, total resolved `links`, `limit` (100), `truncated`, and `backlinks:[{id?, file, title, count, kinds, snippet?}]` sorted by title. `id` is omitted for linking notes without a valid memory ID; `snippet` is plain text (at most about 160 characters) around the first resolved link. Self-links are excluded; deleted files are absent from the fresh scan. Lookup errors match ordinary document reads (400 invalid, 404 missing, 409 duplicate). Servers without this feature ignore the parameter and return the ordinary document read, so clients must check for `backlinks`. Frontmatter alias properties are not resolved. Cost is one canonical metadata pass plus one full read per note: about 0.5 s for 3,000 two-kilobyte notes on a 2026 Apple-silicon laptop.

## Permanent document deletion

Authenticated `GET /memories/all/documents/:id?deletePreview=1` is observational. It returns ID, relative file, title, contentHash, `permanent:true`, safe `root:"remote:all"` / target / memory fields, and advisory `references:{links,relationships,examples,truncated}`. Examples are capped at 20; this is not a complete corpus dependency graph or a locked snapshot.

Authenticated `DELETE /memories/all/documents/:id` requires `If-Match: sha256:<64 hex>` from a prior read/preview and exactly JSON `{ "apply": true }`. Missing preconditions return 428, stale bytes/unsafe replacement identity 412, missing ID 404, duplicate IDs 409 and invalid apply requests 400. Core rechecks the selected file under the same cooperating lock as replacement; server serialization matches document updates. No path, glob, force, cascade, Trash or automatic backlink mutation is supported. This is permanent removal; user backups/Git provide recovery. Do not automatically retry an unconfirmed deletion; inspect current state first. A repeated removal returns missing ID rather than pretending to remove a new file.

Success returns `{removed:true,id,file,oldContentHash,indexed:false,index:{stale:true,...},indexing:{status:"pending"|"failed",diagnostic?},root:"remote:all",target:"remote",memory:"all"}`. A post-removal derived-bookkeeping failure still returns HTTP success with `indexing.status:"failed"`; refresh indexing separately. Canonical Markdown remains authoritative and surviving references remain literal, potentially broken evidence. These guarantees do not make unlink an atomic compare-and-swap against external writers ignoring the lock, or identify identical-ID/content recreation between separate reads.

Document read/update/delete errors expose only recognized document error codes. Unexpected filesystem failures return generic messages without native error text or server paths. Body-only document updates preserve an omitted evidence `date`; explicit submitted metadata can replace it.

### Host maintenance status

Authenticated status may include `maintenance: { enabled, indexing, failed }` booleans alongside existing canonical `readiness` and `index.lastIndexedAt`. This is observational: it grants no index permission and never starts client-side repair. Fresh source readiness supersedes historical automatic failure. Owned local/hosted engines coalesce writes with a five-second quiet period and thirty-second maximum scheduling deferral, plus five-minute external-change reconciliation. Active work duration, model memory, lock contention and failed/offline maintenance remain independent limits. Clients may observe a fresh generation and refresh their current query; normal stale/partial protocol metadata remains available even when generic UI banners are suppressed.

## Search recognition and declared actors

Rich POST search/recall accepts optional `recognition` with `editor: human|agent|unknown|you`, optional `actorId` (required for `you`), `dateField: edited|created` (default edited), inclusive real calendar-day `from`/`to`, IANA `timeZone` (default UTC), `sort: relevance|edited` (default relevance), and integer `offset` 0–120. Malformed values return 400 `invalid_recognition`. This is independent of evidence-date `temporal`; compact recall does not accept recognition.

The app requests at most 120 shared ranked candidates, reads bounded current source metadata, applies filters/sorting, then returns up to `limit` (maximum 120). Each hit can add `recognition: {metadataStatus:current|unavailable,updatedAt?,createdAt?,editor?:{kind,id?,name?},preview?}`. Dates are validated metadata strings; no evidence-date/mtime fallback. `preview` is a bounded current body prefix for UI presentation, never a replacement for cited evidence. Unavailable sources expose unknown recognition metadata. Existing retrieval freshness still describes index evidence, not a multi-document snapshot.

The packet acknowledges `recognition: {version:1,options,candidateLimit:120,candidates,matched,partial:true,metadataUnavailable,nextOffset?}` with normalized options, counts within that candidate set, and next filtered-page offset. It always adds `recognition_bounded_candidates` to partial-retrieval warnings. Limits are explicit: a zero-match filtered page cannot establish corpus-wide absence; do not repeatedly increase limits or claim exhaustive enumeration. The browser includes additional confirmed tab-local saves, caps combined matches at 120 and retains a visible partial explanation.

Notes POST and document PUT accept optional `actor: {kind:"human"|"agent",id?,name?}` with short nonempty strings (maximum 120 characters, no controls). Document reads/updates add optional current `recognition` dates/editor for confirmed snapshots. PUT still requires If-Match; no-op saves preserve the original attribution. These declarations are never authentication or permission grants, including for a shared access key. Legacy and untracked revisions remain unknown. Clients requesting recognition must require the versioned scope acknowledgement, rather than silently accepting an unfiltered older-server response.

## Boards

Boards are canonical version-1 JSON files under the server-local memory root, separate from Markdown content and derived state. Local and hosted runtime share the same schema and operations; no Mac app or database is needed. The UI is a Mac feature; the CLI is the supported agent interface.

| Route | Method | Result / input |
| --- | --- | --- |
| `/memories/all/boards` | GET | `{boards, hashes}` including settled boards |
| `/memories/all/boards/:id` | GET | `{board, contentHash}` |
| `/memories/all/boards/:id/status?limit=12` | GET | Current bounded note evidence and board hash; limit 1–50 |
| `/memories/all/boards` | POST | Full Board; create only |
| `/memories/all/boards/:id` | PUT | Full Board, matching path ID, required `If-Match: sha256:…` |
| `/memories/all/boards/:id` | DELETE | Required If-Match; returns `{id, deleted:true, notesPreserved:true}` |

| `/memories/all/drawings` | GET | `{drawings:[{name,bytes,updatedAt}], skipped}` from file metadata, newest first |
| `/memories/all/drawings/:name` | GET | `{name, scene, contentHash, updatedAt}` |
| `/memories/all/drawings` | POST | `{name, scene?}`; create only, empty scene by default |
| `/memories/all/drawings/:name` | PUT | `{scene}`, required `If-Match: sha256:…` |
| `/memories/all/drawings/:name` | PATCH | `{name}` renames; required If-Match; never overwrites. Also rewrites `[[Old.excalidraw]]` mentions in notes and returns the drawing plus `mentions:{updated:[{id,title}], failed:[{id,title,code}]}` |
| `/memories/all/drawings/:name` | DELETE | Required If-Match; returns `{name, deleted:true, notesPreserved:true}` |

A drawing name is its filename without `.excalidraw`: 1–100 characters, no control characters, `/ \ : [ ] | #`, or leading/trailing dot or space. A scene is standard Excalidraw JSON (`type:"excalidraw"`, `elements`, optional `appState`/`files`), at most 4 MiB stored; these routes accept request bodies up to 5 MiB. Errors use `invalid_drawing` (400), `drawing_missing` (404), `drawing_conflict`/`drawing_busy` (409) and 428 without If-Match. Drawings are not searched, recalled or indexed, and writes do not schedule indexing. While a drawing is open for live editing, PUT merges into the live session (three-way against the If-Match scene) and returns the merged file, and PATCH/DELETE accept any hash the session wrote recently; live editing itself uses `drawing.*` methods on `/ws`. Clients should use `jumpybrain drawings list|show|update` rather than calling these routes directly. `GET /drawing-frame` and `GET /drawing-app/*` are public, content-free editor files.

Board fields are exactly `{schemaVersion:1,id,name,archived,columns:[{name,pages}]}`. ID is a UUID; pages are canonical note IDs. Exactly three ordered columns, 100 boards/root, 100 cards/column, 100-character names and 64 KiB per file. IDs may repeat across boards but not within one. POST/PUT return `{board,contentHash}`. Unknown fields and unsupported versions fail; reads never recreate corrupt data. Layout references can remain missing: deletion of a board/card never deletes notes.

Routes require normal bearer authentication. Mac read-only profiles and CLI read-only target policy reject writes; these client policies are not server ACLs. Normal explicit authorization for shared writes applies. Mutations serialize with the host queue plus a filesystem lock across cooperating processes, recheck exact-byte hashes, and publish one file atomically. Missing/malformed preconditions return 428; invalid schema or unsafe board returns 400; missing board returns 404; conflict/busy returns 409; unexpected filesystem failures return a safe 500. No indexing or note-content mutation occurs.

Status reads fresh Markdown with root-relative paths, canonical ID/hash and whole-line excerpts. Default coverage is 12 cards, maximum 50; missing, omitted and truncated evidence remain explicit. A changed board hash aborts status. There is no multi-file snapshot or inferred completion score. See [agent workflow and breaking storage change](boards.md).

## Live protocol 2

The production live transport is authenticated JSON RPC at `/ws`, alongside the
existing HTTP use cases. The first request is `hello` with protocol2 and token;
browser sessions may use their HttpOnly cookie marker. Requests have id/method/
params, replies id/ok/result or error, and subscriptions emit scoped document
snapshots. Epoch/revision identify operation history; contentHash identifies
canonical bytes. Mutations acknowledge only after publication. Unknown versions,
expired bases, bounded capacity and ambiguous overlaps fail explicitly.

Methods include open/close/edit/undo/redo/presence/resync/title/recovery.read/history.read and stream.start,
stream.chunk, stream.status, stream.finish, stream.cancel. Stream sequence starts
at0; duplicate chunks must match, gaps fail, completion differs from cancellation.
HTTP readers and WS readers cannot publish. See the typed core/app/live modules
for exact schemas and [operations](collaboration.md) for recovery and limits.

### Revisioned presence

`presence` requires `documentId`, `clientId`, `epoch`, and `baseRevision` from the
actual confirmed source snapshot. Optional `selection:{anchor,focus}` uses UTF-16
source offsets, including Markdown syntax. Surrogate interiors are invalid. A
monotonically increasing `presenceSequence` rejects reordered selection packets
within a tab; older accepted read revisions cannot replace newer selections.
The server transforms retained, contiguous-history positions to the current
revision. Wrong epochs, future revisions and expired history fail explicitly;
deleted/ambiguous anchors are cleared instead of painted against unrelated text.
Canonical human, streamed agent, and observed raw-file publications project all
peer positions before emitting their new snapshot.

Presence contains separate stable `principalId` and ephemeral `clientId`/`actor`,
the declared `kind:human|agent`, `activity:viewing|editing|streaming`, current
`epoch`/`revision`, `leaseExpiresAt`, and valid optional `anchor`/`focus`.
Appearance is keyed by principal; undo/draft identity remains tab-scoped. Active
agent streams advertise their current insertion anchor. The 30-second presence
lease is renewed by client activity (the browser sends a heartbeat every ten
seconds), not server-side credential checks. Expiry, disconnect and credential
revocation remove peers; offline clients clear their local cursor display.

### Authenticated retained-version reads

An observed destructive external replacement remains canonical and Saved, while
snapshot `recovery` advertises `code:external_destructive_replacement`, opaque
`recoveryId`, `baseContentHash` and `externalContentHash`. Reopening a session also
discovers the latest version through a private atomic `latest.json` hint whose
ID and hashes are verified against the retained bytes. A missing/corrupt hint
falls back to a bounded recent window; `recoveryDiscovery:incomplete` explicitly
discloses an unprovable latest version. The hint is derived metadata. Recovery
copies have no automatic eviction and must never be treated as rebuildable index data.

After opening the document, authenticated reader/writer/admin sessions may call
`recovery.read` with `documentId`, `clientId`, `recoveryId`, `expectedBaseHash`, and
`expectedExternalHash`. It returns `reason`, `recoveryId`,
`base:{content,contentHash}`, `external:{content,contentHash}`, and the freshly read
`currentContentHash`. Optional `copy:base|external` returns one copy for a large
note; the combined or single-copy response must fit the live frame budget.
The browser requests `format:editable` to receive `{title,body,contentHash}`
instead of duplicated full canonical content. The body retains exact source line
endings; protected identity/frontmatter is never an editable restore candidate.
IDs are validated, metadata and exact bytes are hash-checked, and bounded reads
reject symlinks/unsafe ancestors. No arbitrary file path, credential state or
absolute server path is exposed. `recovery_changed` requires fresh metadata;
`unsafe_recovery` is not permission to overwrite or delete retained data.

This API only reads. Copy/compare does not modify canonical Markdown. Explicit
restore first checks the reviewed current hash and then uses the ordinary
epoch/revision-guarded body/title operations. Reviewed edits additionally require
`expectedContentHash` and the exact current revision inside the serialized
publication queue; they never rebase a whole-version restore across a new save.
The operation cannot replace protected document
identity/frontmatter through a recovery shortcut. Readers cannot restore.

### Exact operation history

Small publication receipts expose `operation.revision` and exact public
`operation.splices:[{start,deleteCount,insert}]`. Splice coordinates refer to the
source immediately before that revision, including byte-identical transactions;
metadata checkpoints have an empty source splice list. A before/after text diff
cannot identify which occurrence of repeated text was edited. Clients preserve
editor transaction provenance and apply actual authoritative splices when moving
selections or pending operations through time.

A missing/oversized receipt or multi-revision snapshot gap requires authenticated
`history.read` after opening the document. Parameters are `documentId`, `clientId`,
`epoch`, `fromRevision` and optional `toRevision` (defaults to the current
revision). The lower bound is exclusive and upper bound inclusive. The result repeats that scope/range and returns contiguous
`operations:[{revision,actor,operationId,splices}]` in actual publication order.
Readers may inspect history; credentials are rechecked like other WS methods.
Verified Undo/Redo operations may include
`inverseOf:{actor,operationId,revision}` identifying their actual causal source
operation. This identity is copied from the model, never inferred from equal
bytes or accepted from an ordinary edit request. Clients can prove inverse
cancellation while retaining distinct intentional equal-byte edits. No removed
strings or private undo stacks are returned. Ranges are bounded to
128 revisions and the live response byte budget; they never silently truncate.
Wrong epochs, expired/gapped history, future revisions and oversized responses
fail with `epoch_changed`, `history_expired`, `invalid_revision` or `history_limit`.
Clients retain the draft and enter explicit recovery when exact history cannot be
proved, rather than inferring positional intent from snapshots. Backend restart
creates a new epoch; history is not a second canonical content store.

Raw-file observations have no editor transaction/read stamp. When repeated source
admits several equivalent alignments, the backend expands the uncertain range
and marks its public splice `ambiguous:true`. These are conservative inferred
adoptions of canonical raw bytes, not a claim about the raw writer's cursor.
Unprovable cursor/pending origins require explicit recovery (`ambiguous_source`);
origins whose mapping is identical across the alignments remain usable, including
right-associated EOF appends and unique source outside the affected range. A
missing selection in a presence packet clears the old cursor. Typed client edits
cannot declare ambiguous provenance or inverse identities themselves.

Actual observed content replacements/deletions preserve the prior acknowledged
and observed versions. A conservative positional envelope for a pure insertion
does not by itself mean content was removed and does not create a destructive
recovery copy. If bounded alignment fails, the fallback marks the whole observed
replacement as ambiguous. Positions pause without silently resurrecting source
or resetting unrelated history merely because one range was ambiguous.

### Undo-owner retention

The 64 cached Undo/Redo owners are separate from the limits on live connections,
presence and retained source operations. Writer churn retires least-recent owner
histories, preferring inactive owners; activity preference is best-effort and
cannot block a newly authorized writer indefinitely. Ordinary disconnect does
not immediately erase Undo. Reconnecting with the same principal/client identity
can use surviving history until pressure or source-retention expiry. An expired
Undo/Redo fails with `history_expired` without changing canonical source; further
edits remain available. Source history, causal identities and surviving
idempotency receipts are not deleted merely because an Undo owner retires.

Stream transition snapshots may also include `stream.actor`, the same opaque
principal/client actor key used for live operation identity. Correlate it with
`streamId` and the document epoch: stream IDs alone are not unique across
producers. Older hosts may omit the actor; clients must not infer an owner or
completion from presence disappearing. This additive correlation field does not
change authentication, stream ownership or canonical publication.

Subscribers may receive a metadata-only stream retirement event:
`{event:"stream",documentId,epoch,saved,stream:{actor,streamId,sequence,state,reason}}`.
It reports confirmed lease expiry or authorization retirement for a subscribed
note. It is not a document snapshot and must never hydrate body/title/hash or
mark a private draft saved. A retirement batch sends the canonical document once
plus bounded descriptors; normal RPC `stream` snapshots remain compatible.
Older clients can ignore the additive event and inspect stream status normally.
