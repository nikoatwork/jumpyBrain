# Copy links to drawings and notes

The drawing toolbar and a note's Page actions now use the same **Copy link** button. Hosted links go to the exact drawing or note and use the recipient's existing access. The feedback is covered in source and queued for release.

## Outcome and verification

- [x] **Matching controls.** Both show the same link icon, keyboard-accessible label and clipboard feedback. The drawing toolbar still offers Copy mention for in-note references, and local Mac notes still offer Copy file path. The Page card wraps its actions to fit.
  - Proof: `npm run build`, the new [copy-link smoke](../../scripts/copy-link-smoke.mjs), and the note workspace and boards smokes passed. The added repeat-copy assertion reproduced a missing second confirmation on the initial implementation and passed after the fix.
- [x] **Hosted and Mac app links.** The clipboard URL preserves the hosted path prefix. A remote Mac brain uses its configured server address, including from the file tree's Copy link to file. A local brain copies an app link scoped to that brain and labels it as local to this Mac.
  - Proof: `npx --package=playwright node scripts/copy-link-smoke.mjs` passed through a reverse proxy and the real Mac gateway with disposable brains. A separate reader session could connect and open the copied drawing read-only and open the copied note. The check also covered denied clipboard access and a local note round trip. The existing shared note entry and folder explorer actions smokes passed.
- [x] **Review and close feedback.** Reviewed the source and test diff against `cb78a377`. All 59 selected tests in `browser-app-urls`, `architecture-boundaries`, `drawings` and `companion-browser` passed. `git diff --check` passed. Updated the [feedback index](../feedback.md) and [pending release notes](../todo/release-next.md).

## Limits

- Drawing URLs use the saved drawing name. A rename requires a fresh link. Note URLs use the note ID.
- The Chromium fixture used the real Mac gateway. The packaged Electron window and an invite-link sign-in followed by a deep link were outside the check.
- The existing `drawings-smoke.mjs` fails on both `cb78a377` and the changed tree because Chromium logs a frame unload permissions-policy warning. A temporary run filtering only that warning passed at 1280 and 390 px and in the Mac shell. The unfiltered smoke remains an [open follow-up](2026-12-10_tasks-feedback-follow-ups.md#december-4-feedback).

## Relevant files

- [Shared control and URL builder](../../src/adapters/http-server/browser-copy-link.ts), [drawing toolbar](../../src/adapters/http-server/drawings-view.ts), [note actions](../../src/adapters/http-server/notes-browser.ts) and [shell wiring](../../src/adapters/http-server/graph-page.ts)
- [Browser contract](../../src/adapters/http-server/browser.docs.md#copy-link), [URL tests](../../test/browser-app-urls.test.js), [clipboard smoke](../../scripts/copy-link-smoke.mjs) and [Page action checks](../../scripts/page-action-smoke-helpers.mjs)
