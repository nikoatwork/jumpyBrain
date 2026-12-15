# Changes

- Drawings are live and multiplayer. People editing the same drawing see each other's strokes, cursors and names within about a second, with no conflict dialog. An agent's `drawings update` merges into a drawing someone has open. Editing pauses while the connection is down.
- The Dream feature is removed: the `dream` command, `remember --dream`, the map's "Consolidate notes" dialog, page source checks and the how-to-dream skill. Notes with dream frontmatter keep working as ordinary notes.
- The retired standalone menu-bar app (from the two-app beta) is no longer built or updated. If you still have it, quit it and rerun the installer with `--with-app` to move to the Mac app; until then `jumpybrain update` stops with that guidance.
- Hosted brains have an admin page at `<address>/admin` (also **Manage access** in Connection settings and in the Mac app's Settings → Access keys). Invite someone by name or email in one step: the link is created and copied, and stays in place if copying is blocked. See who has access and when they last used it, change roles in place, sign out devices, replace API keys and remove access.
- Invite links open a landing page with **Open in Mac app** and **Continue in browser**. The Mac app asks before adding the brain and signs in without a pasted key. Older invite links keep working.
