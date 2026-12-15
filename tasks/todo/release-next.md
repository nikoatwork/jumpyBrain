# Changes

- Drawings are live and multiplayer. People editing the same drawing see each other's strokes, cursors and names within about a second, with no conflict dialog. An agent's `drawings update` merges into a drawing someone has open. Editing pauses while the connection is down.
- The Dream feature is removed: the `dream` command, `remember --dream`, the map's "Consolidate notes" dialog, page source checks and the how-to-dream skill. Notes with dream frontmatter keep working as ordinary notes.
- The retired standalone menu-bar app (from the two-app beta) is no longer built or updated. If you still have it, quit it and rerun the installer with `--with-app` to move to the Mac app; until then `jumpybrain update` stops with that guidance.
