# Stop false conflicts when renaming a page

Priority: P1. Completed in source on 2026-12-18. Pending release.

## Evidence

- Beta feedback received 2026-12-18 07:44 UTC (app 0.3.35, Mac app, local brain): changing the title leads to unsaved changes, with no other writer.
- Attached diagnostics hold one relevant event seconds before the report: browser `save`, `warn`, outcome `unconfirmed`, code `conflict`, `companion: true`, `view: note`, connected. No recovery event comes before it.
- Earlier, similar fix: [new-note false conflict](2026-11-17_tasks-new-note-false-conflict.md).

## Tasks

- [x] Reproduce in Chromium against a local server: Enter, Tab, typing in the body right away, renaming twice quickly, and renaming through a name another page uses.
- [x] Find and fix the root cause without weakening real conflict detection.
- [x] Add a regression test at the lowest level that catches it.
- [x] Add a Chromium check of the real flow, plus a step in the Electron rename smoke.
- [x] Record cause, fix, verification and limits; archive; add a release note.

## Cause

- **Reproduced:** the page name autosaves 35 ms after each keystroke, so every intermediate name is published. The server checks each new name against the other pages, ignoring case, and refuses `duplicate_title` when another page already has it. Nothing is written. The editor's title-request handler (`collaboration-editor.ts`) treated every refusal as a conflict. It locked the note into **Changes need review**, and the toast said "Your changes haven't been saved". Later keystrokes could not recover it. Typical gestures: backspacing "Project plan" through "Project", retyping a name from scratch, or typing "project PLAN" when a page "Project" exists. Each one ended in `conflict` on the unpatched build, both in Chromium and in the real Electron window going through the Mac gateway.
- **Not reproduced:** Enter, Tab, typing in the body straight after the name, and quick double renames all saved cleanly before the fix. The epoch and revision checks on `title` showed no single-writer race.
- **Inferred, not proven:** that this caused the reported case. The diagnostic signature matches: a live request refusal sets the conflict without a recovery event, and the browser maps that state to `unconfirmed`/`conflict`. Build 0.3.35 predates the gateway's live-failure logging, so the actual refusal code was not recorded. The report does not name the pages involved.

## Fix

- `collaboration-editor.ts`: a `duplicate_title` refusal of an ordinary rename is now validation, not a conflict. The name stays pending, and the state shows `titleError: "duplicate_title"`. The same name, including surrounding spaces, is not resent on autosave. The next different name publishes normally, and body edits keep saving. An explicit save barrier (Enter, blur, navigation, `flush`) rechecks the refused name once, so it saves if the other page has been renamed since. Until then the barrier returns false, as it does for a blank name.
- `live-editor-session.ts` exposes the code as `saveErrorCode`. `notes-browser.ts` shows **Another page has this name** in the save label, and the field gets `aria-invalid` from the existing check. The rename flow itself is unchanged, apart from one line in the save label.
- Unchanged: every other title refusal (`precondition_failed`, `source_conflict`, `title_conflict`, `epoch_changed`, unconfirmed or offline) and a `duplicate_title` on a reviewed restoration still go to review. An external file change or removal is still detected.
- Not in scope: the parallel "merge pages that share the same title" work, and the separate question of whether intermediate names should be written to disk at all.

## Verification

Base `e162452f` plus this change, built with `npm run build`.

- `node --test test/editor-session.test.js test/collaboration-editor.test.js`: 36/36 pass. New: "a name another page uses while typing is validation, never a conflict". It fails on the unpatched source with `actual: 'conflict'`. Also new: "a refused rename that is not about the name still needs review", for `precondition_failed`, `source_conflict` and `title_conflict`.
- New `npx --package=playwright node scripts/ux-title-rename-smoke.mjs`: pass. It covers typing through another page's name and stopping at a used name (inline message, `aria-invalid`, Enter recheck, body still saving, then a new name saving). It also covers Enter, Tab, a quick double rename, the other page being left untouched, and an external file removal that still needs review while keeping the typed name. On the unpatched build it times out stuck in conflict.
- `node scripts/electron-smoke.mjs --title-rename`, real Electron window and Mac gateway, with a new step that types "Taken page" one character at a time while a page "Taken" exists: pass. Unpatched: fails with "Changes need review".
- Regression checks: `ux-uncertain-save-smoke.mjs --kind accepted-title --width 1280` pass, `ux-update-feedback-smoke.mjs` pass at 1280 and 390, and `test/package-footprint.test.js` plus `test/architecture-boundaries.test.js` 22/22 pass.
- An exploratory scratch script ran seven gestures before and after the fix: three conflicts became zero.

## Limits

- The packaged, signed Mac app was not installed or driven. The native evidence comes from the repository's Electron smoke window and the production gateway.
- That this is the reporter's exact gesture is inferred from the matching diagnostic signature. Their pages were not available.
- When the typed name matches another page, the label flashes **Another page has this name** for one keystroke before the next name saves. Intermediate names are still written to the file, as before.
