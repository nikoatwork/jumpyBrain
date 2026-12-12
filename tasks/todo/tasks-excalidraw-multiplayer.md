# Live multiplayer for Excalidraw drawings

Priority: proposed P1, to confirm. Status: planning only; nothing started. Planned 2026-12-12.

## Goal

Several people, using the Mac app or a browser against a hosted brain, edit the same drawing at the same time, as on excalidraw.com. Each person sees the others' changes within about a second, without "changed somewhere else" dialogs, lost strokes or a canvas that resets. Clients send and apply element-level changes, not whole-file versions. Hosted drawings may be **online-only**: no local copy, no offline editing, so there is nothing to reconcile later.

## Current state (why it breaks)

Relevant owners: `src/core/drawings/` (store, model, mentions), `src/app/drawings/`, `src/app/server-memory/drawings.ts`, the drawing routes in `src/adapters/http-server/routes.ts`, `src/adapters/http-server/drawings-view.ts` (shell) and `drawing-frame-entry.ts` (isolated Excalidraw frame), `src/adapters/live/` + `src/app/collaboration/` (notes only), the Mac gateway's "Drawings" section in `integrations/macos-companion/gateway.docs.md`.

- **Whole-file, last-writer-checked saves.** The frame serializes the entire scene (`serializeAsJSON(..., "local")`) 300 ms after input settles. The shell PUTs the whole scene 800 ms later with `If-Match: <sha256 of file bytes>`. The store refuses any save whose file hash moved (`drawing_conflict`, HTTP 409). With two active editors, each autosave invalidates the other's hash, so conflicts are the normal case.
- **The conflict UX can only discard work.** On 409 the session freezes autosave and offers "Load newer version" (drops my edits) or "keep yours and replace" (drops theirs). No merge exists: the core docs state "No merge of concurrent edits".
- **No push channel for drawings.** Other clients notice changes only on window `focus` or `visibilitychange` (`refreshOpen`). That check is skipped while anything is pending or saving, so two people working side by side never see each other until one switches windows. The `/ws` live hub's method set covers note documents only.
- **A refresh remounts the editor.** `open()` bumps `generation`, which is the React `key` of `<Excalidraw>`. Applying a remote change throws away undo history, selection, an in-progress stroke or text edit, and the viewport (`scrollToContent: true`).
- **Deletions cannot be merged even in principle.** The frame saves `getSceneElements()`, which only contains non-deleted elements. Saves carry no `isDeleted` tombstones, so a version-based merge cannot tell "deleted there" from "added here".
- **Images are part of every save.** `files` (base64 data URLs) are sent with every scene PUT and count against the 4 MiB file and 5 MiB proxy limits, even when only a line moved.
- **No presence.** The frame passes `collaborators: new Map()` and never sets `isCollaborating` or `onPointerUpdate`, so nobody sees who else is in the drawing.
- **Mac app is the same path.** For a remote brain the gateway proxies `/memories/all/drawings` to the server; it keeps no drawing cache of its own. The user's "Mac app stores whole versions" observation is the whole-scene PUT above, not a separate sync engine. The gateway already bridges `/ws` to the remote brain, so a drawing channel on `/ws` reaches Mac users without a new transport.
- CLI/agent writes (`jumpybrain drawings save`, `src/cli/drawings.ts`) and `src/app/sync` migration also write whole scenes with If-Match. They must keep working but must not clobber a live session.

## Decision (proposed)

Use **Excalidraw's own element reconciliation over the existing `/ws` live channel, with a server-authoritative scene per open drawing.** This is the model excalidraw.com uses (`excalidraw-app` Collab: broadcast changed elements, `reconcileElements` on receipt, persist the reconciled scene).

- Each element carries `version` (incremented on every change) and `versionNonce` (random). Merge rule: higher `version` wins; on a tie, lower `versionNonce` wins. Deletions are `isDeleted: true` tombstones with a bumped version. Ordering uses the fractional `index` (0.18).
- The repo pins `@excalidraw/excalidraw` **0.18.1**, which exports `reconcileElements`, `restoreElements`, `getSceneVersion`, `hashElementsVersion`, `bumpVersion`, `newElementWith`, `CaptureUpdateAction`, `serializeAsJSON`, plus `updateScene({ elements, collaborators, captureUpdate })`, `isCollaborating` and `onPointerUpdate`. No new dependency is needed.
- The server holds the authoritative merged element map per open drawing (including tombstones), assigns a per-drawing sequence, rebroadcasts accepted element deltas, and writes the canonical `.excalidraw` file back on a debounce. The `.excalidraw` file stays canonical on disk.
- **Hosted brains are online-only for drawings.** No offline edits; when disconnected the canvas becomes read-only with a clear banner, and on reconnect the client resubscribes from a server snapshot.

Alternatives considered:

- **Yjs via `y-excalidraw`.** True CRDT with offline merge and awareness. Rejected for now: it adds a second canonical-ish state (Y updates) beside the `.excalidraw` file, needs a Yjs server/persistence path that the Markdown-first architecture does not have, and is a small third-party binding whose support for 0.18 fractional indices is unverified. Its main gain, offline merge, is not needed if hosted drawings are online-only. Revisit if offline co-editing becomes a requirement.
- **excalidraw-room (socket.io relay).** A dumb relay with no persistence or authorization, and a second transport. Our `/ws` already has auth, quotas, revocation and the Mac bridge.
- **Keep HTTP and merge on PUT.** Server-side reconcile of whole scenes would stop the 409s, but still sends whole scenes, has no push and keeps remounts. It is only an interim step (see 2.6).

## Tasks

- [ ] 1.0 Protocol (`src/adapters/live/`, contract in `src/app/drawings/`)
  - [ ] 1.1 Add drawing methods to protocol 2 (additive): `drawing.open {name}` returns `{epoch, seq, elements (incl. tombstones), fileIds, collaborators}`, `drawing.update {name, epoch, baseSeq, elements}` (changed elements only), `drawing.files.put {name, files}` (add-only, by `fileId`), `drawing.files.get`, `drawing.pointer` (volatile, never queued or persisted), `drawing.close`.
  - [ ] 1.2 Events: `{event:"drawing", name, epoch, seq, elements, actor}`, `{event:"drawing.presence", ...}`, `{event:"drawing.renamed"|"drawing.deleted"}`, and a reload-from-snapshot notice for an epoch change (external file edit, restart).
  - [ ] 1.3 Bounds: per-frame element count/bytes, pointer rate limit (about 20 Hz per client), existing per-connection queue and outgoing budgets. Writer role required for `update`/`files.put`; readers may open and see presence.
  - [ ] 1.4 Add browser-side validators and round-trip fixtures to `test/live-wire-contracts.test.js`.
- [ ] 2.0 Server: drawing hub (`src/app/drawings/`, wired in `src/server/index.ts` and the local backend)
  - [ ] 2.1 A pure merge in `src/core/drawings/` that applies the version/versionNonce rule and tombstones without importing the browser package. Add a parity test against the package's `reconcileElements` on shared fixtures.
  - [ ] 2.2 A per-drawing room: lazy load from the canonical file (via `restoreElements`-equivalent normalization), membership, sequence, idle eviction after the last subscriber leaves and the file is flushed.
  - [ ] 2.3 Accept updates: drop stale elements, keep newer ones, rebroadcast only what changed (never echo to the sender), and reply with the accepted seq.
  - [ ] 2.4 Files: store binary files once per `fileId`, broadcast ids only, and let clients fetch missing ones. Keep the 4 MiB canonical limit and reject oversize files with a clear error.
  - [ ] 2.5 Route existing HTTP PUT/PATCH/DELETE and CLI/agent saves through the room when one is open: diff the incoming scene against the room (changed → `version+1`; missing → tombstone), so agents and humans merge instead of conflict. Keep If-Match when no room is open.
  - [ ] 2.6 Optional interim, only if 3.0 slips: make HTTP PUT reconcile against the current file instead of returning 409.
- [ ] 3.0 Clients (`drawing-frame-entry.ts`, `drawings-view.ts`; Mac via the gateway `/ws` bridge)
  - [ ] 3.1 Frame: track per-element last-sent versions; on change send only elements whose version increased, including `isDeleted` ones (`getSceneElementsIncludingDeleted`). Throttle at about 50–100 ms, not 800 ms.
  - [ ] 3.2 Apply remote deltas with `reconcileElements(local, remote, appState)` and `updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER })`. **Never remount** for remote changes; keep undo, selection, viewport and in-progress edits.
  - [ ] 3.3 The shell owns the socket subscription (reuse the editor connection supervisor states: offline/connecting/ready/blocked/closed). The frame stays isolated and talks to the shell over the existing host bridge only.
  - [ ] 3.4 Remove the drawing 409 dialog ("Load newer version" / overwrite) for live sessions. Keep an error state for size, permission and blocked connections.
  - [ ] 3.5 Check Electron/Mac: the sandboxed `/drawing-frame` subframe, gateway write approval for `drawing.update`, and brain switching (generation fencing drops the room subscription).
- [ ] 4.0 Persistence and canonical write-back
  - [ ] 4.1 Debounced flush of the room to `drawings/<Name>.excalidraw` (proposed: 2 s quiet, 10 s max, plus on last leave and server shutdown) through the existing hash-checked atomic store and write lock. Canonical files keep non-deleted elements only, so they stay clean and portable.
  - [ ] 4.2 Tombstones live in room memory. A flush records the written hash. If a file hash appears that the room did not write (external editor, CLI without server, git checkout), start a new epoch and tell clients to resync from the snapshot.
  - [ ] 4.3 Rename/delete during a live session: serialize with the room, broadcast `renamed`/`deleted`, and keep mention rewriting as today.
  - [ ] 4.4 Report "Saved" in the UI from flush confirmations, separate from "Synced" (accepted by the server).
- [ ] 5.0 Hosted online-only mode
  - [ ] 5.1 Remote brains: no local persistence of drawing scenes, drafts or files (no localStorage/IndexedDB). Offline means a read-only canvas with the last snapshot and a "Reconnecting… edits paused" banner.
  - [ ] 5.2 Reconnect: resubscribe, take the snapshot, then resend only local elements changed since the last acked seq (merge is idempotent). Discard local-only elements absent from the snapshot unless locally dirty, so a server-side delete before a restart is not resurrected. Record this as a deliberate, scoped exception to the "never blindly replay a mutation" note rule.
  - [ ] 5.3 Local brains use the same protocol through the local backend (multi-window, CLI + app). Local brains in user-synced folders (iCloud/Dropbox) are out of scope; document it.
- [ ] 6.0 Presence and cursors
  - [ ] 6.1 Map connected principals to Excalidraw `collaborators` (name/initials, colour, pointer, selected element ids, idle state); set `isCollaborating` and `onPointerUpdate`.
  - [ ] 6.2 Show who is in a drawing in the header. Presence is never persisted or logged with coordinates.
- [ ] 7.0 Migration of existing drawings
  - [ ] 7.1 No file-format change. On first room load normalize existing files with restore semantics (missing `version`/`versionNonce`/`index` filled in) and write back only if changed.
  - [ ] 7.2 Check `src/app/sync` migrate/diff still compares drawings correctly (scene hash on non-deleted elements) and refuses to overwrite a live room.
- [ ] 8.0 Tests (follow `docs/testing.md`)
  - [ ] 8.1 Unit: core merge (concurrent move/edit, same-version tie, delete vs edit, re-add after delete, index ordering), parity with `reconcileElements`, room accept/echo suppression/seq, flush debounce, external-change epoch, HTTP/CLI save merging into a room, size and role refusals.
  - [ ] 8.2 Live integration in `test/collaboration-live.test.js` style: two sockets, concurrent updates, reconnect resend, revoked key closes the room subscription; gateway bridge case in `test/companion-live-gateway.test.js`.
  - [ ] 8.3 One two-browser Chromium smoke (new standalone `scripts/drawings-multiplayer-smoke.mjs`; the old single-user `scripts/drawings-smoke.mjs` was removed in the 2026-12-12 code reduction and can be recovered from git history at `bed129d3` as a starting point): two contexts on one hosted drawing draw at the same time; both converge, no dialog, undo still works locally, the canonical file matches after flush. Check the Mac frame once in the desktop app (the old `scripts/drawings-electron-smoke.mjs` is likewise only in history at `bed129d3`).
- [ ] 9.0 Finalize
  - [ ] 9.1 Update `src/core/drawings/drawings.docs.md`, `src/app/drawings/drawings.docs.md`, `src/adapters/live/live.docs.md`, the gateway "Drawings" section and user docs. Add a pending note to `tasks/todo/release-next.md`. Finalize under `docs/task-workflow.md`.

## Acceptance criteria

- Two browsers plus one Mac app on one hosted drawing: each stroke shows up in the others within about 1 s on a normal connection. Concurrent edits to different elements all survive; for the same element the newest version wins deterministically, everywhere.
- No conflict dialog during normal co-editing. A remote change never resets undo history, selection, viewport or an in-progress edit.
- Steady-state traffic is proportional to changed elements; images are sent once.
- The canonical `.excalidraw` file reflects the merged scene within about 10 s of the last edit, opens in excalidraw.com, and agent/CLI saves during a live session merge instead of clobbering.
- Offline on a hosted brain: editing is visibly paused, no local copy is written, and reconnect converges without resurrecting deleted elements.
- Collaborator cursors and names are visible; readers can watch but not edit.

## Risks and open questions

- **Clarify:** is online-only also acceptable for local brains opened in two windows? (Proposed: same live path; there is no offline case locally.)
- **Clarify:** flush cadence vs. git noise for brains under version control (2 s/10 s proposed).
- Server merge without the browser package: parity drift if Excalidraw changes the rule. The parity test pins it; review on each Excalidraw upgrade.
- `reconcileElements` protects the locally edited element via `appState` (text being typed, element being dragged). Check that it covers arrows/bindings and frames, or there will be visible jumps.
- Bound arrows and groups span several elements. Element-level merge can briefly leave a dangling binding; Excalidraw tolerates this, but it needs a test.
- Memory per open room (scene + tombstones + files) against the existing snapshot budget; evict idle rooms.
- If offline co-editing is ever required, re-evaluate Yjs (`y-excalidraw`) rather than extending this protocol.
