# Logging module docs

## Responsibilities

- Provide small filesystem logging helpers for infrastructure boundaries such as the server.
- Keep log creation deterministic and safe for support files under `.jumpybrain/`.
- Remain easy to replace if logging moves to another adapter later.
- The private legacy text logger serializes at most 128 pending lines, limits recursive formatting, redacts named secrets in nested objects/arrays, and handles circular values/errors/getters without failing user work. Owned daily files rotate continuously at 1 MiB with one previous segment; the aggregate limit applies only to that logger's own names. New files are 0600. `flush` is bounded; append/format failures remain nonfatal.
- Legacy text may contain private document IDs/relative filenames and is never a feedback source. Strict schema events and private support stores belong to [diagnostics](../diagnostics/diagnostics.docs.md). Server composition mirrors safe facts with request context, without parsing arbitrary text. Custom loggers retain memory-only diagnostics unless a store is explicitly provided.

- `retention.ts` expires every jumpyBrain log after seven days, measured from its last write. A default server does this for its own memory root at start and once a day; the Mac app also does it for its support folder and every known local brain, including brains nobody opens any more and files left by retired app versions. It removes only this user's regular files with exact known names and no other hard link, never follows a link inside `.jumpybrain` or the support folder, and never creates anything. `backend.log` is emptied instead of removed, because a running backend holds it open. A server with a custom logger does not expire files. Diagnostic segments count from their start and span at most one day, so their events stay six to seven days. Nothing expires while no jumpyBrain process runs; the next start catches up. Without the Mac app, a brain is cleaned only when its own backend runs.

## Non-responsibilities

- Do not own memory semantics, retrieval behavior, or write policy.
- Do not parse CLI commands or HTTP requests.
- Do not make tests depend on synchronous log writes; callers that inspect logs should poll for expected content.

Host raw stderr is separate from this text logger: updater tails and the native
pipe sink each cap current logs at 256 KiB. Only schema diagnostics enter support
exports; retained update logs follow terminal-generation retention, not note age.
The native `server.log` drops entries older than seven days when the app starts, or everything if its last write is older.
