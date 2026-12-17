# Hosted server security fixes

Beta feedback received 2026-12-17 16:01 UTC (exact ID in the [email index](../feedback.md)). Both reported points were confirmed in source; the sender reported no exploitation.

## Outcome

- [x] `ws` 8.22.1 → 8.23.3 (GHSA-37g9-w4hg-h9qr, high). `/ws` upgrades before `hello` authenticates, so a client without a key could reach the flaw until the five-second authentication limit.
- [x] `/_backend/*` (call, cancel, activate, ready, stop, diagnostics) needs the per-process local-owner token. Configured and issued keys, admin included, get 403 `local_owner_required`. This covers the reported `qmdBinary` choice, and also remote `stop` and imports from server paths. The local CLI and Mac app already use the owner token, so they are unchanged.
- [x] The nginx example denies `_backend` paths, which protects servers up to 0.3.35 until they are updated.
- [x] `npm audit --omit=dev` added to the routine beta gate.

## Verification

Working tree over `31f0eb3e`, built with `npm run build`.

- `npm audit --omit=dev`: 0 vulnerabilities (one high before).
- 16 focused test files (access keys, backend, live, HTTP, gateways, admin, boundaries, footprint): 129 passed on the final run. A new case checks every `/_backend` route against configured admin, issued admin and writer keys, and that the owner token still works.
- Real `serve` process: an admin key got 403 on call, stop, ready and diagnostics, and 200 on the normal status route; a local CLI `remember` on the same root succeeded.

Limits: `removed disposable brain stops its detached backend` failed once in the first parallel batch, then passed alone three times and in the final batch; the cause was not investigated. The memory exhaustion itself was not reproduced. The nginx rule was not run through nginx, and the Docker hosted smoke (`npm run smoke:hosted`) was not run. Hosted servers are protected only after a release and an update.
