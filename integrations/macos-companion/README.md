# macOS native host

The internal native host and loopback gateway of the [Mac app](../electron/README.md). Install, update and remove the Mac app as described there (`npm run desktop:setup`). Electron owns the window, menu bar, updates and login item; this Swift helper (`Companion.swift`, launched only by Electron with `--desktop-host`) owns native capabilities (folder selection) and its child gateway, and its parent watchdog stops owned services if Electron exits.

The gateway (`gateway.mjs`) serves named local and remote jumpyBrain connections and routes supported memory operations to one selected brain. Local brains use the same Markdown/QMD engine as the CLI; remote brains use their existing server. There is no syncing.

**Editing with AI:** authorized agents can edit alongside you through `jumpybrain collaborate open` and source edits/streams on the same brain and note. An active editor needs no extra permission or request to stop typing. Read `jumpybrain instructions --topic write` for actual read-base offsets, stable client identity and resync; see [live editing](../../docs/collaboration.md). Use hash-guarded show/update for intentional whole-note replacement. Raw file writers can still race; preserve drafts on conflicts or uncertain saves.

## Connections and switching

The first launch seeds the configured local brain; existing profiles are retained on reinstall/update. In **Settings…**, give each existing local memory folder or remote server a friendly name. Adding a folder requires an existing `jumpybrain.json`; it does not initialize, migrate, or copy memory. Remote URLs must be HTTPS origins (no path, embedded credentials, query, or fragment); HTTP is allowed only for literal loopback development addresses: `localhost`, `127.0.0.1`, or `[::1]`. Redirects are not followed.

Replacing a profile’s folder/origin gives it a new identity, so old scoped note bookmarks cannot open against the replacement. See the [control and switching contract](gateway.docs.md) for the developer boundary.

One active profile applies to **all companion editor tabs**. Switching from Settings first asks every registered tab to save against the old brain and waits for in-flight operations. Failed/unconfirmed saves or sleeping/unresponsive tabs block activation; no automatic discard or fallback occurs. Wake the blocking tabs and resolve save/conflict errors before retrying. Do not restart to force a switch: browser drafts are not durable. Editing the active destination or replacing its key uses the same barrier.

What you can do on a remote brain is set by the role of your access key on its server: a reader key can browse and search, a writer key can also create, edit and delete and refresh the search index, and an admin key can also create and revoke keys. There is no separate editing switch on this Mac; a connection that an older version had left read-only here now follows its key. **Settings → Access keys** shows your role and what it allows. Actions your role does not allow stay visible and explain why when you use them. To change your access, ask the person who runs the brain for a key with another role and enter it under **Settings → Brains**. Connection removal deletes profile metadata and attempts removal of its credential, not memory or server authorization. Select another profile before removing the active one.

The last selected brain survives restart. A missing local folder, offline server, failed authentication, or a missing access key does not select another brain. Editor/Settings remain available while only the target is offline. Companion profiles do **not** change CLI defaults, agent targets, CLI write policy, or their credentials; agents still use the CLI with their explicitly selected target.

## Privacy and beta limits

- The server is **loopback-only**. Never expose this local app publicly.
- Named profiles live in private `connections.json` (schema version 1, mode `0600`) under `~/Library/Application Support/jumpyBrain Companion/` (directory mode `0700`, or configured support path), outside the bundle. It contains destinations, active identity, editing permissions, and credential references—not remote keys. See [the persistence contract](connections.docs.md) for schema/validation and recovery details. Malformed or unsupported state fails closed; restore a valid private backup deliberately, rather than expecting automatic replacement.
- Remote API keys live in `~/.config/jumpybrain/.env` (plaintext, `0600`, shared with the CLI); they are not returned to the browser or stored in browser localStorage. A file that other users can read is refused until you run `chmod 600` on it. The private local `api-key` file is now only a **companion control/bootstrap token**, not a remote credential. The launch URL fragment is consumed/removed by a session handshake; the editor receives an **HttpOnly, per-port, SameSite=Strict cookie**. Do not share launch URLs or the local token; other software running as your user is outside this protection boundary.
- Keys survive app updates and rebuilds. Connections saved by older Keychain-based builds show **Access key unavailable** once; re-enter the key in Settings (re-entry on an active profile is still save-barrier guarded). Old Keychain items are not read or deleted.
- Node/QMD are external dependencies with installation-time paths. Shell startup files and remote credentials are not inherited.
- The host stops only its own server. Busy ports are reported, not taken over. A watchdog cleans up an orphan after a crash; synchronous QMD work may delay it. No crash-restart loop is enabled.
- **Do not publish locally built `.app` bundles, `.build/`, generated configuration, keys, or logs.** Bundles contain machine-specific paths and are only ad-hoc signed. Portable distribution and broader login/browser testing remain future work.

## Older standalone installations

The standalone menu-bar app is retired. An existing `~/Applications/jumpyBrain.app` from that beta keeps running from the managed CLI runtime, so `jumpybrain update` and the CLI uninstaller refuse to replace or remove that runtime while it is installed. Quit it and rerun the installer with `--with-app` (or `npm run desktop:setup` from a source checkout) to migrate it (connections, control token, port and login preference carry over), or move the app and `~/Library/LaunchAgents/local.jumpybrain.companion.plist` to Trash.

## Development and tests

```sh
npm run build
# macOS native tools + Aqua GUI; no Keychain or login changes:
python3 -B integrations/macos-companion/test_connections_native.py
node --test test/macos-companion-*.test.js test/companion-browser.test.js
npx --package=playwright node scripts/companion-gateway-smoke.mjs
```

The native regression compiles an isolated copy of the production Swift source (a cold module cache can take minutes), ad-hoc signs a temporary executable, and checks that no Keychain code remains, that removed get/set/delete frames fail closed, malformed-frame/input/work bounds, private bounded native diagnostics and the log ceiling. It removes its build in cleanup; it never installs an app, contacts a remote brain, or modifies login state. A build-local overlay handles duplicate SwiftBridging maps on affected Apple tools without modifying system files.

The host's server lifecycle is exercised by the unified desktop smokes (`integrations/electron/smoke-app.mjs`, `scripts/unified-desktop-smoke.mjs`). The production gateway/browser smoke covers real Chromium multi-tab saves/conflicts and local/remote editing with disposable roots and fixture credentials. Physical sleeping-tab behavior and folder-picker interaction/cancellation remain manual checks.

`install.py` builds and signs the native host bundle for Electron packaging (`desktop-install.py`, `scripts/pack-native-helpers.mjs`); `lifecycle.py` holds the shared ownership checks and singleton lock. The host launches `gateway.mjs` from the bundled runtime; its local dependencies are `connections.mjs`, `switch-coordinator.mjs` and `extensions-gateway.mjs`. The gateway owns child-runtime shutdown/watchdog handling and composes the explicitly installed local extension host.

### Draft recovery and deletion

Failed or fenced tabs expose **Recover draft** and copying controls. Compare with the current saved note, copy the draft, or explicitly discard it and reload; conflicts never overwrite another tab automatically. Expired sessions offer direct Retry, but an expired cookie requires reopening the editor from the app. A pending draft is never moved to a new generation. **Delete note…** previews the selected note and known inbound links before permanent removal; no Trash/Undo or backlink rewrite is provided. Existing write authorization and generation/tab fencing apply.
