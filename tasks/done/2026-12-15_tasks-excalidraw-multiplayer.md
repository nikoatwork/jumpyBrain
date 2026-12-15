# Live multiplayer for Excalidraw drawings

Priority: P1. Status: done 2026-12-15. Planned 2026-12-12.

## Outcome

Drawings are live and multiplayer. Each open drawing has one server-authoritative room (`src/app/drawings/live.ts`) on the existing `/ws` protocol 2. Browsers and the Mac app send changed elements only. They merge with Excalidraw's own rule: higher `version` wins, and on a tie the lower `versionNonce` wins. Deletions are tombstones. Remote changes are applied without remounting the editor. The canonical `.excalidraw` file is written back 2 s after the last change, at most 10 s after the first, when the last person leaves and on shutdown. Agent and CLI saves, HTTP PUT/PATCH/DELETE and edits made to the file directly merge three ways into an open room instead of conflicting. The conflict dialog ("Load newer version" / overwrite) and the HTTP autosave path are gone. Offline, the canvas is read-only with a banner. People see each other's cursors, selections and names.

Tested snapshot: working tree on `master` at `78c00ce6` plus this change, 2026-12-15.

## Decisions

Made on the owner's behalf while working unattended:

- Local brains use the same online live path as hosted brains (there is no offline case locally).
- Flush cadence: 2 s quiet, 10 s maximum, plus last leave and server shutdown.
- The shell no longer autosaves drawings over HTTP. HTTP and CLI whole-scene writes remain for agents and merge three ways into an open room.
- A whole-scene write into an open room must carry an `If-Match` hash that the room itself wrote (the last 16 are kept). Otherwise it gets `drawing_conflict`, as before.
- An agent's delete applies even if a person edited that element after the agent's base. This is simpler, and the person can undo.
- Edits made to the file directly (another editor, a git checkout, the CLI without a server) are merged three ways into the room instead of starting a new epoch. The epoch changes only when a room is reloaded or the server restarts.
- Leaving a drawing waits up to 5 s for unsynced edits. A second attempt leaves anyway.
- In the Mac gateway `drawing.pointer` is a read: readers may show their cursor. `drawing.update` and `drawing.files.put` are writes.
- Images are capped at 2.5 MB each so that one image always fits a `/ws` frame.
- The canvas background is the one shared scene setting. Grid and view settings stay per person. A whole-scene write changes the background only if it differs from the background of its base.
- Opening a legacy drawing never writes it. Missing versions and order keys are filled in memory and reach the file with the next real edit.
- Local brains in synced folders (iCloud/Dropbox) are out of scope.
- 2.6 (interim HTTP merge) was skipped because 3.0 landed. 7.2 needed no code change: a sync migrate PUT merges into an open room or gets `drawing_conflict` and is skipped, as before.

## Tasks

- [x] 1.0 Protocol (`src/adapters/live/`, contract in `src/app/drawings/`)
  - [x] 1.1 `drawing.open`, `drawing.update`, `drawing.files.put`, `drawing.files.get`, `drawing.pointer`, `drawing.close` on protocol 2 (additive).
  - [x] 1.2 Events `drawing`, `drawing.presence`, `drawing.files`, `drawing.saved`, `drawing.renamed`, `drawing.deleted`. An epoch change is answered with `drawing_epoch`, and the client reopens from a snapshot.
  - [x] 1.3 Bounds in `DRAWING_LIVE_LIMITS`: 5,000 elements per update, 50,000 per room, 32 people per room, 16 rooms per connection, 20 files per request, 2.5 MB per image, pointer at most every 40 ms per client. Writer role is required for `update` and `files.put`.
  - [x] 1.4 `validDrawingSnapshot` in the browser session, with a round-trip test in `test/live-wire-contracts.test.js`.
  - Proof: `node --test test/drawings-live.test.js test/live-wire-contracts.test.js` passes. The `/ws` test opens two sockets, co-edits and checks the reader refusal (`read_only`).
- [x] 2.0 Server: drawing hub
  - [x] 2.1 Pure merge in `src/core/drawings/merge.ts`. The parity test runs the package's own `shouldDiscardRemoteElement` on shared fixtures.
  - [x] 2.2 Room: lazy load and normalization, membership, sequence, released after the last person leaves and the file is written.
  - [x] 2.3 Updates: stale elements dropped, accepted ones broadcast to the others only, reply `{epoch, seq, accepted, stale}`.
  - [x] 2.4 Files stored once per id, add-only, ids broadcast, missing ones fetched in chunks. The 4 MiB canonical limit stays; an oversize write reports a save error.
  - [x] 2.5 HTTP PUT/PATCH/DELETE and `/_backend/call saveDrawing` go through the room when one is open. `If-Match` is checked as before when none is.
  - [~] 2.6 Skipped: not needed, see Decisions.
  - Proof: `test/drawings-live.test.js` covers merge parity, ties, order keys, the three-way diff, broadcast and echo suppression, images, agent save plus external edit, rename and delete, and the last-leave release.
- [x] 3.0 Clients
  - [x] 3.1 The frame tracks sent and acknowledged versions and sends changed elements, including tombstones, about every 60 ms.
  - [x] 3.2 Remote changes use `reconcileElements` and `updateScene` with `CaptureUpdateAction.NEVER`. There is no remount, so undo, selection and the viewport survive.
  - [x] 3.3 The shell owns the socket (`drawing-live-session.ts` on `createCollaborationClient`). The frame talks to the shell over the host bridge only.
  - [x] 3.4 The conflict dialog and the reload and overwrite buttons are removed. Errors for size, permission and connection remain.
  - [x] 3.5 Electron: a real-app check (the old electron drawing smoke, recovered from history and run once without committing it) shows a local drawing saved. The gateway forwards drawing methods, readers are refused writes, and switching brains disposes rooms with the connection.
  - Proof: `npx --package=playwright node scripts/drawings-multiplayer-smoke.mjs` passes. The test in `test/companion-live-gateway.test.js` passes.
- [x] 4.0 Persistence and canonical write-back
  - [x] 4.1 Debounced flush through the hash-checked atomic store and write queue. The canonical file holds non-deleted elements only.
  - [x] 4.2 Tombstones live in room memory. A file the room did not write is merged three ways (see Decisions); a stamp check notices it within 2 s.
  - [x] 4.3 Rename and delete write pending edits first, then broadcast `drawing.renamed`/`drawing.deleted`. Mention rewriting is unchanged.
  - [x] 4.4 The header shows "Synced" when the server accepted the edits and "Saved" when the file is written.
  - Proof: room tests in `test/drawings-live.test.js`. The smoke sees the canonical file about 2.3 s after the two browsers converge.
- [x] 5.0 Online-only mode
  - [x] 5.1 No drawing scene is kept in localStorage or IndexedDB. Offline shows "Reconnecting… Edits are paused until the connection is back." and a view-mode canvas.
  - [x] 5.2 Reconnect applies the snapshot, resends unacknowledged local edits, and drops acknowledged elements missing from the snapshot. This deliberately replays drawing edits, which is safe because the merge is idempotent; notes keep their stricter rule.
  - [x] 5.3 Local brains use the same path. Synced folders are out of scope.
  - Proof: the smoke's offline, reconnect and server-restart sections pass. It checks that no drawing data is in localStorage.
- [x] 6.0 Presence and cursors
  - [x] 6.1 Collaborators carry name, colour, pointer, selection and idle state. `isCollaborating` and `onPointerUpdate` are set.
  - [x] 6.2 Header chips show who is in the drawing. Presence is never written or logged.
  - Proof: the smoke checks the other person's chip and cursor. A room test checks `displayName` and that every event names the drawing.
- [x] 7.0 Existing drawings
  - [x] 7.1 No format change. Missing `version`, `versionNonce` and order keys are filled in when a room loads and written only with the next real edit. Viewing never writes.
  - [~] 7.2 No code change needed (see Decisions). `node --test test/sync-cli.test.js` passes; migrating into an open room was not tested separately.
- [x] 8.0 Tests
  - [x] 8.1 Unit and room tests in `test/drawings-live.test.js`.
  - [x] 8.2 Two `/ws` sockets plus HTTP PUT and PATCH in `test/drawings-live.test.js`; the gateway bridge case in `test/companion-live-gateway.test.js`.
  - [x] 8.3 Two-browser Chromium smoke `scripts/drawings-multiplayer-smoke.mjs`, including a reader, a server restart and the Mac gateway against a local and a hosted brain.
- [x] 9.0 Finalize
  - [x] 9.1 Owning docs, gateway docs, CLI and protocol docs updated. Release note added.

## Verification

- `node --test` on the affected set: access-keys, backend-host, backend-operation-agreement, backend-rpc-contracts, collaboration-editor, collaboration-http-races, collaboration-live, drawings, drawings-cli, drawings-live, lexical-bundle, live-wire-contracts, macos-companion-gateway, companion-live-gateway, architecture-boundaries, package-entrypoints, package-footprint and sync-cli: 128/128 pass.
- `npx --package=playwright node scripts/drawings-multiplayer-smoke.mjs` passes. It covers presence, concurrent strokes, viewport kept, local-only undo, the canonical file and "Saved", an agent PUT merge, a shared background, deleting an arrow, offline read-only, reconnect, server restart, a read-only reader, and the Mac gateway against a local and a hosted brain.
- A real Electron app check of a local drawing passes (one-off, not committed). It ran before the review fixes; the Mac shell paths after them are covered only by the smoke's gateway section in Chromium.

## Independent review

A reviewer from another provider found 13 items in round 1.

Fixed:
- A reader opening a legacy drawing rewrote the file.
- A legacy file's merge base included generated order keys, so an unchanged agent save could overwrite a newer live edit.
- Canvas background changes were no longer saved.
- After `drawing_epoch` the send loop stayed blocked.
- The room accepted edits past the 4 MiB limit and found out only when writing.
- A remote winner skipped during a local drag was never applied.
- Another principal could take over a client ID.
- Failed image fetches were silent.

In round 2 the reviewer reproduced most of the items first declined, so they were fixed too:
- A rename fails if pending edits could not be written.
- Opening a rename's new name waits for the moved room.
- Size budgets count UTF-8 bytes and are checked before any change merges, whole-scene saves included.
- Tombstones keep only merge fields, and a snapshot always fits a live frame.
- A deleted image no longer counts against the file.
- Deferred winners are cleared by a new snapshot.
- Another case of a name joins the same room.
- A refused image removes its element.
- The file stamp is taken before reading.
- Background changes that overlap converge: the reply carries the winner, and an unconfirmed change is resent after a reconnect.

In round 3 the reviewer accepted the add-only image rule. It found one blocker from the slim tombstones: deleting an arrow, line or freehand stroke threw in the receiving editor, because Excalidraw reads `points` before filling defaults. The frame now gives a deletion the local copy's shape, and the smoke deletes an arrow; without the fix that step fails. Also fixed:
- Pointing an element at a larger cached image is counted.
- A snapshot's appState and image ids count toward the frame budget.
- Renames hold every spelling of the new name.
- The shell and server-side writes use the file's spelling.
- An external edit right after our write is still noticed.
- A refused image can be retried.
- A color picked while a reply arrives is kept.
- An unconfirmed color keeps navigation waiting.

Round 4 (last, by the owner's decision) resolved every open item and found two more, fixed without a fifth round:
- A file deleted right after the room's own write left the room open. The room now marks its stamp as unobserved rather than missing.
- Two remote background changes during mount could send the older color back. Colors the frame painted itself are no longer taken for local edits.

Reviewer: GPT 6.2 Sol, high effort, four rounds. The last two fixes were not re-reviewed.
- Bundle: drawing entry 228.7 KB gzip; the note editor grew about 2 KB gzip.

## Limits

- Tombstones and edits not yet written are lost if the server stops abruptly. Clients that reconnect resend their unacknowledged edits, and acknowledged elements missing from the new snapshot are dropped rather than resurrected.
- A single event larger than the 3 MiB frame limit closes that socket. The client reconnects and reloads.
- Images over 2.5 MB are refused.
- Live edits are refused once the elements, tombstones included, pass 2.75 MiB of JSON, so a snapshot always fits a live frame. A legacy file already over that, or with an image over 3 MiB, opens with an error, or the image does not load.
- Replacing an image's data under an id that already exists is not merged. Excalidraw derives ids from the data.
- No offline editing. Local brains in iCloud or Dropbox folders are not supported.
- Bound arrows and groups merge per element and may show a dangling binding for a moment. There is no dedicated test.
- The merge rule is reimplemented on the server. Recheck the parity test when upgrading Excalidraw.
- Excalidraw itself logs "unload is not allowed" in the console; the smoke ignores it.

## Relevant Files

- `src/core/drawings/merge.ts`, `src/core/drawings/store.ts`
- `src/app/drawings/live.ts`, `src/app/drawings/index.ts`
- `src/adapters/live/index.ts`
- `src/adapters/http-server/index.ts`, `routes.ts`, `drawing-live-session.ts`, `drawing-frame-entry.ts`, `drawings-view.ts`, `graph-page.ts`, `collaboration-client.ts`, `browser-entry.ts`
- `integrations/macos-companion/live-gateway.mjs`
- `test/drawings-live.test.js`, `test/companion-live-gateway.test.js`, `test/live-wire-contracts.test.js`
- `scripts/drawings-multiplayer-smoke.mjs`

## Original plan

The plan as written on 2026-12-12 is in git history (`git show 78c00ce6:tasks/todo/tasks-excalidraw-multiplayer.md`). It covers the state before this change (whole-file saves with If-Match, the conflict dialog, no push channel, remounts) and the alternatives rejected: Yjs via `y-excalidraw` (second canonical state, no offline need), excalidraw-room (unauthenticated relay, second transport) and HTTP merge only (no push).
