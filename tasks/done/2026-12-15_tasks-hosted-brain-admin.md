# Administer a VPS-hosted brain

Status: done 2026-12-15. Built and checked in Chromium; packaged Mac app checked against a disposable HTTPS brain on the shared VPS the same day.

## Goal

An admin of an existing VPS-hosted brain can bookmark its admin page, invite a person in one copy action, and return later to see who has access, when they last used it, and how to change or remove their access. The invite should guide recipients into the Mac app with the right brain already filled in, with a browser option for people who prefer it or cannot install the app.

## Today

- The hosted browser puts access management behind **Connection settings → Access keys**. The Mac app has **Settings → Access keys**. Both use the same server permissions for `reader`, `writer`, and `admin`. Admins can issue and revoke keys. Changing an existing key’s role requires replacing it today. [Browser contract](../../src/adapters/http-server/browser.docs.md) · [Access protocol](../../docs/shared-memory-protocol.md#get-access-post-access-delete-accessid)
- The current flow exposes a new key, **Copy agent setup**, and a browser invite link. The reported friction is having to find the link and copy it again after pressing **Copy invite link**. Browser invites already work once, expire after seven days, and belong to one person’s access key. [Current invite flow](../../docs/cloud-shared-memory.md#4-use-the-minimal-web-editor) · [Invite decisions](../done/2026-11-25_tasks-web-viewer-access.md)
- Browser sessions record coarse last use. Access keys have no last-used timestamp, so the current sessions list misses Mac app and CLI activity. The host stores key hashes and shows a key secret only when issuing it. [Access-control storage](../../src/adapters/access-control/access-control.docs.md)

## Proposed first version

- Make the hosted web app the primary admin surface with a brain-relative `/admin` URL, for example `https://host/team/admin`. Show **Manage access** only to admins in the hosted app and give remote admins the same entry point from Mac settings.
- Keep one access entry per person and reuse the existing roles. Start a new invite at **Can view** (`reader`) and let the admin choose **Can edit** (`writer`) or **Admin**. A name or email is a label the admin recognizes. They send the copied link privately through their usual email or chat.
- Keep API key and agent setup actions available on demand. Preserve hash-only server storage and offer replacement when the original secret is unavailable.

## Tasks

- [x] 1.0 Give the admin a page they can find and bookmark.
  - [x] 1.1 Open the correct brain’s admin page directly, after sign-in, and on reload. Name the brain on the page. Support both root and path-prefixed deployments.
  - [x] 1.2 Hide the entry point from readers and writers and give them a clear access-denied state if they open the bookmark. Enforce `manage_access` on every admin read and mutation, including calls through the Mac gateway.
  - [x] 1.3 Reuse the existing access management behind the new entry point. From Mac settings, open the active remote brain’s admin page and explain browser sign-in if needed. Keep existing hosted operators and desktop settings working through the upgrade.

- [x] 2.0 Let the admin send a single link, and make the Mac app the obvious next step.
  - [x] 2.1 Put **Invite person** on the admin page. Enter a name or email, choose access, and use **Create and copy invite link**. Show copied status, expiry, and any manual-copy fallback beside the action. Keep the same link available there if the clipboard is blocked, without scrolling, generating another link, or showing setup instructions.
  - [x] 2.2 Design the recipient’s landing page around **Open in Mac app** and the supported Mac install path. For someone who installs first, give them a clear way to resume the same invitation after install. Let them choose **Continue in browser**, including on other platforms. Put CLI and agent setup behind an explicit action.
  - [x] 2.3 Validate the handoff in a packaged Mac app, both already installed and newly installed. Choose how an invite exchanges for a Mac credential under the same person’s access entry while preserving existing browser sign-in and CLI credential handling. Use a short-lived, single-use code scoped to the intended brain. Keep raw API keys out of URLs and keep invite codes out of request URLs, logs, and referrers. Opening the landing page or failing to launch the app leaves the invite usable. A signed-in browser or an existing Mac connection requires explicit handling before switching identity or brain.
  - [x] 2.4 Let the admin copy an invite again while its link is available, or issue a fresh one that cancels the superseded link. Support cancelling a pending invite and explain used, expired, cancelled, and revoked links with a clear next step. Handle retries after a lost response without creating duplicate access entries. Preserve already-issued browser invites during upgrade.

- [x] 3.0 Show who has access and let the admin change it.
  - [x] 3.1 Show each person’s name or email label, role, access status, and **Last used**. Distinguish pending invitations, active access, and revoked access. Identify the current admin and describe deployment-managed operator access separately from editable people when applicable.
  - [x] 3.2 Use observed successful access to report last use across browser, Mac app, and CLI. Keep storage and update frequency bounded. Show when the date is approximate or unavailable for older entries. Start the activity timestamp at the first observed use.
  - [x] 3.3 Let the admin change a person’s role in place, sign out browser sessions, and remove all access, with clear consequences before each change. Apply changes to existing app, CLI, browser, and live sessions at the server. Removal also cancels pending invites. Protect the current operator and preserve a working admin recovery path. Explain which sessions or credentials remain usable after a browser-only sign-out.

- [x] 4.0 Make API key copy and recovery easy to find.
  - [x] 4.1 Add **Copy API key** under the person’s advanced actions when the original secret is still available to the authorized admin. Keep it masked and make repeat copying easy during issuance. Decide whether repeat copy across visits warrants an explicit save to an existing protected credential store on the admin’s device. Keep access lists and ordinary browser storage free of raw keys.
  - [x] 4.2 For a previously issued key whose secret is unavailable, offer **Replace API key** with clear instructions and a controlled cutover for clients using the old key. Keep the person’s access entry and role. Explain which sessions, connections, and invites are affected, and verify that the old key stops working at cutover.

- [x] 5.0 Prove the flow on a disposable hosted brain.
  - [x] 5.1 In Chromium, start from the hosted brain as an admin. Find and bookmark the admin page, invite a reader, paste the link in a clean browser, accept it, see the resulting access and last use, then change the role and remove access. Verify direct reader/writer denial, reload, keyboard use, narrow width, clipboard denial, and a path-prefixed deployment.
  - [x] 5.2 Verify the packaged Mac invite on an existing install and a fresh install against a disposable HTTPS VPS brain. Confirm the right brain and role, browser fallback, and useful recovery from a used or expired link. Check that CLI access and browser sessions still follow role changes and removal.
  - [x] 5.3 Run focused access-control, browser-session, and companion gateway checks. Cover legacy state, concurrent invite redemption or retries, role changes and revocation during live access, operator recovery, and absence of secrets in lists, logs, and generated links. Run `jumpy-loop` for the access and sign-in changes before finalizing.
  - [x] 5.4 Update the hosted admin and recipient documentation and the owning protocol docs. Record the tested snapshot, outcomes, and remaining limits before finalizing under the [task workflow](../../docs/task-workflow.md).

## Record (2026-12-15)

Built on `worktree-hosted-brain-admin` from master `78c00ce6`.

- **Done:** `/admin` and `/invite` pages ([admin docs](../../src/adapters/http-server/admin.docs.md)); people, role change, invite replace/cancel, key replace and last-use routes ([protocol](../../docs/shared-memory-protocol.md)); `activity.json` last use; `jbh_` handoff → `kind: "app"` session for the Mac app; `jumpybrain://invite` handler in Electron ([Invites](../../integrations/electron/electron.docs.md)).
- **Decisions:** the code-side half of 2.3 is built. The landing page asks for a 10-minute handoff and leaves the invite usable. The app confirms, then redeems with no Origin and receives a session under the same access entry, so role changes, sign-out and removal apply. Copy again (4.1) works only during the visit: storage is hash-only and there is no device store. After the visit, **New invite link** and **Replace API key** take over. The Mac gateway does not forward the new routes, so admin work from the app opens the hosted page.
- **Checks:** `npm run build`, `tsc --noEmit`, 19 focused test files 146/146 (incl. `test/hosted-admin.test.js`, `test/electron-invite-handoff.test.js`). Chromium `scripts/hosted-admin-smoke.mjs` 27/27 at root and `/team`; screenshots in `.local-pack/hosted-admin/`.
- **Open at build time:** 5.3 had five cross-provider review rounds; the round-5 finding (sign-out broadcast while the page shows no identity) was fixed after the last round and not re-reviewed. Follow-ups: cookie mutations accept either scheme for the same host (pre-existing `sameOrigin`); live-only clients do not update last use.

## Packaged Mac and VPS check (2026-12-15, 2.3 and 5.2)

Tested snapshot: `e3a347de`, built with `npm run build` and packaged with `integrations/electron/install.mjs` into `~/Applications` over an installed 0.3.34 app (arm64, macOS 15). `npm run desktop:setup` refused before building because this Mac's CLI records QMD 2.8.3 while 0.3.34 pins 2.9.0, a pre-existing CLI state unrelated to this change; the app was packaged directly and reused the CLI's recorded Node/QMD, as the installed app already did. Server: the same `dist/` on a disposable brain at `https://<shared VPS host>/admintest` (own user, root, port and Traefik `stripPrefix` route next to the existing root brain). Focused tests on that build: 25/25 (`hosted-admin`, `electron-invite-handoff`, `access-control`, `browser-session`).

- **Registration:** after installation, before first launch, LaunchServices resolved `jumpybrain://` to `~/Applications/jumpyBrain.app` (`CFBundleURLTypes` present).
- **Existing install, app running:** headless Chromium opened the invite page (Mac: **Open in Mac app** first), received a handoff; the only request URL holding a code was the `jumpybrain://` URL itself (handoff only, never the invite code). `open` of that URL showed the native sheet “Add <host>/admintest?”. **Cancel** changed nothing and the same URL worked again; **Add brain** added and selected the prefixed connection; the existing root-brain connection and local brain were untouched. The server listed a `Mac app` device and last use.
- **Role and removal through the app gateway:** reader write → 403 `read_only`; removal → 401 at once. Reopening the spent URL showed “Replace your access to …?”; **Replace** got 410 from the server and the editor said “This invite link no longer works. Ask for a new one.”
- **Fresh install (simulated):** app quit, first-run marker removed, test connection removed; opening a new handoff URL launched the app, showed the sheet over Welcome, and **Add brain** closed Welcome, opened the shared brain and wrote the setup marker.
- **Role changes:** promotion to writer reached the app's writes after about 10 s (see limits); **Replace API key** kept the app signed in; **Sign out 1 device** ended the app session (401) while the replacement API key kept working in the CLI. CLI `access whoami` followed demotion to reader and got 401 after removal.
- **Browser fallback on the VPS:** a new invite's **Continue in browser** signed a clean browser in as that reader; its `/admin` showed “Admins only.”; the admin row showed “Active today”; removal confirmed “Access ends now on every device. Open invites stop working.” and the browser then got 401. A used link's landing page said “This link no longer works. Ask for a new one.” With a non-Mac platform, **Continue in browser** is first.
- **Cleanup:** the app's test connections and key were removed (`~/.config/jumpybrain/.env` byte-identical to its backup), and the original 0.3.34 bundle was restored from the installer backup. All temporary VPS resources (route file, firewall rule, unit, release copy, root, env, user) were removed; the root brain stayed on its release and healthy.

Limits and follow-ups:

- **Upgrades lag in the Mac app.** The gateway caches the role for up to 30 s (`ACCESS_MAX_AGE` in `integrations/macos-companion/gateway.mjs`, pre-existing) and denies early from it, so a promotion can be refused for up to 30 s although the confirmation says it applies now. Downgrades, sign-out and removal apply at once because the server authorizes every request. A fix would re-check the role once before refusing.
- The new connection is named after the host only (“<host>”), so a prefixed brain is indistinguishable by name from a root brain on the same host. Session-based app connections still get “access key” wording in refusals.
- Not covered: the click from a real Safari/Chrome (the browser's own external-app prompt) — the handoff URL was passed to `open`, as a browser does after the prompt; a truly new macOS account; an expired (7-day) link; Intel Macs.


## Release-gate fix (2026-12-15)

The full suite in the v0.3.35 release run failed five tests after the merge: `admin.docs.md` lacked the required Responsibilities/Non-responsibilities sections, and last-use tracking wrote `.jumpybrain/activity.json` for bootstrap keys and the local owner, breaking the zero-write retrieval and daily-capture contracts (and it would have written into every local brain via the Mac app's owner token). Last use is now recorded only for issued person keys, which are the only entries the admin page shows. New test: operator and local-owner use writes no activity state. Full suite 1306/1306 afterwards.

## Relevant files

- [Access controls and browser sessions](../../src/adapters/access-control/access-control.docs.md) for role enforcement, private state, and invite lifecycle.
- [Hosted browser](../../src/adapters/http-server/browser.docs.md) and [HTTP server](../../src/adapters/http-server/http-server.docs.md) for the existing access UI, admin routes, and browser authorization.
- [Mac connections](../../integrations/macos-companion/connections.docs.md), [Mac gateway](../../integrations/macos-companion/gateway.docs.md), and [desktop onboarding](../../integrations/electron/electron.docs.md) for the invite handoff and connection setup.
- [Hosted brain path prefixes](../done/2026-11-27_tasks-hosted-brain-path-prefix.md) for bookmark, landing page, and remote URL behavior.
- [Focused testing guide](../../docs/testing.md) and existing tests for [access control](../../test/access-control.test.js), [browser sessions](../../test/browser-session.test.js), and the [Mac gateway](../../test/macos-companion-gateway.test.js).
