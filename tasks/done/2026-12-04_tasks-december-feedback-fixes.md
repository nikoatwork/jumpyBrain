# December 4 feedback fixes

Two beta feedback emails received 2026-12-04 (exact IDs in the [email index](../feedback.md)). The owner asked to check feedback and implement it in the same request.

## Outcome

Both reports are fixed in source. Released in [v0.3.33](releases/v0.3.33.md).

## 1. Pages created from `[[ ]]` show no editor mark (Dec 4, 09:21 UTC)

Report: a page created from a `[[Missing title]]` reference in the editor shows neither the agent nor the person mark in the sidebar, as if nobody had created it. A diagnostics file was attached; the cause was found in source, so it was not needed.

Cause: `POST /memories/all/ensure-title` accepted only `title` and wrote the blank page without a declared actor. With no `creator_*`/`last_editor_*` frontmatter, the attention packet has no `editor`, so the sidebar leaves the mark empty. New note already sent `actor: browserActor`.

- [x] The route accepts an optional declared `actor`, validated like other writes (invalid → 422 `invalid_actor`, nothing created). `ensureServerMemoryTitle` stamps it as creator and last editor on creation only; finding an existing page never restamps it. Requests without an actor still create the page (older clients).
- [x] All three browser callers send `actor: browserActor`: click-to-open of a missing reference, save-time reference creation and map Create page. The read-only `resolve-title` call is unchanged.
- [x] Tests: new HTTP case in `test/missing-reference-pages.test.js` (invalid actors, creator/last-editor fields, no restamp, anonymous fallback); `test/notes-browser.test.js` asserts the request body.
- [x] `scripts/missing-reference-pages-smoke.mjs` activation now asserts `creator_kind`/`last_editor_kind: human` in the created file before any edit and, on desktop, the person mark on the sidebar row, through the real Mac gateway.

Existing pages created this way stay unmarked until someone edits them.

## 2. Drawings get their own sidebar mode (Dec 4, 09:23 UTC)

Report: Drawings should replace the notes section of the sidebar instead of sitting in a disclosure above it, reusing the edited-date grouping. Top and bottom of the sidebar stay the same; Home stays notes; the Drawings icon stays active while its list shows.

Decisions (interpreting the report; the owner can change them):
- The library region has two modes: Pages (default) and Drawings. The brand row, tool row and footer are unchanged.
- The Drawings icon (`aria-pressed`) switches the library to Drawings without navigating; pressing it again returns to Pages. Home keeps `aria-current` but loses its pressed look while Drawings shows. Opening a drawing selects Drawings mode; navigating anywhere else (Home, a note, the map, a board) returns to Pages.
- Drawings mode lists every drawing, newest edit first, with the same Today / This week / Earlier captions and age lane as pages, under a header with the count and New drawing. The five-row preview and Show all are removed because the region scrolls.
- Mode is tab-local and resets to Pages on a brain/credential scope change.

- [x] `drawings-view.ts`: mode state replaces the disclosure; page-style rows with group captions and ages (updated in place to keep focus); list refresh on window focus while shown. `:root[data-sidebar-mode="drawings"]` CSS in `notes-browser.ts` hides boards, Pages and Settled. `sidebarPageGroup`/`sidebarPageAge` are exported from the browser bundle and passed in as the host's `recency`.
- [x] Updated `scripts/drawings-smoke.mjs` (mode switch by click and keyboard, kept tool/footer controls, Home returns to Pages, open drawing keeps the mode, all seven rows with one Today caption and ages), `scripts/server-role-access-smoke.mjs` and `test/drawings.test.js`. Docs: [browser docs](../../src/adapters/http-server/browser.docs.md#drawings).
- [x] Chromium screenshots at 1280 px light and 390 px dark checked: Drawings pressed, Home not highlighted, Pages/Settled replaced, footer intact.

## Verification

Tested on the working tree over `b4ec8487`, built with `npm run build`.

- `node --test test/drawings.test.js test/notes-browser.test.js test/missing-reference-pages.test.js test/browser-app-urls.test.js test/architecture-boundaries.test.js`: 121 passed.
- `npx --package=playwright node scripts/server-role-access-smoke.mjs`: passed.
- `npx --package=playwright node scripts/drawings-smoke.mjs`: every drawings assertion passes (proof, 1280 px, 390 px, Mac gateway with local and read-only remote brain). The final console-error check fails on Chromium `Permissions policy violation: unload` warnings raised inside the Excalidraw frame. The same failure occurs on clean `b4ec8487` (27 warnings), so it predates this change. A run that ignored only that warning passed completely.
- `npx --package=playwright node scripts/missing-reference-pages-smoke.mjs`: 12 of 14 pass, including both activation scenarios with the new attribution checks. The two `read-only-no-creation` scenarios fail identically on clean `b4ec8487`: their admin-key remote profile became writable when server roles replaced device write restrictions (v0.3.27).

Limits: not run in the packaged Electron app (`node scripts/drawings-electron-smoke.mjs` still clicks `#open-drawings` and New drawing, which this change keeps). Safari/Firefox untested. Both pre-existing smoke failures are recorded in [residual follow-ups](2026-12-10_tasks-feedback-follow-ups.md).
