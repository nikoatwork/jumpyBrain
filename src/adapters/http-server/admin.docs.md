# Hosted admin and invite pages

`admin-page.ts` renders two standalone pages for a hosted brain: `/admin` for admins and `/invite` for the people they invite. Both are public, content-free HTML (nonce CSP, `Referrer-Policy: no-referrer`) composed from the shared tokens and primitives, with one small inline script each and no editor bundle. The server authorizes every request; the pages only present. Routes and payloads: [protocol](../../../docs/shared-memory-protocol.md#admin-page-routes-get-accesspeople-post-accesspeople-patch-accessid-post-accessidkey).

## Responsibilities

- Render the content-free `/admin` and `/invite` pages for a hosted brain, root or path-prefixed, with a nonce CSP and no referrer.
- Present people, invites, roles, devices and last use from the admin routes; keep invite links and API keys in page memory only.
- Hand an invite to the Mac app through a short-lived handoff code, or to the browser shell's `#invite=` flow.

## Non-responsibilities

- Authorization: the server checks `manage_access` on every admin read and change; the pages only present.
- Storing secrets, sessions or last use: those belong to [access control](../access-control/access-control.docs.md).
- Mac app credential handling after the handoff, which belongs to [Electron invites](../../../integrations/electron/electron.docs.md#invites).

## Design rules

Owner direction 2026-12-15: low on text, opinionated, visually aligned with the app.

- One action per intent. **Invite** creates the person and copies the link; the link, expiry and a Copy button stay right below it. No setup instructions on the page.
- Fixed vocabulary: **Can view** (`reader`), **Can edit** (`writer`), **Admin**. New invites start at Can view.
- One row per person: name, state, role, a ⋯ menu. States: *Invited · expires …*, *Active today / 3 days ago* (`~` and a tooltip when only browser use is known), *Not used yet*, *Removed …* (collapsed under **Removed (n)**).
- Every change confirms in one sentence that says the consequence; role changes and removal apply on every device at once.
- No explanatory paragraphs. Tooltips carry the rare detail.

## Admin page

- `<address>/admin`, bookmarkable, root or path-prefixed. Names the brain (`host` + path prefix) and the signed-in admin. Signed out: a key field (the same `GET /session` exchange as Connect; the browser keeps a session, never the key). Reader or writer: **Admins only.** with a way back.
- Invite: name or email (a label the admin recognizes), access, **Invite**. A retry after a lost response reuses the client `requestId`, so the server adds no second person. When the clipboard is blocked the result says **Copy this link** and selects the link in place.
- ⋯ menu: **Copy invite link** (while this visit holds it), **Invite link** / **New invite link** (replaces the open one), **Cancel invite**, **Sign out n devices** (browsers and the Mac app; an API key keeps working), **Copy API key** (only while this visit holds the secret, e.g. right after inviting), **Replace API key** (old one stops now; devices stay signed in), **Remove access**.
- Your own row: role fixed, no Remove. A bootstrap (setup) key shows a separate, non-editable **Setup key · Server config** row.
- Invite links and API keys live only in page memory; nothing is stored in browser storage, and the list from the server carries no secrets.

## In the Mac app

- Settings → Access keys → **Manage access** opens `/admin` in the app window. The local gateway serves it (`adminPageHtml(nonce, { companion: true })`) and forwards its calls to the selected remote brain with this Mac's saved access, so there is no sign-in. The name and invite links use the brain's own address, never the gateway's.
- The page registers as an app tab, sends generation and tab headers, and confirms brain switches and quitting once a change in flight has settled ([companion control](../../../integrations/macos-companion/gateway.docs.md)). Switching to another brain leaves for that brain's home; a new key or restarted service reloads the page. Links and keys shown so far are dropped in both cases.
- **Settings**, the native Settings… item and Back return to Settings. One sentence replaces the list for a local brain, a role without `manage_access`, access that no longer works, or a server too old for these routes.

## Invite page

- `<address>/invite#<code>`; the code stays in the fragment (never in a request URL, log or referrer) so the page can be reopened after installing the app. Names the brain. On a Mac: **Open in Mac app** first, **Continue in browser** second; elsewhere the order flips.
- Open in Mac app asks the server for a 10-minute handoff code (the invite stays unused) and opens `jumpybrain://invite?server=…&handoff=…`. Below it: the install command, and that opening the same link again after installing resumes the invitation.
- Continue in browser hands the code to the shell's existing `#invite=` flow, which keeps an already signed-in browser's identity and explains how to switch.
- **CLI or agent** is a collapsed disclosure: ask the admin for an API key, then the one command.
- A used, expired or cancelled link says so in one line with a way to the brain.

## Checks

`node --test test/hosted-admin.test.js` (stores, routes, pages) and `npx --package=playwright node scripts/hosted-admin-smoke.mjs` (Chromium, root and `/team` prefix; screenshots in `.local-pack/hosted-admin/`). In the Mac app: `node --test test/macos-companion-gateway.test.js` and `node scripts/electron-admin-smoke.mjs` (real Electron window; screenshots in `.local-pack/electron-admin/`).
