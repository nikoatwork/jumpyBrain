# Diagnostics adapter

## Responsibilities

- `events.ts` is browser-safe schema v1: finite component/operation/code vocabularies, bounded numeric facts, canonical timestamps and opaque correlation. Unknown content is discarded, including messages/stacks/paths and nested objects. Error locations identify only the known shell/bundle and numeric line/column.
- The finite code vocabulary preserves backend build mismatch, ownership/state, startup and drain failures through gateway/browser support export. These static codes distinguish update failures without exporting backend descriptors, versions from error text, paths, credentials or arbitrary exceptions.
- `events.ts` also owns shared snapshot normalization and unavailable-source defaults. Collection, native reading, and report export revalidate through these rules while retaining their own count limits, freshness checks, and availability policy.
- `store.ts` persists only schema events in a private, owned directory: bounded queue, seven-day retention, ten 1 MiB segments, continuous rotation. A restart continues the newest segment instead of opening another, and a segment spans at most one day so it can expire on time; no-follow file access, bounded reads and shutdown flush. Only its own segment names are cleaned up. Storage failure is reported separately; it never fails application operations. With `createBelow` (the memory root for server stores), only directories below that existing anchor are created, so a deleted brain is never recreated by a late or shutdown event; the text logger likewise refuses to create a missing root.
- Live (`/ws`) requests are recorded only when they fail or their result is lost: a static purpose (`live_*`, `drawing_*`), code and duration. The requested method is mapped to that vocabulary, so a client-supplied method name never reaches a log. `server-logging.ts` (`logLiveFailure`) does this for the server, including drawing saves that fail after everybody left; the gateway and browser report their own side.
- Repeats of one failure within two minutes in the same session become one event with `count` and `since`. Reports and buffers reserve space for the last two minutes and for ordinary events, so an earlier outage cannot push out what led up to a report.
- Healthy status, attention and poll lines in the text log are written at most once a minute per request, with the number of `repeats`.
- Event buffers prioritize failures over repetitive successful polls. Support export remaps session/request identifiers to report-local references. Logs are disposable infrastructure, never canonical memory.
- Stores coalesce matching healthy poll/status/document-read events within thirty seconds and expose the process-local count; failures, unconfirmed outcomes and writes are never sampled. The fixture-volume check retains every failure/write while reducing 100 identical healthy reads to one event per sampling interval. Ten MiB is an aggregate ceiling, not a promise of seven days under every workload.
- A server supplied with a custom logger defaults to memory-only diagnostics, preserving observational/no-filesystem embedding contracts. An explicit `diagnostics` store can opt into persistence separately. Default served/companion servers persist events.

Save-barrier refusals carry the blocking reason as a code (`unsaved`, `navigation_busy`, `note_creating`, `reference_pending`, `tab_unresponsive` and the rest listed in the [gateway docs](../../../integrations/macos-companion/gateway.docs.md)) on the browser `ack`, the gateway `switch`/`shutdown` and the Electron `shutdown` events. Quit anyway records `forced` and `drafts_preserved` or `drafts_unavailable`. Titles and note IDs never enter these events.

Local editor proof failures, missing causal history, backend epoch changes and unsafe canonical source changes retain finite distinct codes. No source operations, offsets, note IDs or error messages enter these events; unknown codes still normalize to unknown.

## Non-responsibilities

- No telemetry, mail delivery, arbitrary filesystem/log export, provider calls, HTTP authentication, or memory/index policy.
- Raw legacy server/native logs are not support export sources. OS crash dumps and arbitrary exception text remain excluded.
