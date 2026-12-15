# Name an outdated server when a drawing cannot open

Beta feedback received 2026-12-15 12:28 UTC (exact ID in the [email index](../feedback.md)): opening a drawing showed "Could not open this drawing. invalid_request", and Retry did not help.

## Cause

The Mac app had been updated to 0.3.35 while its hosted brain still ran 0.3.29. Since 0.3.35 the app opens drawings with `drawing.open` on the live connection. Servers 0.3.29–0.3.34 have no such method and refuse it with the bare code `invalid_request`, which the view printed. A read-only probe of that server reproduced the exact reply; the drawing itself still loaded over HTTP.

## Outcome

- [x] The reporter's server was upgraded to 0.3.35. The same probe then opened the drawing. The 13 canonical files had identical hashes before and after.
- [x] `drawing-live-session.ts` reports a bare `invalid_request` or an `unknown_method` on open as `server_outdated`: "Could not open this drawing. This brain's server runs an older jumpyBrain version. Update the server, then try again." A refusal that carries its own explanation is shown unchanged.
- [x] No fallback to the old HTTP editor: servers and clients are updated together since v0.3.34.

## Verification

Working tree over `3f092dcb`, built with `npm run build`.

- `node --test test/drawings-live.test.js test/live-wire-contracts.test.js test/drawings.test.js`: 27 passed, including a new case that runs the browser session against a WebSocket server giving the old replies.

Limits: the new text was not viewed in the packaged Mac app or against a real older server. It reaches users with the next release.
