# Never trap the user behind the quit/switch save barrier

Priority: P1. Completed in source on 2026-12-18. Pending release.

## Evidence

- Beta feedback received 2026-12-18 08:55 UTC (app 0.3.35, Mac app, local brain, one writer, no agents). The person was inserting `[[ ]]` links. Navigation then said it was busy, opening links stopped working, and Quit refused with "The change did not complete…". They had to force quit.
- Diagnostics (`companion: true`, `view: note`, connected): two gateway `switch_rejected 409` failures at 08:53:55 and 08:53:59, with browser `ack ok`, `document_read ok` and `search ok` between them. No failed save or conflict event in the session.
- Earlier the same morning: `[[entrepreneur]]` failed with "Several pages share this title", then the same navigation-busy message.
- Related: [local title false conflict](2026-12-18_tasks-local-title-false-conflict.md) (already on master). Merging pages that share a title is a separate task on another branch.

## Tasks

- [x] Reproduce the refusal through the real Mac gateway path (`companion: true`) in Chromium, and find what made the tab refuse with no failed save.
- [x] Fix the stuck state: a linked page that cannot be created must not hold a saved note, navigation or the barrier.
- [x] Make the barrier say why it refused: a reason code per tab in diagnostics, and the note's name for the app's dialog.
- [x] Mac app: when Quit cannot confirm every save, ask the user. Offer Show note, Quit anyway or Cancel. Quit anyway preserves unsaved text first. An unresponsive tab gets the same dialog after the barrier's timeout.
- [x] Bring the preserved drafts back after relaunch.
- [x] Regression tests (reference creation, barrier and coordinator, quit flow, draft preservation, timeout), a Chromium smoke, and the native desktop smoke.
- [x] Docs, release note, changelog; archive.

## Cause

- **Reproduced** (Chromium against the production companion gateway, `scripts/ux-quit-trap-smoke.mjs` on the unpatched build). Two pages share the title "Entrepreneur". You type `[[Entrepreneur]]` in a note, and the note saves. Automatic page creation calls `ensure-title`, which answers `200 {status: "ambiguous"}`. That logs as an ordinary ok request. `reference-creation.ts` keeps the entry with an error, and `saved()` then returns false for as long as the entry exists. Two callers treated that false as "not safe to leave":
  - `requestEditorNavigation` refused every navigation away from the note: sidebar, links and references. A refused reference open showed "Save failed or navigation is busy…", although no save had failed.
  - The switch/quit barrier (`companionBarrier`) acknowledged `ok: false`. The coordinator refused with `save_blocked`, which diagnostics alias to `switch_rejected`. The browser `ack` request itself returns 200, which is the `ack ok` seen between the two refusals. The app then showed "jumpyBrain is still running", and every retry of Quit failed the same way. No override existed, so force quit was the only way out.
  - The only explanation was a red callout under the page name at the top of the note, saying "Retry page creation or edit the reference before leaving this note".
- **Inferred, not proven:** that the 08:53 report hit exactly this. The diagnostic signature matches: refusals without any failed save, and an `ack` between two Quit attempts. The same person reported the ambiguous `[[entrepreneur]]` case that morning. The 08:55 report does not name the link. Any failed or unconfirmed creation causes the same trap, including a lost `ensure-title` response. It is also inferred that the callout was off screen while they wrote further down. Build 0.3.35 did not record the barrier reason, so the exact blocker in their session is unknown.
- **Not found:** a sidebar, polling or WebSocket race. A hidden tab or window holding a draft would refuse the same way, and now names itself as unresponsive.

## Fix

- `reference-creation.ts` adds `hasRequestInFlight()`. Only an admitted `ensure-title` request still in flight holds navigation, unload protection, the restart check and the barrier. A refused or failed creation keeps its callout and **Retry page creation**, but leaving is allowed: the note is saved and the `[[link]]` stays in the Markdown. Leaving shows "The page “X” was not created. The link stays in your note…". Callout text: "Your note is saved, and the link stays in it."
- `graph-page.ts` records why navigation was refused. A refused reference or link open now says what to do (not saved yet, drawing not saved, finish typing, open action, app saving all tabs, or another page still opening) instead of "Save failed or navigation is busy". The only changes in `notes-browser.ts` are those two message calls and the callout text, so the parallel same-title branch merges cleanly.
- Barrier (`companion-browser.ts`): a refusing tab sends `blocker: {reason, title?, documentId?}`. The reason is a fixed code: `unsaved`, `drawing_unsaved`, `board_pending`, `action_busy`, `note_creating`, `note_loading`, `navigation_busy` or `reference_pending`. The refusing tab keeps its own message on screen ("This note has changes that are not saved yet…") instead of the generic one. The browser records an `ack` failed event with the code.
- Coordinator and gateway: refusals return `error.details: {reason, tabs}`. A timeout names every silent tab as `tab_unresponsive`, and a closed tab is `tab_left`. `onRefusal` records a gateway `switch`/`shutdown` event with the code. Titles go only to the native caller, never into diagnostics. New native shutdown action `force` closes admission without a barrier.
- Electron (`lifecycle.mjs`, `application.mjs`, `desktop-host.mjs`): `desktopControl` keeps the error code and details. A host that does not answer becomes code `timeout`. On `save_blocked`, `save_timeout`, `tab_left` or `timeout`, the app asks **Some work is not saved yet**, lists each note or window, and offers **Show note**/**Show window**, **Quit anyway** or **Cancel**. Show and Cancel keep the app running, and Show focuses the editor. Quit anyway works in this order:
  1. Read each responsive window's unsaved note through the read-only `companionUnsavedDrafts()`, with a three-second bound.
  2. Write each draft as a private Markdown copy (file 0600, folder 0700) to `<support>/Recovered drafts/<date time> <title>.md`, with a header naming the note, its ID and the brain.
  3. Flush the editor's stored drafts (browser storage) to disk.
  4. Send `force`, then destroy the windows without their draft prompts.
  5. Cancel any pending update relaunch, then stop the host.
  Electron records `shutdown` events: the reason code, then `drafts_preserved`/`drafts_unavailable` and `forced`.
- Restore: the next editor launch shows **Recovered drafts**, once, with **Show recovered drafts** (reveals the file) or **Later**. Opening the note shows **Recover draft** from the editor's stored draft. That mechanism already existed and is now flushed before quitting.
- Design choice: copies go to app support, not into the note or brain. Writing a draft into canonical Markdown would bypass the live editor's conflict protection, and agents and indexes would read it. A local single writer gets the same protection for real external changes as before. External edit and conflict detection is unchanged.

## Verification

Base `210964ea` plus this change, built with `npm run build`.

- `node --test test/companion-browser.test.js test/notes-browser.test.js test/daily-notes-browser.test.js test/diagnostics.test.js test/macos-companion-gateway.test.js test/companion-live-gateway.test.js test/desktop-lifecycle.test.js test/reference-creation.test.js test/desktop-system-messages.test.js test/companion-connection-ux.test.js test/architecture-boundaries.test.js test/package-footprint.test.js test/editor-session.test.js test/collaboration-editor.test.js`: 160/160 pass. New tests:
  - reference creation: a refused or failed creation leaves nothing to wait for; only an admitted request is in flight.
  - barrier: a refused ack names its reason and note; a failed linked page never refuses a saved note; a busy navigation reports `navigation_busy`.
  - coordinator: refusal details, sanitized titles and IDs, unknown reasons, a timeout naming the unresponsive tab, diagnostics getting codes only, and `forceShutdown`. Gateway route: a native prepare refused with `navigation_busy` details.
  - quit flow: Cancel and Show keep running. Quit anyway runs preserve → force → destroy → cancel restart → flush → stop → exit for `save_blocked`, `save_timeout` and `timeout`, even when the updater refuses. `switch_busy` keeps the old error path. Dialog lines. Draft copies: content verbatim, private modes, offered once, kept on disk.
- New `npx --package=playwright node scripts/ux-quit-trap-smoke.mjs`: PASS, 5 checks.
  - An ambiguous `[[Entrepreneur]]` saves the note; leaving works, with the notice; the quit barrier confirms the clean tab.
  - A note whose save truly failed (injected edit rejection) is named in the 409 details, keeps its own message, and `companionUnsavedDrafts()` returns its text.
  - A registered tab that never answers times out as `tab_unresponsive`.
  - On the unpatched build (temporary detached checkout of `210964ea`) it fails at "navigation must not be refused for a saved note". `--expect-trap` reproduces the refusal: `{trapped: true, status: 409, code: "save_blocked"}`.
- `node scripts/unified-desktop-smoke.mjs --resources <scratch Resources>`: normal, crash and recovery all PASS. The scratch Resources hold the signed host from the existing local pack (re-signed ad hoc by the smoke) and a runtime that links to this worktree's build. It runs the production application lifecycle:
  - Blocked quit → dialog naming “Elsewhere” → Show note → app and window keep running.
  - A real failed save (notes folder made read-only) → Quit anyway → `Recovered drafts/<stamp> Quit fixture.md` contains the unsaved words and note ID; the note file is unchanged.
  - Relaunch → the **Recovered drafts** offer, then **Recover draft** visible on the note with the draft body.
- Regression smokes: `node scripts/electron-smoke.mjs` PASS (production Electron window and gateway). `multi-brain-companion-smoke.mjs` PASS (8 checks, including the blocked switch with an unconfirmed hosted draft). `ux-uncertain-save-smoke.mjs --kind accepted-body` and `--kind rejected-body` at 1280 PASS. `ux-title-rename-smoke.mjs` PASS.

## Limits

- The installed, signed Mac app was not driven. The native evidence comes from the production application lifecycle in the unified smoke, with the existing local pack's host and this worktree's runtime, and from the Electron smoke window.
- That the reporter hit the ambiguous-title case (and not another failed creation) is inferred from the diagnostics and the morning report.
- A window that does not answer cannot hand over its text. Quit anyway then keeps only the editor's stored draft, which the editor writes on input; no plain copy is written for it. Drawings and boards are named in the dialog, but no copy is written for them.
- Quit anyway during **Relaunch to apply update** cancels that relaunch, so the update is not installed. Download it again later.
- The leaving notice can appear next to the reference's own message when you click the very link whose page failed to be created.
- The parallel same-title branch changes how `[[ambiguous title]]` resolves. This fix holds either way, because any failed creation no longer blocks.
