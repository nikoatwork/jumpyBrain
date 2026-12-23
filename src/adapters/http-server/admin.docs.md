# Hosted admin and invite pages

`admin-page.ts` renders two standalone pages for a hosted brain: `/admin` for admins and `/invite` for the people they invite. `claude-setup-page.ts` adds two more in the same frame (`standalonePageShell`): `/admin/claude` and `/claude`, for [connecting Claude](#claude-setup-pages). All are public, content-free HTML (nonce CSP, `Referrer-Policy: no-referrer`) composed from the shared tokens and primitives, with one small inline script each and no editor bundle. The server authorizes every request; the pages only present. Routes and payloads: [protocol](../../../docs/shared-memory-protocol.md#admin-page-routes-get-accesspeople-post-accesspeople-patch-accessid-post-accessidkey).

## Responsibilities

- Render the content-free `/admin`, `/invite`, `/admin/claude` and `/claude` pages for a hosted brain, root or path-prefixed, with a nonce CSP and no referrer.
- Present people, invites, roles, devices and last use from the admin routes; keep invite links and API keys in page memory only.
- Hand an invite to the Mac app through a short-lived handoff code, or to the browser shell's `#invite=` flow.

## Non-responsibilities

- Authorization: the server checks `manage_access` on every admin read and change; the pages only present.
- Storing secrets, sessions or last use: those belong to [access control](../access-control/access-control.docs.md).
- Mac app credential handling after the handoff, which belongs to [Electron invites](../../../integrations/electron/electron.docs.md#invites).
- The MCP endpoint and Claude sign-in (OAuth routes, grants): [MCP adapter](../mcp/mcp.docs.md) and access control. The Claude pages only present them.

## Design rules

Owner direction 2026-12-15: low on text, opinionated, visually aligned with the app.

- One action per intent. **Invite** creates the person and copies the link; the link, expiry and a Copy button stay right below it. No setup instructions on the page. Exception (owner decision 2026-12-21): the two [Claude setup pages](#claude-setup-pages) carry short, concrete setup steps; `/admin` itself stays lean and only links to them.
- Fixed vocabulary: **Can view** (`reader`), **Can edit** (`writer`), **Admin**. New invites start at Can view.
- One row per person: name, state, role, a ⋯ menu. States: *Invited · expires …*, *Active today / 3 days ago* (`~` and a tooltip when only browser use is known), *Not used yet*, *Removed …* (collapsed under **Removed (n)**).
- Every change confirms in one sentence that says the consequence; role changes and removal apply on every device at once.
- No explanatory paragraphs. Tooltips carry the rare detail.

## Admin page

- `<address>/admin`, bookmarkable, root or path-prefixed. Names the brain (`host` + path prefix) and the signed-in admin. Signed out: a key field (the same `GET /session` exchange as Connect; the browser keeps a session, never the key). Reader or writer: **Admins only.** with a way back.
- Invite: name or email (a label the admin recognizes), access, **Invite**. A retry after a lost response reuses the client `requestId`, so the server adds no second person. When the clipboard is blocked the result says **Copy this link** and selects the link in place.
- ⋯ menu: **Copy invite link** (while this visit holds it), **Invite link** / **New invite link** (replaces the open one), **Cancel invite**, **Sign out n devices** (browsers, the Mac app and connected Claude apps, counted from `devices` plus `claudeApps`; an API key keeps working), **Copy API key** (only while this visit holds the secret, e.g. right after inviting), **Replace API key** (old one stops now and Claude apps disconnect; browsers and the Mac app stay signed in), **Remove access**.
- Your own row: role fixed, no Remove. A bootstrap (setup) key shows a separate, non-editable **Setup key · Server config** row.
- Invite links and API keys live only in page memory; nothing is stored in browser storage, and the list from the server carries no secrets.

## In the Mac app

- Settings → Access keys → **Manage access** opens `/admin` in the app window. The local gateway serves it (`adminPageHtml(nonce, { companion: true })`) and forwards its calls to the selected remote brain with this Mac's saved access, so there is no sign-in. The name and invite links use the brain's own address, never the gateway's.
- Settings → MCP → **Connect Claude** opens `/claude` in the same window. Admins can also reach `/admin/claude` from **Manage access**. The app renders both pages locally with the same setup controls and steps as the hosted pages. For a remote brain the app uses the server’s `mcp.publicBaseUrl` from `/capabilities` or the saved server URL, preserving its prefix. A server without `mcp` gets an update prompt. A local folder gets a hosted-brain explanation.
- The admin and Claude pages share `accountPageShell`. Each registers as an app tab, sends generation and tab headers, and confirms brain switches and quitting once a change in flight has settled ([companion control](../../../integrations/macos-companion/gateway.docs.md)). Switching to another brain leaves for that brain's home; a new key or restarted service reloads the page. Links and keys shown so far are dropped in both cases.
- **Settings**, the native Settings… item and Back return to Settings → Access keys from the admin page and Settings → MCP from either Claude page. One sentence replaces the list for a local brain, a role without `manage_access`, access that no longer works, or a server too old for these routes.

## Invite page

- `<address>/invite#<code>`; the code stays in the fragment (never in a request URL, log or referrer) so the page can be reopened after installing the app. Names the brain. On a Mac: **Open in Mac app** first, **Continue in browser** second; elsewhere the order flips.
- Open in Mac app asks the server for a 10-minute handoff code (the invite stays unused) and opens `jumpybrain://invite?server=…&handoff=…`. Below it: the install command, and that opening the same link again after installing resumes the invitation.
- Continue in browser hands the code to the shell's existing `#invite=` flow, which keeps an already signed-in browser's identity and explains how to switch.
- **CLI or agent** is a collapsed disclosure: ask the admin for an API key, then the one command.
- A used, expired or cancelled link says so in one line with a way to the brain.

## Claude setup pages

Same frame, vocabulary and sign-in as `/admin`. The browser exchanges a key for a session via `GET /session`. The Mac app uses the saved connection. One small inline script each, all dynamic text set as text. In a browser the address is `location.origin` + path prefix, or the configured `--public-base-url` (embedded as escaped JSON) so it matches the address MCP sign-in names. Plan: [org MCP access](../../../tasks/done/2026-12-21_tasks-org-mcp-access.md).

- **`<address>/admin/claude`**, admins only (`manage_access`; others: **Admins only.** with a link to their own page). Connector URL `<address>/mcp` with Copy; steps for claude.ai and Claude Desktop (Team or Enterprise: an owner adds it once under Organization settings → Connectors → Add → Custom → Web; Pro or Max: Connectors → Add → Add custom connector; each person then clicks Connect and signs in to the brain); Claude Code: `claude mcp add --transport http --scope user jumpybrain <address>/mcp`, then sign in from a session with `/mcp`, with the API key `--header "Authorization: Bearer …"` variant collapsed; one line on roles; the personal page link with Copy, to send to people. Reached from **Connect Claude** beside the admin's name on `/admin` in both the browser and the Mac app.
- **`<address>/claude`**, any signed-in person: name and role, one line on what Claude can do for them (Can view: search and read; Can edit/Admin: also save), connector URL, the steps for one person, and **Connected Claude apps** from `GET /oauth/grants` (name, connected date, last use) with **Disconnect** (`DELETE /oauth/grants/<id>`) after a one-sentence confirm. A brain without those routes (404) says *Not available on this brain yet.* and the rest of the page works. Admins also see **Set up for everyone**. Reached from **MCP → Connect Claude** in the browser’s Connection settings and Mac app Settings, and from the toast after accepting an invite in the browser.
- A warning callout appears when the address is not public HTTPS on the standard port (`http`, an explicit port, localhost, private IPs, `.local`): claude.ai and Desktop cannot reach it; Claude Code still can.
- Claude UI paths were checked against Anthropic's help article on custom connectors and the Claude Code MCP docs on 2026-12-21; recheck them when Claude's settings move.

## Checks

`node --test test/hosted-admin.test.js` (stores, routes, pages) and `npx --package=playwright node scripts/hosted-admin-smoke.mjs` (Chromium, root and `/team` prefix; screenshots in `.local-pack/hosted-admin/`). Claude pages: `node --test test/claude-setup-pages.test.js` and `npx --package=playwright node scripts/claude-setup-smoke.mjs` (Chromium, root and `/team`; invite toast, entries, grants list and Disconnect against the routed contract, console errors; screenshots in `.local-pack/claude-setup/`). In the Mac app: `node --test test/macos-companion-gateway.test.js` and `node scripts/electron-admin-smoke.mjs` (real Electron window; screenshots in `.local-pack/electron-admin/`).
