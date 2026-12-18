# Changes

- Mac app: Quit can no longer get stuck on unsaved changes you can't find. A linked page that can't be created no longer keeps you in the note, and when Quit can't confirm every save, the app names the note and offers **Quit anyway**, which first keeps a copy of unsaved text in Recovered drafts and offers it again on the next launch.
- Pages that share a name can be merged into one, keeping all their text. The app asks when you open a `[[Name]]` that several pages share, or settle on a page name that is taken (Cancel keeps the old name); `jumpybrain merge-pages` lists and merges them from the CLI. Links follow the kept page, merged-away files are kept in the brain's `.trash/merged-pages` folder, and agents that save a page under an existing name now add to that page.
- Renaming a page no longer says your changes weren't saved when a name you type on the way matches another page.
- Notes are wider: the text column on the note page grows from 680px to 816px in the Mac app and the browser.
- The Mac app now shows a hosted brain's admin page in its own window: Settings → Access keys → Manage access. No browser or second sign-in needed.
- Opening a drawing on a hosted brain whose server is older than 0.3.35 now says the server needs an update, instead of showing `invalid_request`.
- Logs: feedback with **Include logs** now shows why live editing or a drawing failed, still without note or drawing content, and log files are deleted seven days after they were last written to, in every install.
- Security, hosted brains: updated the WebSocket library to fix a flaw that could let someone without a key exhaust the server's memory (GHSA-37g9-w4hg-h9qr), and internal `/_backend/` routes now only answer the jumpyBrain CLI on the server itself. Please update hosted servers.
