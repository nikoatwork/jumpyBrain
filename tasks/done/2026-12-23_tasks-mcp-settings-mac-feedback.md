# Shared MCP setup and Mac feedback

Completed December 23, 2026 on local master, following [hosted MCP](2026-12-21_tasks-org-mcp-access.md). Included in [pending notes](../todo/release-next.md).

- [x] Share **MCP → Connect Claude** in web Connection settings and Mac Settings. The same personal and admin pages offer the URL, instructions and app management. Mac uses saved access, the remote public address or profile URL, and the same switch and quit handling as Manage access. Local folders explain the hosted requirement. Older servers prompt for an update. The Mac gateway only adds grant listing and personal disconnect, with no MCP or OAuth login proxy.
- [x] Check [feedback](../feedback.md) at 2026-12-23T08:31:07.210Z. Received non-spam, no date bounds, both pages complete. Matched all 90 genuine IDs after excluding two synthetic tests. Read both new reports in full. Neither was deferred.
- [x] Keep checkboxes in place. In a long note with a blank first line, the first click scrolled from 3272 to 183 px on the unchanged 6ca4a35b. Both the toggle and save acknowledgement used to reapply an offscreen caret. They now leave the DOM selection alone. Repeated clicks, Space and Enter held at 3272 px on Mac gateway and web, with matching focus, checked state and saved Markdown.
- [x] Turn off spellcheck for the Mac editor window and note body. The browser keeps its own spelling controls. Verified the window option and editor flag, without a manual check against a personal dictionary.

## Checks

Tested the integrated changes in this commit on top of 6ca4a35b, with disposable roots. Node 26.7.0, QMD 2.8.3, macOS 15.7.7 arm64.

- `npm run build` and `git diff --check` passed. 114 focused Node tests passed with `node --test` across macos-companion-gateway, mcp-http, mcp-oauth, claude-setup-pages, electron-live-network, electron-host, electron-invite-handoff, hosted-admin, browser-session, package-footprint, companion-browser, extensions-browser, collaboration-editor, editor-source-map and editor-markdown.
- Chromium passed `claude-setup-smoke.mjs`, `hosted-admin-smoke.mjs`, `ux-task-scroll-smoke.mjs` and `note-lifecycle-smoke.mjs`. The hosted admin checks used the prior build with identical admin code. Root and /team setup, real grant revocation and role enforcement passed.
- `npm run desktop:pack`, `npm run smoke:desktop`, `node scripts/electron-admin-smoke.mjs` and `npm run smoke:electron` passed. Verified native Settings search, saved access, remote prefix, admin links, return, local, older server and brain switching. Inspected both hosts’ setup screenshots.
- Additional `collaboration-editor-smoke.mjs` passed the isolated and shipped intent cases then timed out waiting for conflict at `scripts/collaboration-intent-proof.mjs:136`. The isolated restart proof also timed out on a clean archive of 6ca4a35b. This pre-existing restart case remains unverified. No live hosted deployment or Claude Desktop or claude.ai account test.
