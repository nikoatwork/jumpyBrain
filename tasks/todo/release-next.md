# Changes

- Opening a drawing on a hosted brain whose server is older than 0.3.35 now says the server needs an update, instead of showing `invalid_request`.
- Log files are now deleted seven days after they were last written to, in every install: the Mac app, local brains (also ones you have not opened for a while) and hosted servers.
- Feedback with **Include logs** now shows why live editing or a drawing failed, and keeps what happened just before you sent it. It still never includes note or drawing content.
- The Mac app now shows a hosted brain's admin page in its own window: Settings → Access keys → Manage access. No browser or second sign-in needed.
- Security, hosted brains: updated the WebSocket library to fix a flaw that could let someone without a key exhaust the server's memory (GHSA-37g9-w4hg-h9qr). Please update hosted servers.
- Notes are wider: the text column on the note page grows from 680px to 816px in the Mac app and the browser.
- Security, hosted brains: internal `/_backend/` routes now only answer the jumpyBrain CLI on the server itself. Admin keys can no longer reach them remotely.
- Renaming a page no longer says your changes weren't saved when a name you type on the way matches another page.
- Typing `[[Name]]` when several pages share that name no longer stops you from saving or leaving the note.
- Pages that share a name can be merged into one, keeping all their text: the app asks when you open such a reference or settle on a name that is taken (Cancel keeps the old name), and `jumpybrain merge-pages` lists and merges them. Links follow the kept page; merged-away files are kept in the brain's `.trash/merged-pages` folder.
- Agents that save a page under an existing name now add to that page instead of creating a second one.
- Mac app: a linked page that can't be created no longer keeps you in the note or blocks Quit; the link stays in your note. When Quit can't confirm every save, the app names the note and offers **Quit anyway**, which first keeps a copy of unsaved text in Recovered drafts and offers it again on the next launch.
