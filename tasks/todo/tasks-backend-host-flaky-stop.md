# Flaky backend stop test

`test/backend-host.test.js` "concurrent clients share one authenticated headless owner, explicit stop and restart work" intermittently reads `backendStatus(root).status === "starting"` right after `stopRootBackend(alias)` returned `stopped: true` (1 of 6 local runs on 2026-12-18; it stopped the first v0.3.36 release run). Backend-host code and the test were unchanged since v0.3.35.

Likely cause (inferred, not proven): one of the six concurrent `ensureRootBackend` calls spawns a daemon that arrives after the stop releases the lease and wins it, so a new live lease exists without a matching descriptor. [v0.3.36 verification](../done/releases/v0.3.36.qa.md)

- [ ] Reproduce with a loop and confirm which process takes the lease after the stop.
- [ ] Decide whether a late starter after an explicit stop is acceptable product behavior; fix the race or make the test wait for straggler owners to settle, without weakening the stop assertion.
