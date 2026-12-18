# Flaky backend stop test

Completed in source on 2026-12-18. Pending release.

`test/backend-host.test.js` "concurrent clients share one authenticated headless owner, explicit stop and restart work" intermittently read `backendStatus(root).status === "starting"` right after `stopRootBackend(alias)` returned `stopped: true` (1 of 6 local runs on 2026-12-18; it stopped the first v0.3.36 release run). Backend-host code and the test were unchanged since v0.3.35. [v0.3.36 verification](releases/v0.3.36.qa.md)

- [x] Reproduce with a loop and confirm which process takes the lease after the stop.
- [x] Decide whether a late starter after an explicit stop is acceptable product behavior; fix the race or make the test wait for straggler owners to settle, without weakening the stop assertion.

## Cause

**Reproduced.** Six concurrent `ensureRootBackend` calls can each launch a daemon, since each sees no live lease and has not launched yet. One daemon wins the lease; the others normally find it live and exit. A slow sibling can instead reach `acquireBackendLease` after the explicit stop released the lease, win it, and become a new owner nobody asked for. `backendStatus` then sees a live lease without a matching descriptor and reports `starting`.

A loop of the test body (10 parallel processes, 6 CPU burners) failed 3 times in about 74 iterations. Every time the lease holder was a sibling daemon of the stopped owner (PID one to three above it), and it published its own descriptor 3 s later. Two more processes crashed while deleting their root because such a straggler was writing into it. During the baseline test loop, one straggler survived its fixture's deletion: it recreated `.jumpybrain/` in the deleted temp root and kept serving until stopped by hand.

So this was a product race, not only a test problem: a daemon launched before `jumpybrain backend stop`, or before the app's quit/update drain through `stopRootBackend`, could claim the brain after that stop.

## Fix

A clock-free stop epoch, owned by `adapters/backend-host` ([docs](../../src/app/backend-host/backend-host.docs.md#explicit-stop-stays-stopped)):

- `stop-epoch.json` sits next to `owner.json` and holds a random id. It is written like the other private files (temp file, mode 0600, rename) and validated on read. Missing means `none`; unreadable state fails closed.
- `stopRootBackend` replaces the id right before its authenticated stop request, so before the owner can release its lease.
- `ensureRootBackend` reads the epoch before each launch and passes it to `spawnRootBackend` (`JUMPYBRAIN_BACKEND_STOP_EPOCH`; the spawner never inherits the variable). The `spawn` option gains a compatible third argument.
- `runBackendDaemon` exits without serving if the epoch no longer matches its launch: checked before the lease race, and again right after winning it (then it releases the lease). The lease records the launch epoch.
- `backendStatus` and `stopRootBackend` treat a lease that has no matching descriptor and whose epoch was replaced as stopped. That removes the last window: a straggler that wins the lease in the instant between the stop and its recheck is already reported as stopped.
- An `ensureRootBackend` caller still waiting when its launch is superseded launches once more per epoch change instead of waiting until timeout.

Refinement over the proposed counter: random ids replace the counter, so two concurrent stops cannot lose an update in a read-modify-write. Any replacement after a launch observed the epoch supersedes it. Foreground `serve` and older spawners pass no epoch and keep the plain lease race. Crashes, signals and watchdog stops do not change the epoch, so restarts proceed.

## Verification

Tested on branch `t3/fix-backend-stop-race` from `8a02e4b3`, Node 26.7.0, macOS, 11 cores.

- Regression tests in `test/backend-host.test.js`:
  - A daemon launched with the pre-stop epoch after an explicit stop stands down and never publishes. It **failed on a build without the daemon check**: the straggler claimed the brain.
  - A superseded lease reads as stopped, `stopRootBackend` returns `stopped: false`, and a waiting caller launches only after that lease is gone.
  - A caller whose launch is superseded launches exactly once more.
  - A malformed stop epoch fails closed without launching.
- Original test under load (8 parallel copies × 5–6 rounds, 6 CPU burners):
  - Before (unchanged HEAD, separate build): **7 of 40** runs failed.
  - After: **0 of 85** runs (37 + 48) failed.
- Test-body loop under the same load: before 3 failures in about 74 iterations. After, **0 failures in 100 iterations**, with 110 "superseded" stand-downs in the backend logs. Some of those stragglers would also have lost the lease race to a live owner.
- Backend files: `backend-host`, `backend-daemon-watchdog`, `backend-control`, `backend-upgrade`, `companion-backend-restart`, `multiplayer-upgrade`, `runtime-hygiene` and `execution-deadlines` passed 59 of 59.
- Full suite (`npm run build && node --test`): 1,350 tests, 1,348 passed, 1 opt-in skip. One failure, `test/desktop-lifecycle.test.js`, needed `integrations/electron/node_modules/esbuild`, which this new worktree lacked. It failed the same way on unchanged HEAD and passed 8 of 8 after `npm ci --ignore-scripts` in `integrations/electron`.
- Afterwards, `pgrep -fl dist/server/daemon.js` showed only the three pre-existing installed-app/CLI daemons. Fixture owners left behind by the baseline runs were stopped through `stopRootBackend` and their temp roots removed.

## Limits

- Older CLIs or apps that stop a brain do not replace the epoch. Against them the old race remains until both sides are updated.
- A stop that coincides with the owner crashing can let a straggler that recovered the dead lease keep it. That counts as crash recovery, not a launch from before the stop. Its startup window then reads as stopped until its descriptor is published.
- The daemon's post-acquire recheck has no deterministic test (it needs an injection point between check and link). The stress loop and the status rule cover it.
- The Mac app and gateway paths were exercised through `backend-upgrade` and `companion-backend-restart`, not a native smoke.
