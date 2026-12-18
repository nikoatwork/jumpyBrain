# Root-owned backend operations

## Responsibilities

Ensure or discover one authenticated service per canonical real root. The app and CLI can use identical builds from different installation paths. Readiness binds protocol, root hash, PID, instance nonce, build and executable digest; a busy port is never proof of identity. Concurrent callers may start competing candidates, but only the exclusive root lease winner may listen.

The root backend is the process that runs local searches, so it owns that root's [warm smart-search worker](../../adapters/qmd/qmd.docs.md#warm-smart-search) (pre-warmed when ready, unloaded after 30 idle minutes); stopping the backend stops it. Explicit stop uses the registered private capability and verifies ownership before requesting drain. Cancelling a client's wait does not kill the shared backend. Status never returns its token. No memory root is initialized or retargeted during discovery.

Foreground serve claims the same root lease and publishes a private loopback control alias. Its identity names the compiled service runtime bootstrap, so a matching app/CLI can adopt that runtime regardless of the foreground command used to launch it. The detached daemon stops if its root disappears or ownership changes, and always ends its lifetime in a bounded process exit ([watchdog](../../server/server.docs.md#detached-owner-watchdog)), keeping disposable brains bounded while preserving normal window-independent lifetime.

### Explicit stop stays stopped

Concurrent first callers can each launch a daemon; only one wins the lease. A
slow loser could reach the lease race after an explicit stop released it and
become an owner nobody asked for (the 2026-12-18 [flaky stop test](../../../tasks/done/2026-12-18_tasks-backend-host-flaky-stop.md)).
A private stop epoch prevents that without clocks:

- `stopRootBackend` replaces the epoch (`stop-epoch.json`, a random id) right
  before its authenticated stop request, so before the owner can release its lease.
- `ensureRootBackend` reads the epoch before each launch and passes it to the
  daemon (`JUMPYBRAIN_BACKEND_STOP_EPOCH`); the lease records it.
- A daemon whose launch epoch no longer matches exits without serving, checked
  before the lease race and again right after winning it.
- `backendStatus` and `stopRootBackend` treat a lease without a matching
  descriptor whose epoch was replaced as stopped: it is released without serving.
- A caller still waiting when its launch is superseded launches once more per
  epoch change, so a stop during startup does not turn into a timeout.

Random ids instead of a counter mean concurrent stops need no read-modify-write.
Foreground `serve` and older spawners pass no epoch and keep the plain lease
race; older stoppers do not replace it. A crash, signal or watchdog stop is not
an explicit stop and leaves the epoch unchanged, so restarts proceed. Unreadable
stop state fails closed like other backend state.

## Non-responsibilities

No CLI parsing, server route implementation, canonical memory policy, GUI lifetime or provider calls. By default a different-build live owner fails with update/stop guidance rather than spawning a competing writer.

Desktop opening opts into `upgradeOlder`: after protocol/root/process/capability
verification of the known detached-daemon readiness shape, a strictly older numeric-version owner receives an authenticated
graceful stop. Startup waits for that exact lease to drain before discovering or
starting the current service. Concurrent callers may share that handoff. Same-version
divergent builds, newer/unknown versions, foreground hosts and unauthenticated owners remain explicit
failures. Stop is bounded, cancellable and optionally instance-fenced; there is no
forced kill or request replay. Canonical writes drain in the server; disconnected
clients retain the existing private-draft/review rules. CLI discovery keeps its
explicit mismatch policy so an older CLI cannot downgrade an upgraded brain.

Both foreground claims and detached daemons pin their runtime before serving.
`backendStatus(root, true)` additionally exposes a redacted historical descriptor
for explicit inventory when the process has stopped; its default packet is unchanged.

Codex's default `workspace-write` sandbox blocks the local listener and the runtime
pin beside the install, so no backend can start there. When `CODEX_SANDBOX` is set,
`backend_not_ready` says so and suggests rerunning with approval
([follow-up](../../../tasks/todo/tasks-codex-sandbox-writes.md)).
