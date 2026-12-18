# Core module docs

## Responsibilities

- Own backend-agnostic core submodules for canonical Markdown scanning/parsing, protected document-update merge policy, memory-root setup/status, provenance helpers, and retrieval-depth policy.
- Re-export backend-agnostic public memory APIs from core submodules, protected edit policy, pure writing policy, and only curated core-safe shared types.
- Declare new contract types next to the module that owns them (as `boards/model.ts` and `migration/types.ts` do); do not add new types to `src/types.ts`. Move an existing type out of it only when its domain is being changed anyway, keeping layer rules and exported type names unchanged ([decision](../../tasks/done/2026-11-18_tasks-types-co-location-simplify.md)).
- Decode valid JSON double-quoted frontmatter strings (including escaped quotes/backslashes); retain forgiving quote stripping for non-JSON/legacy quotes. This scalar policy does not change canonical body line-ending normalization; import envelopes verify raw body bytes separately.
- `serialized-budget.ts` supplies compact JSON-plus-LF serialization, UTF-8 byte accounting, and shared 1024–65536-byte packet budget validation; callers own evidence selection and envelope errors.
- `document-title.ts` owns title policy: `normalizedDocumentTitle` (rename/reference comparison), `isUsableDocumentTitle`, the default-title derivation `deriveDocumentTitle` (opening heading, first words, dated fallback; safe literal, ≤ 60 characters), `distinctDocumentTitle`, and the writer file-name slug helpers used by title repair. See [titles](../../docs/memory-format.md#titles).
- `document-update.ts` merges guarded updates: a submission without frontmatter keeps every existing metadata key, and an omitted/blank/non-text title keeps the existing title. `frontmatter.ts` `withExistingFrontmatter` gives body-only text the file's exact frontmatter, so an unchanged body is an exact no-op.
- `document-id-format.ts` owns the browser-safe canonical ID pattern/validator; `document-id.ts` re-exports that policy and adds UUID generation.
- `drawings/` owns `drawings/<Name>.excalidraw` name and envelope validation, safe filesystem reads, locking and hash-checked save/rename/delete, independent of retrieval state. See [drawing files](drawings/drawings.docs.md).
- `boards/` owns canonical board JSON validation, safe filesystem reads, cross-process locking and hash-checked per-file publication, independent of retrieval state.
- Keep Markdown memory files canonical and treat indexes, caches, and SQLite/QMD state as rebuildable derived data.
- Provide the import surface that application/runtime code can depend on without choosing a retrieval backend.

- `readable-preview.ts` owns the conservative Markdown-to-plain-text display rule shared by browser previews and the hosted attention packet, so both produce the same line. `canonical/readMarkdownPrefix` is its bounded, no-follow leading read; neither is an editing baseline.
- `attention.ts` owns explicit `attention_at` policy: absent follows valid edit/creation recency, timezone-explicit timestamp snoozes until due, and bare YAML `null` settles. Quoted `"null"` remains a string and invalid overrides fall back to normal recency with a safe list warning. It also validates strict settle/snooze/reactivate intent and patches only header lines.
- Frontmatter scalar values support explicit bare `null`; existing string/date/ID/array consumers retain their type guards and nullish fallbacks. Changed body/title merges remove an existing null `attention_at` and its `attention_settled_hash`; snoozes survive edits and explicit snooze values remain editable. Exact no-op saves stay settled. New settlement fingerprints let discovery detect direct edits; legacy null-only notes have no prior revision to compare. Reactivation removes both fields through the guarded attention operation.

## Non-responsibilities

- Do not export QMD-backed indexing, search, recall, processing operations, app-level write workflows, or app/transport-specific result types through the core barrel.
- Do not import CLI command parsing, app orchestration, server protocol code, HTTP/logging/package adapters, or QMD adapter internals.
- Do not own hosted/server deployment concerns.

## Contribution and search recognition policy

`contribution.ts` validates optional declared `MemoryActor` values and owns canonical creator/last-editor stamping plus revision checking. This is provenance, never authentication or an ACL. The digest covers parsed metadata and normalized body, excluding contribution fields, `attention_at` and `attention_settled_hash`; untracked body/title/timestamp changes invalidate the last editor. Guarded document merging protects existing creator fields, ignores submitted attribution, and replaces last editor from the explicit write option (omission clears it). Exact no-ops and the separate attention operation retain attribution.

`search-recognition.ts` owns browser-safe strict optional edit/creation calendar-day predicates, declared-editor matching, timezone validation and the 120-candidate constant. It does not retrieve, scan, rank or authenticate users.

`execution-limits.ts` owns pure finite backend defaults and validation plus ten-second transport headroom (clamped at the JavaScript timer ceiling). Hosts choose environment/per-call values; core performs no environment, transport or process work.
