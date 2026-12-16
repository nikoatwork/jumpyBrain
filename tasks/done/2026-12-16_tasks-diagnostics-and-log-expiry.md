# Live failures in support logs, and log expiry

Requested 2026-12-16 after reading recent feedback and this Mac's logs: make the logs explain failures, and stop logs from building up in every install.

## What the logs showed

- Live requests (notes and drawings over `/ws`) recorded nothing. The December 15 `invalid_request` was in no log.
- One outage filled the December 11 report with repeats, so little of the last minutes was left.
- Every app start opened a new diagnostic file. With ten files kept, a few restarts pushed out a week of history.
- False alarms: `bridge_lost` on a normal quit, Electron history imported again after each restart, forwarded requests logged twice, a healthy status line every three seconds.
- Old logs were deleted only when their own writer ran again.

## Outcome

- [x] Failed live requests are recorded in the browser, the Mac gateway and the server as purpose, static code and duration. Changes lost with a connection and drawing saves that fail on the server are included. Content, names and client-supplied method text are never recorded.
- [x] Repeated failures are grouped with a count and start time. Half of a report is reserved for the last two minutes.
- [x] A restart continues the current diagnostic file; a file covers at most one day.
- [x] The false alarms and duplicates above are gone.
- [x] Logs expire seven days after their last write: at start and once a day, on hosted servers, local brains (also unopened ones the app knows) and in the Mac app's folder, including log files of retired app versions. [Owner and rules](../../src/adapters/logging/logging.docs.md)
- [x] The December 11 report has a corrected likely cause. [Record](2026-12-12_tasks-drawing-title-save-feedback.md)
- [x] Size ceilings raised with measurements: package runtime 7.60 → 7.65 MB, shared editor 187.75 → 189.5 KB gzip. [Figures](../../docs/build-footprint.md)

## Verification

Working tree over `93228d86`, built with `npm run build`.

- Full `node --test` run: 1,319 passed, 1 skipped, 1 failed. The failure, `browser-app-urls` (an `/admin` link without the base path), is the same on `93228d86`.
- Native Swift fixture `integrations/macos-companion/test_connections_native.py`: passes.
- Chromium smokes `drawings-multiplayer` and `drawing-title`: pass.
- `collaboration-editor-smoke` stops at `runRestartIntentProof`, the same step as on `93228d86`.
- The final app-folder cleanup ran on a copy of this Mac's real log files: 4 of 28 removed, all expired logs; 20 more when run as if 8 days later. `server.log` and three small `result.json` files of a retired updater stay. Brain folders were checked with fixtures.

## Limits

- Not tested: the packaged Mac app, an installed update, a real hosted server.
- Nothing expires while no jumpyBrain process runs; the next start catches up. Without the Mac app, or after removing a brain from it, that brain is cleaned only when its own backend runs.
- The native `server.log` (at most 256 KB) drops old entries at app start only.
- A server started with `--root` pointing at a symlink keeps its diagnostics in memory only. This was so before.
- Feedback from a hosted brain still does not name the server's version.
- `jumpyBrain Updates` kept six old packages (2.6 GB) on this Mac although two should remain. Not a log; cause not investigated.
