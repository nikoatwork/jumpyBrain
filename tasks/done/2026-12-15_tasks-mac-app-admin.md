# Admin page in the Mac app

Status: done 2026-12-15, on branch `mac-app-admin` from master `7344cbd9`.

Request: have a hosted brain's `/admin` page in the Mac app too, not only on the web.

- [x] Serve the existing page from the local gateway and forward its people, role, invite and key routes for the selected brain, admin role required.
- [x] Open it in the app window from Settings → Access keys → Manage access, with the window header, Back and Settings… working.
- [x] Take part in brain switching and quitting like every app page.

This replaces the same-day decision in [the hosted admin task](2026-12-15_tasks-hosted-brain-admin.md) to leave these routes out of the gateway. Contract: [admin docs](../../src/adapters/http-server/admin.docs.md#in-the-mac-app).

## Verification

Build of the committed source, macOS arm64:

- `npm run build`, `tsc --noEmit`; nine focused test files 77/77 (gateway, hosted admin, Electron host/navigation/network/menu, access keys, companion browser, architecture boundaries).
- `node scripts/electron-admin-smoke.mjs`, real Electron window and gateway against a disposable brain under `/team`: entry from Settings, invite link with the brain's address, role change, quit prepare and cancel, Settings… and Back, older server, brain switch, local brain, ended access, no leftover tab.
- `scripts/hosted-admin-smoke.mjs` 27/27: the web page is unchanged.

## Limits

- Not checked in a packaged, installed app or against the shared VPS brain. Reaches users with the next release.
- With a pasted admin key, the app cannot replace that same key (server rule `cannot_replace_current`); an app that joined by invite can.
- A promotion to admin can take up to 30 s to show (existing gateway role cache).
