# CLI command reference

This page lists the user-facing `jumpybrain` CLI commands and explains what each one does in plain language.

## Help and argument errors

`jumpybrain --help`, `-h`, `help`, or no arguments prints a short command overview. Use `jumpybrain <command> --help`, `<command> -h`, or `help <command>` for flags and examples. Nested forms work too: `board create --help`, `help extensions check`, and `run memory:recall -h`.

Exact `--help`/`-h` tokens take precedence over all other flags, even invalid or missing values. For example, `update --install-root --help` prints help and performs no update. Help runs before target selection, configuration/secret reads, stdin, backend startup, indexing or networking. Unknown command/subcommand/recipe paths still fail with an actionable help error. `--help=value` is not a help request.

Ordinary recall/search and their recipes reject unknown/repeated flags, missing values, valued booleans and unexpected positional arguments, using the same strict parser as compact reads. A typo such as `recall --qurey text` fails before backend work. Other operational command families also reject these token errors; intentionally repeatable `--tag` and server `--api-key` values remain supported. `process --apply` retains explicit true/false spellings. Argument failures print to stderr and exit 1, even with `--json`; successful command output formats are unchanged. Later failures follow [failure output](#failure-output-and-json-errors).

## Targets and common flags

Most memory commands work against either a local Markdown memory root or a hosted/shared jumpyBrain server.

| Flag / environment | Meaning |
| --- | --- |
| `--brain <name>` | Use a [named brain](#named-brains): a local folder or hosted origin you listed with `jumpybrain brains add`. |
| `--root <memory-root>` | Select a local Markdown memory directory. |
| `--target-url <url>` | Use a remote jumpyBrain server instead of local files. |
| `--remote-url <url>` | Alias for `--target-url <url>`. |
| `JUMPYBRAIN_MEMORY_ROOT` | Configured local CLI default, below explicit selectors. |
| `JUMPYBRAIN_API_KEY` | Access key for `--target-url` / `--remote-url`. Overrides the key the Mac app saved for that URL; see [remote access keys](#remote-access-keys). |
| `JUMPYBRAIN_CLI_CONFIG` | Optional path to device-local CLI policy; defaults to `~/.jumpybrain/cli-config.json`. Project approvals live beside it in `trusted-projects.json`. |
| `JUMPYBRAIN_READ_ONLY_COMMANDS` | `1` or `true` turns on [read-only command mode](#read-only-command-mode) for this process. It can only add the restriction, never lift a configured one. |
| `--json` | Print machine-readable JSON when the command supports it. |

Use one explicit selector (`--brain`, `--root` or `--target-url`); combinations fail. Otherwise the CLI uses, in order:

1. nonempty `JUMPYBRAIN_MEMORY_ROOT`;
2. an **approved project memory**: the nearest initialized root found from the current directory (a folder holding `jumpybrain.json`, or its `memory/` child), when the user approved it on this device;
3. `memoryRoot` in the owning managed `app/../install-manifest.json` (the personal brain).

If the nearest project memory is not approved, commands stop with the exact `project trust` command instead of silently using the personal brain; so does a project memory folder that cannot be read. A project memory that is the personal root itself needs no approval and cannot be approved as a project. An approved outer project never covers an unapproved inner one. Malformed defaults or approval files fail unless a brain is chosen explicitly. App-active profiles never select CLI defaults; remote-only manifests supply no root.

With no configured destination, direct memory commands require `--root`; doctor alone inspects `~/.jumpybrain/memory`. `run memory:*` keeps legacy ancestor/child-`memory` discovery as its last fallback: without a configured personal brain it may still use an unapproved project memory it finds, but with one it stops like other commands. `status --json` adds `target: {kind, source, root|url}` (remote targets add `credential`, below); `--brain` adds `target.brain` and source `brain`; doctor adds `memoryRoot.source`: `flag`, `brain`, `environment`, `trusted-project`, `install-manifest`, `recipe-discovery` or `personal-fallback`. `init` still requires an explicit root; server/install commands retain their own configuration.

### Named brains

Name a folder or hosted brain once, then pick it per command with `--brain <name>`. Without `--brain` the list is unused. It is CLI-only (the Mac app is unaffected and need not run). `brains key <name>` replaces a key and `brains remove <name>` forgets the name and its key (notes stay); `--key-env <VARIABLE>` replaces `--key-stdin`.

```bash
jumpybrain brains add work --root ~/brains/work
printf '%s' "$KEY" | jumpybrain brains add product --target-url https://product.example.org --key-stdin
jumpybrain brains list                   # key source per brain, never the key
jumpybrain recall --brain product --query "release checklist" --json
jumpybrain status --brain product        # key source and fingerprint
```

- **List**: `~/.config/jumpybrain/brains.json` (`JUMPYBRAIN_BRAINS_FILE` overrides): `{"schemaVersion":1,"brains":[{"name":"work","root":"/abs"},{"name":"product","url":"https://product.example.org"}]}`. Names: 1-32 of `a-z0-9-`, starting with a letter. One absolute `root` or one `url` each; duplicate names or destinations are rejected. It holds no keys but decides where they go, so it must be yours and not writable by others.
- **URLs** are HTTPS (HTTP on loopback): an origin such as `https://memory.example.com`, or an origin plus a path prefix such as `https://brains.example.com/sherpa` when a reverse proxy serves several brains on one hostname and strips the prefix. Requests, the access check and live `collaborate` sockets then go to `…/sherpa/<route>`. A trailing slash is dropped; a query, fragment, credentials, empty or `.`/`..` segments and `%` escapes are rejected. Each prefix is its own destination with its own key. A [read-only remote target](install.md#read-only-remote-targets) is set per origin, so it covers every prefix on that hostname.
- **Scope**: commands that take `--root`/`--target-url`; `diff`/`migrate remote` take `--root <local> --brain <hosted>`; `doctor` and `smart-search` take local names only. `init`, `serve`, `backend`, vault imports, `connections`, `project` and installation `update` reject it.
- **Fails before any work** on an unknown name, a second selector, an unsupported command or a missing folder, after the [read-only command mode](#read-only-command-mode) check.

**Keys.** A hosted named brain only uses a key bound to its URL, first found wins:

1. `JUMPYBRAIN_BRAIN_KEY_<NAME>` plus `JUMPYBRAIN_BRAIN_URL_<NAME>` naming that URL (origin and any path prefix), in the environment (`<NAME>` upper-cased, `-` as `_`), e.g. for CI.
2. The same pair in `~/.config/jumpybrain/.env`, written by `brains add`/`brains key`.
3. The Mac app's key for exactly that URL, including an app connection that refers to `JUMPYBRAIN_API_KEY` in the file (the app bound it to that URL).

`JUMPYBRAIN_API_KEY` alone is never sent to a named brain, nor is a pair without a URL or bound elsewhere (a re-pointed name or half-finished change); an environment pair bound elsewhere blocks later sources too. Without a usable key nothing is sent. Rejections, `status` and `access whoami` show the source and fingerprint. The [read-only origin policy](#protected-remote-targets) applies to the brain's URL.

`brains` changes lock the list and key file across processes (app key saves share the key-file lock). Older CLIs ignore both files and reject `--brain`; `--root`/`--target-url` keep working.

### Project memory approval and capture

```bash
jumpybrain project status [--json]                                  # which brain commands here use, and why
jumpybrain project trust [--root <memory-root>] [--allow-capture]  # approve the project found here (or --root)
jumpybrain project untrust [--root <memory-root>]                  # remove the approval, including capture
```

Approval is a device-local record (`trusted-projects.json` beside the CLI policy config), keyed by the root's real path; moving the project needs a new approval. A repository cannot approve itself: its committed `jumpybrain.json` only states intent. Approval is the user's decision; agents report the need and never run `trust` on their own. Like the remote read-only guard, this is advisory consent, not a security boundary against local programs.

Capture policy decides whether agents may save **durable project decisions and findings** without asking each time. `capture.effective` is `"durable"` only when the project's `jumpybrain.json` sets `"capture": "durable"`, the user approved with `--allow-capture`, **and** commands in the current directory actually select that project (an explicit `JUMPYBRAIN_MEMORY_ROOT` elsewhere wins); otherwise it is `"ask"`. Re-running `trust` without `--allow-capture` withdraws capture. Capture never covers deletion, bulk changes, personal facts or global/team/remote writes, which keep their explicit-authorization rules. An invalid `capture` value is rejected by `trust` and reported by `status`.

`project status --json` returns `{target, project: {root, trusted, capture: {requested, approved, effective}} | null, personalRoot}`; `target` holds `{error}` when commands here would stop.

### Remote access keys

For a remote target the CLI uses the first key it finds:

1. `JUMPYBRAIN_API_KEY` in the environment (including one exported from a shell profile such as `~/.zshenv`).
2. The key the Mac app saved for the same URL (`JUMPYBRAIN_KEY_<ref>` in `~/.config/jumpybrain/.env`, or the variable that `JUMPYBRAIN_KEYREF_<ref>` names when the key was already in the file). The origin and path must match, so `localhost` and `127.0.0.1` are different URLs.
3. `JUMPYBRAIN_API_KEY` written in `~/.config/jumpybrain/.env`.

This order applies to `--target-url`/`--remote-url` and the defaults; [named brains](#named-brains) use their own bound keys. [`jumpybrain access whoami --target-url <url>`](#checking-access-access-whoami) shows every key source, the one sent and the role the server gives it. `jumpybrain status --target-url <url>` also checks the key: it prints `Access key: <source> (<length> chars, ends …<last 4>), accepted`, and `--json` adds `target.credential: {source, variable, file?, length, last4?}`. The last four characters are shown only for keys of 16+ characters, and the key itself is never printed.

When the server rejects the key (HTTP 401: unknown, mistyped or revoked), or refuses the command for that key's role (HTTP 403 `read_only` / `admin_required`), the error names the key used and its fingerprint, lists other keys the CLI found but did not use, repeats this order and says how to recover. Live `collaborate` reports a rejected key the same way. A key containing smart quotes or line breaks is refused before sending. A role refusal also points to `access whoami`. Recovery: ask the server admin for a key (`jumpybrain access issue` on the server, or **Access keys** in the app), then replace or unset the stale `JUMPYBRAIN_API_KEY` export, or re-enter the key for that connection in the app.

### Checking access: `access whoami`

```bash
jumpybrain access whoami                              # the brain CLI commands here use by default
jumpybrain access whoami --target-url <url> [--json]  # a server: which key is sent and what it may do
jumpybrain access whoami --root <memory-root>         # a local folder
```

One read-only check for the four things that decide what a command may do. It changes no notes, connections, keys or settings, starts no backend and creates no file.

1. **CLI target**: the brain CLI commands here use, and why (`flag`, `environment`, `trusted-project`, `install-manifest`). With no target it says `none` and still reports the rest. A target flag works exactly as for other commands; this is never the Mac app's selection.
2. **Access key** (remote targets): the three places a key is looked for, in [order](#remote-access-keys), each shown as found, not set or not checked, and which one is sent. Only the source, variable name, file, length and last four characters (16+ character keys) are shown, never the key. When no key is found, the key file is not private, or the key contains characters that cannot be sent, **nothing is sent to the server**.
3. **Server role**: one `GET /capabilities` with that key. It shows the role (`reader`, `writer`, `admin`), its capabilities (`read`, `write`, `manage_access`) and the key's name on the server. A local folder has no server role: whoever can change its files has full access (file permissions are not tested).
4. **This device**: [read-only command mode](#read-only-command-mode) and the [per-server read-only mark](#protected-remote-targets). These are local guards on this CLI, shown apart from the server role. `effective` combines both: for example a writer key under read-only command mode reads `write no (read-only command mode on this device)`.

Then the **Mac app**, when it is running: its selected connection, health and the role the app resolved with its own saved key. A closed app is reported as not running; its files are never read or edited offline. A note appears when the app and the CLI point at different brains, or reach the same server with different roles.

A role is shown only when the server confirmed it. Otherwise it is `not confirmed` with the reason, and `effective` says `unknown`, never an assumed reader or writer:

| Reason | Meaning |
| --- | --- |
| `credential_unavailable` | No usable key (`no_key`, `key_file_problem`, `invalid_characters`); nothing was sent. |
| `authentication_failed` | The server rejected the key (HTTP 401/403). |
| `offline` | No answer: `timeout` (10 seconds), `network`, or HTTP 429/5xx. |
| `unsupported` | Not a usable answer: a redirect (not followed), another status, a body that is not the expected JSON, a role this CLI does not know (`unknown_role`) or a capability list that is not a list of names (`malformed_capabilities`). |
| `checking`, `backend_version_mismatch` | Reported by the app for its own connection. |
| `folder_unavailable` | A local target that is `missing`, `not_initialized` or `unreadable`. |

An older server sends only the role; the capabilities are then derived from that role's fixed set and labelled so. A capability list never adds to a role: names outside the confirmed role's fixed set are dropped with a note, and a shorter list is believed.

The command stays available in read-only command mode, for a server marked read-only, and when the device policy file is invalid (which stops other remote commands); the invalid file is reported without quoting it. Server response bodies and error messages and the app's control token are never printed. A `--target-url` containing a user name or password is refused without repeating it; a query string is ignored. The exit status is 0 whenever the check ran, including when a role is not confirmed; only argument errors exit 1.

`--json` prints one object:

```json
{
  "cli": {
    "target": { "kind": "remote", "source": "flag", "url": "https://memory.example.com" },
    "credential": {
      "resolved": true, "usable": true, "keyFile": "~/.config/jumpybrain/.env",
      "candidates": [
        { "source": "environment", "found": true, "used": true, "variable": "JUMPYBRAIN_API_KEY", "length": 46, "last4": "wXyZ" },
        { "source": "app-connection", "found": false, "used": false },
        { "source": "env-file", "found": false, "used": false }
      ]
    },
    "access": { "source": "server", "role": "writer", "capabilities": ["read", "write"], "capabilitiesFrom": "server", "name": "Laptop", "credentialId": "<uuid>" },
    "restrictions": {
      "commandMode": { "state": "read-only", "source": "environment" },
      "originPolicy": { "state": "off", "origin": "https://memory.example.com" },
      "policyFile": { "path": "/Users/me/.jumpybrain/cli-config.json", "state": "absent" }
    },
    "effective": {
      "read": { "allowed": true, "blockedBy": [] },
      "write": { "allowed": false, "blockedBy": ["command_mode"] },
      "manage_access": { "allowed": false, "blockedBy": ["command_mode", "server_role"] }
    }
  },
  "app": { "running": false },
  "notes": []
}
```

- `cli.target` is `{kind: "remote", source, url}`, `{kind: "local", source, root, state}` or `{kind: "none", message}`. `credential` exists only for a remote target; `access` and `effective` are `null` with no target.
- `access` has the app's shape: `source` (`local` or `server`), `role` (`null` means not confirmed), `capabilities`, and when unconfirmed `reason` with optional `detail` and `httpStatus`. A found candidate adds `variable`, `file`, `length`, `last4` and, when not used, `sameKeyAsUsed`; `found: null` means the key file could not be checked (`fileProblem`, `fileProblemCode`).
- `effective.<capability>.allowed` is `true`, `false` or `null` (unknown). `blockedBy` lists `server_role`, `unconfirmed`, `folder_unavailable`, `command_mode`, `origin_policy` and `policy_invalid`. Both local read-only guards still permit `access list` when the role grants `manage_access`.
- `restrictions.commandMode.state` is `read-only`, `off` or `invalid`; `originPolicy.state` adds `not-applicable` for a local or missing target; `policyFile.state` is `absent`, `ok` or `invalid`.
- `app` is `{running: false}`, `{running: "unknown", problem}` or `{running: true, selected, health, access, matchesCliTarget}`, where `selected` is `{id, name, kind, root | url}` or `null`.

### Protected remote targets

For a target marked read-only during installation, the CLI permits only this explicit retrieval allowlist:

| Allowed | Blocked |
| --- | --- |
| `status`, `tree`/`overview`, `search`, `recall`, `expand`, `show` | `index`, `remember`, `wrapup`, document `update`, and remote `process` |
| `dream` (stateless window read), `access whoami` | Deprecated batch mutation flags remain rejected |
| Matching `run memory:status/tree/overview/search/recall/expand/show` recipes | Matching mutation recipes and future unclassified remote operations |

Legacy dream flags fail with deprecation guidance; they cannot turn a window read into a batch mutation. Rejection occurs before credentials, stdin/files, wrapup recall, idempotency creation, or HTTP transport. Local roots and unlisted remote origins keep their existing behavior.

The error code is `JUMPYBRAIN_REMOTE_TARGET_READ_ONLY`. It describes a local advisory safety guard; server-side authorization is still required for security.

### Read-only command mode

Read-only command mode blocks every state-changing command of this CLI, for local roots and remote targets alike. Turn it on for an installation with the installer's [`--read-only-commands`](install.md#read-only-command-mode), or for one process with `JUMPYBRAIN_READ_ONLY_COMMANDS=1`.

| Allowed | Blocked |
| --- | --- |
| `status`, `tree`/`overview`, `search`, `recall`, `expand`, `show`, `diff`, `dream` windows and their `run memory:*` recipes | `remember`, `wrapup`, document `update`, `delete` (including its preview), `index`, `process`, `init`, and their recipes |
| `access whoami`, `access list`, `attention list`, `board list/show/status`, `drawings list/show`, `collaborate open/watch` | `access issue/revoke`, `attention settle/snooze/bring-back`, board changes, `drawings update`, `collaborate` editing and streaming |
| `migrate remote` without `--apply` | `migrate remote --apply`, `migrate obsidian`, `migrate logseq` |
| `connections list/test`, `project status`, `identity` (show), `backend status/list`, `extensions list/check`, `smart-search` (status) | `connections add/remove/select`, `project trust/untrust`, `identity --name`, `backend start/stop`, other `extensions` operations, `serve`, `smart-search on/off` |
| `doctor`, `instructions`, `help`, `version`, `feedback`, `update --dry-run` | `update` (run the installer again instead), and any command not listed as allowed |

A blocked command fails with `JUMPYBRAIN_READ_ONLY_COMMANDS` (JSON error code `read_only_commands`) before the CLI reads an access key, stdin or an input file, contacts a server, creates a root or starts a backend. Allowed commands behave exactly as without the mode. If the policy file cannot be read, or the variable has a value other than `1`, `true`, `0` or `false`, state-changing commands fail closed until that is corrected.

Limits: this is a local guard on this CLI, defense in depth rather than authorization. Someone who can change the environment or the policy file, or who uses another client, is not bound by it. Give the client a reader key so the server refuses writes and key management itself. `feedback` stays available because it sends only the message you type to support and touches no memory. Ordinary local `recall`/`search` may still repair a local brain's rebuildable index; add `--read-only` for none.

## Basic CLI commands

| Command | Human explanation |
| --- | --- |
| `jumpybrain` | Print CLI usage help. |
| `jumpybrain help` | Print CLI usage help. |
| `jumpybrain --help` | Print CLI usage help. |
| `jumpybrain -h` | Print CLI usage help. |
| `jumpybrain help <command> [subcommand]` | Print command-specific help without running the operation. |
| `jumpybrain --version` | Print the installed jumpyBrain version. |
| `jumpybrain version` | Print the installed jumpyBrain version. |
| `jumpybrain -v` | Print the installed jumpyBrain version. |
| `jumpybrain instructions [--topic recall\|expand\|write\|maintenance\|feedback\|board\|setup\|all]` | Print copyable instructions that tell coding agents when to recall, remember, and wrap up memory. |
| `jumpybrain feedback [--message "..."] [--dry-run] [--id <UUID-v4>] [--json]` | Send explicit product feedback to the developers through the UI support relay, or preview it without sending. |
| `jumpybrain agent-hint` | Alias for `jumpybrain instructions`. |
| `jumpybrain board --help` | Manage canonical boards and read initiative status with `--root` or `--target-url`; no running app required. See [boards for agents](boards.md). |
| `jumpybrain drawings list\|show\|update` | List, read and hash-checked replace Excalidraw drawings in `drawings/`, locally or with `--target-url`. See [drawings](#drawings). |
| `jumpybrain doctor [--root <memory-root>] [--probe-query <text>] [--json] [--check]` | Inspect CLI, Node, QMD, root compatibility/readiness and optional integration file presence. Optionally test read-only lexical execution. `--check` exits 1 when a required check or requested probe fails. |
| `jumpybrain update [--dry-run] [--install-root <path>]` | For a standard paired Mac installation, prepare one published release through the running app (Restart there), or install app/runtime/CLI together and verify startup when the app is quit. CLI-only installs retain their recorded source/ref workflow; a legacy standalone companion that runs from the runtime blocks the update until it is migrated with `npm run desktop:setup`. Custom/pinned paired policies require the app-only exception. `--dry-run` previews without changes. |
| `jumpybrain serve --root <memory-root> --host <host> --port <port> [--api-key <key>] [--public-base-url <url>] [--init]` | Start a jumpyBrain HTTP server backed by a server-local Markdown memory root. Use `--init` to initialize the root before serving. |
| `jumpybrain run memory:<recipe> ...` | Run a memory recipe command, usually from an agent integration or workspace-discovered memory root. See the `run memory:*` section below. |

## Product feedback

```sh
jumpybrain feedback --message "Version X: command Y returned Z; expected W" --dry-run --json
jumpybrain feedback --message "Version X: command Y returned Z; expected W" --json
cat feedback.txt | jumpybrain feedback --json
```

`feedback` sends the supplied message to jumpyBrain developers through the [same support relay as the UI](feedback-delivery.md). It works without a memory root, memory-server API key, running app or healthy brain. It rejects memory target flags and never reads the device's memory access policy. `--message` takes precedence over stdin; otherwise stdin is required. Messages must be nonblank and at most 4,000 characters. All flags are strict and may appear only once; booleans take no value. Use `feedback --help` for short agent guidance.

Only the text and a report ID are sent; diagnostics are always null. No automatic notes, transcripts, paths, environment details or logs are collected. Agents should send only with user authorization and include a sanitized version, reproduction, expected and actual behavior. Supplied text is not automatically redacted.

`--dry-run` makes no network request and prints the report (`{dryRun:true,report}` with `--json`). Successful delivery exits 0 and returns `{accepted:true,id}` in JSON, meaning service acceptance, not verified inbox receipt. Delivery failures exit 1 and return `{accepted:false,id,error:{code,message}}`; `feedback_unconfirmed` may mean the server accepted the report but its response was lost. Input errors exit nonzero on stderr before sending. The CLI does not save drafts or automatically retry. Keep your text; for an intentional retry of the same report pass its returned `--id` and identical text. The relay passes that stable ID as the provider's idempotency key; do not reuse it for a different message.

The bundled public endpoint and runtime `JUMPYBRAIN_FEEDBACK_URL` override are shared with the UI; an empty override disables delivery. Redirects are refused, requests time out after 15 seconds, and errors do not print remote bodies or credentials. Inbox reading remains the repository operator workflow in [checking feedback](check-feedback.md), not a public CLI capability.

## Desktop extensions

Extension management is desktop-local and accepts `--directory <extensions-directory>` and `--json`. It rejects memory-root/remote-target flags; normal memory commands do not activate extensions. The default directory is `~/Library/Application Support/jumpyBrain Companion/extensions`. See [extension authoring and trust](extensions.md).

| Command | Human explanation |
| --- | --- |
| `jumpybrain extensions check --source <local-package>` | Compile in disposable storage without registration/execution or live-host access; bounded local file/line diagnostics, exit 1 on failure. |
| `jumpybrain extensions install --source <local-package>` | Register/link an explicit local TS/JS package and prepare its code. `link` is an alias. An active companion owns activation; offline preparation executes no factory. |
| `jumpybrain extensions list` | List configured packages or the matching live host's status. |
| `jumpybrain extensions enable --id <id>` | Enable a configured package. |
| `jumpybrain extensions disable --id <id>` | Disable it and remove its owned capabilities from an active host. |
| `jumpybrain extensions reload` | Prepare source changes and reload the matching host, or prepare offline for its next start. |
| `jumpybrain extensions remove --id <id>` | Unregister a package while preserving its local extension state. |

## Local memory setup and status

| Command | Human explanation |
| --- | --- |
| `jumpybrain init --root <memory-root> [--force] [--json]` | Create or refresh a local memory root with `jumpybrain.json`, standard memory folders, and ignored derived state. |
| `jumpybrain status --root <memory-root> [--json]` | Check whether a local memory root is initialized, compatible, and ready to use. |
| `jumpybrain status --target-url <url> [--json]` | Check whether a remote jumpyBrain server memory target is ready to use, and which [access key](#remote-access-keys) it accepted (source and fingerprint, never the key). |
| `jumpybrain status --all [--directory <support-directory>] [--json]` | One overview for agents: the CLI's target with its key source and health, every Mac app connection (local or remote, health, effective `access` from the server role, active) and `staleLocalRoots`, local connections whose folder is missing. Reports `app.running: false` when the app is closed. Never prints a key; changes no notes or connections. Health checks may start the active local brain's engine, as opening the app does. |
| `jumpybrain index --root <memory-root> [--rebuild] [--semantic-model <absolute-local-gguf> \| --lexical] [--json]` | Update derived search state incrementally; persist explicit policy or request a rebuild. |
| `jumpybrain smart-search [status \| on [--download-model \| --model-file <path>] [--rebuild] \| off [--remove-model]] --root <memory-root> [--json]` | Show whether a local brain uses **keyword search** or **smart search**, or turn smart search on or off. `on` explains the 334 MB model download and fetches nothing until repeated with `--download-model`; `off` returns to keyword search and keeps the model unless `--remove-model`. See [smart search](#smart-search). |
| `jumpybrain index --target-url <url> [--rebuild] [--json]` | Update server-derived search state using its persisted policy. Requires `JUMPYBRAIN_API_KEY`; model/policy flags are server-local only. |
| `jumpybrain tree --root <memory-root> [--connections] [--show-files] [--limit <n>] [--json]` | Show a map of a local memory root: buckets, document counts, tags, index freshness, and optionally file lists and Markdown/wiki-link connections. It does not print full memory bodies. |
| `jumpybrain tree --target-url <url> [--connections] [--show-files] [--limit <n>] [--json]` | Show the same memory overview for a hosted/shared memory server. Requires `JUMPYBRAIN_API_KEY`. |
| `jumpybrain overview ...` | Alias for `jumpybrain tree ...`. |

### Smart search

**Keyword search** (QMD full-text search, the `lexical` policy) is the default and needs no model. **Smart search** (the `semantic` policy) also finds notes that say the same thing in other words. It runs only on the computer that holds the brain and sends no notes anywhere; only the one-time model download uses the internet.

```bash
jumpybrain smart-search --root <brain>                       # status (default action)
jumpybrain smart-search on --root <brain>                    # outcome, download size, disk, model terms; nothing fetched
jumpybrain smart-search on --root <brain> --download-model   # download + verify the pinned model, then index
jumpybrain smart-search off --root <brain> [--remove-model]  # keyword search again; optionally free the model's 334 MB
```

Speed and memory: the brain's root backend (or `serve`) keeps the model loaded in one worker for **30 minutes after the last smart search**, and loads it in the background when it starts for a brain whose smart search is ready. Searches after the first are therefore about as fast as keyword search, and the model uses a few hundred MB of extra memory while loaded. `JUMPYBRAIN_SMART_SEARCH_IDLE_MS` (whole milliseconds; `0` keeps the model loaded while the backend runs) changes the window; set it before the backend starts. `jumpybrain backend stop --root <brain>` frees the memory at once. Results are the same as the previous one-shot search; see [warm smart search](../src/adapters/qmd/qmd.docs.md#warm-smart-search).

If indexing fails right after `on` switched a keyword-search brain, it is put back on keyword search and the model stays downloaded; `on --rebuild` is needed when the brain was indexed with another model before. `on` is the same consent flow as `index --setup-semantic [--download-model | --model-file <absolute-path>]`, and `off` is `index --lexical`; both older spellings keep working. The model file is shared by the brains on this computer, so `off` keeps it unless you pass `--remove-model`; another brain that used it then needs `smart-search on` again. `status` is observational and allowed in [read-only command mode](#read-only-command-mode); `on` and `off` change the brain's policy and are blocked there. Remote targets are refused: turn smart search on where the brain lives. `status` and `doctor` print `Search: keyword search` or `Search: smart search …` and add `search: "keyword" | "smart"` to their JSON; `semanticSetup` keeps the precise state.

### Indexing policy and recovery

Install **@tobilu/qmd@2.9.0** (CLI and SDK together; doctor reports a transitional 2.8.3 as outdated). New/unconfigured roots default to lexical indexing. To enable semantic retrieval, provision a local embedding GGUF first:

```bash
jumpybrain index --root <memory-root> --semantic-model /absolute/models/embedding.gguf
jumpybrain index --root <memory-root>                 # reuse persisted policy/vectors
jumpybrain index --root <memory-root> --lexical       # intentionally disable semantic retrieval
jumpybrain index --root <memory-root> --rebuild       # explicit regeneration
jumpybrain index --target-url <url> --rebuild          # uses server-local policy
```

`--lexical` and `--semantic-model` are mutually exclusive; `--lexical` and `--rebuild` are valueless booleans. Policy lives in root `jumpybrain.json`, not `.jumpybrain/`. Legacy unconfigured roots may explicitly migrate with truthy `JUMPYBRAIN_QMD_EMBED` plus an absolute local `QMD_EMBED_MODEL`; environment settings are ignored once configured. Changed models and older unidentified semantic vectors require `--rebuild`.

Status/doctor report freshness, available modes, embedding coverage, and safe failures without inference/download. Search/recall warn about partial fallback or stale/incomplete state; total backend failure is an error, not “no memories.” Index JSON adds work counts (`embedded` counts chunks). `/health` is only liveness. For interrupted publication, busy locks, physically corrupt SQLite, and safe derived-state deletion, see [recovery limits](technical.md#readiness-and-recovery); `--rebuild` does not repair corrupt SQLite.

Engine presence proves the pinned CLI/SDK files and version, not retrieval. Freshness compares source/policy/model stats with the published manifest; embedding coverage and modes describe recorded index capability, not tested inference or relevance. `disabled` is intentional lexical policy; `incomplete`/`unknown` do not promise semantic discovery. Lexical-only search can miss paraphrases. Semantic setup is opt-in: use an already provisioned, compatible embedding GGUF and the explicit index command above. There is no automatic/default-model download. Native QMD dependencies must already work on the host; missing runtime/model support fails rather than building/downloading it. Model disk bytes, derived vectors and indexing/query RAM/time are separate costs that vary by corpus/hardware/model; no portable RAM minimum is verified. The [provisioned semantic smoke](../tasks/done/2026-10-10_tasks-semantic-index-reliability.md) records one macOS ARM64/Node 26.7/QMD 2.8.3 embeddinggemma Q8_0 run (333,590,944 model bytes), not a default, current rerun or VPS guarantee. Reuse `scripts/semantic-index-smoke.mjs` only after explicit provisioning; do not infer quality from engine presence.

Doctor validates flags before probes and never initializes, repairs, starts a backend, changes counters, downloads or prints memory matches. Default `retrievalProbe.status` is `not_run`. Explicit `--probe-query <text>` (1–512 characters, nonblank) runs the existing strict read-only lexical path with limit 1 and a five-second retrieval deadline. It requires a closed published generation; busy/pending/WAL-active/invalid state fails without recovery. `passed` means execution returned a result, `empty` means execution returned none, and `failed` means execution was unavailable/failed; neither success establishes relevance, completeness, semantic inference or answer correctness. Warnings retain stale/partial and semantic-omission signals. The limit bounds returned rows, not candidate scanning or source bytes; synchronous parsing/filesystem work is not a hard wall-clock guarantee. Query text and snippets are omitted from the report. Unhealthy reports exit 0; `--check` exits 1 for required checks or a requested probe failure, excluding freshness and optional integrations. A stale or empty successful probe can therefore coexist with `ok: true`. QMD version inspection has its own five-second bound; neither probe tests host activation or whole-database integrity.

`integrationsScope: "global"` reports home file presence. Explicit roots add `projectRoot`/`projectIntegrations` (root, or parent of `memory`). Codex/Claude paths: `.agents/skills/jumpybrain-memory/SKILL.md`, `.claude/skills/jumpybrain-memory/SKILL.md`; Pi: `.pi/extensions/jumpybrain-memory.ts` (project), `.pi/agent/extensions/` (global). No cwd/ancestor lookup or activation proof.

A missing selected root gets a shell-quoted same-root init hint; config/access failures never redirect. Correct or unset a bad `JUMPYBRAIN_QMD_BIN` before reinstalling; explicit overrides remain authoritative.

## App connections

Requires the running Mac companion; otherwise fails without file edits. `--directory` overrides `~/Library/Application Support/jumpyBrain Companion`. `--json` returns profiles, `activeId`, and `revision` without credentials.

```sh
jumpybrain connections list --json
jumpybrain connections add --name "Work" --root /existing/brain --revision 0
jumpybrain connections add --name "Team" --url https://memory.example.com --key-env JUMPYBRAIN_API_KEY --revision 1
printf '%s' "$KEY" | jumpybrain connections add --name "Team" --url https://memory.example.com --key-stdin --revision 1
jumpybrain connections test --id <profile-id>
jumpybrain connections select --id <local-profile-id> --revision 2
jumpybrain connections remove --id <inactive-profile-id> --revision 3
```

Use listed revisions; refresh and retry deliberately after conflicts. Selection requires saved drafts; active removal is refused. Add canonicalizes an existing root without initialization/indexing; removal preserves notes. First registration becomes app-active through the barrier. Selection affects only the app; CLI operations use their own selectors.

A remote connection takes an HTTPS origin (or an HTTP loopback origin) and its key from stdin (`--key-stdin`, one trailing newline removed) or from a named variable (`--key-env VAR`: the CLI's environment, else that variable in `~/.config/jumpybrain/.env`). Keys are never command arguments and never printed. The app stores the key in `~/.config/jumpybrain/.env`, where the CLI also finds it for the same `--target-url`; if that file already holds the identical key under another variable (such as `JUMPYBRAIN_API_KEY`), the connection refers to that variable instead of writing a second copy. What a remote connection may do in the app is the role of its key on the server (reader, writer or admin); the app has no separate write switch, and the removed `--allow-writes` flag is accepted and ignored with a note. `connections test` and `status --all` report each connection's effective access as the app resolved it: the role and its named capabilities (`read`, `write`, `manage_access`), `local folder` for a local brain, or `access not confirmed` when the server could not be asked. `access whoami` shows the selected connection's role beside the CLI's own. Removing a remote connection also removes its saved key line (a referenced variable stays). Selecting a remote connection stays in Settings.

`connections test --id` checks one connection without selecting it: `connected`, `authentication_failed` (the server rejected the saved key), `credential_unavailable`, `offline`, or `available` for an inactive local folder. `connections list` marks each local connection `available: false` when its folder or `jumpybrain.json` is gone, and prints a removal hint; the app never opens or writes such a folder.

## Comparing and migrating to a shared server

```sh
jumpybrain diff --root <local-brain> --target-url <server> [--all] [--json]
jumpybrain migrate remote --root <local-brain> --target-url <server> [--dry-run | --apply] [--json]
```

`diff` reads both brains and reports each note (matched by memory ID, else by path) and drawing (by name): `same`, `metadata` (same body, different frontmatter), `local-newer`, `remote-newer`, `differs` (both changed and the declared `updated_at` dates cannot order them), `local-only`, `remote-only`. Only declared dates order notes; file times are ignored because copies and checkouts reset them. Differing drawings are always `differs`. A note found at different paths is marked `moved`. Text output hides matching items unless `--all`; `--json` lists every item with hashes and dates, never bodies.

`migrate remote` plans by default (`--dry-run` says so explicitly). `--apply` copies notes missing on the server byte for byte to the same path with the same ID, copies missing drawings, and replaces server notes whose local version is newer, each guarded by the hash `diff` saw. It never deletes, never moves, never overwrites remote-newer or unordered work, and refuses paths the server already uses for another note; each skipped item is listed with its reason. Local notes without an ID are skipped: stamp IDs locally first with `jumpybrain process --root <local> --mode ensure-ids --apply`. A note or drawing that changed after planning is skipped, not overwritten. Updated notes get the server's own edit metadata, so a later `diff` shows them as `metadata`. The server marks its index stale and refreshes it as usual. A device-local read-only origin allows `diff` and the dry run and refuses `--apply`. Requires a server with the hashed file listing (this version or later).

## Obsidian import (local only)

```text
jumpybrain migrate obsidian --source <vault> --root <memory-root> [--apply] [--fail-on-conflict] [--json]
```

Default is a non-mutating preview. Recursively import regular root/nested Markdown into literal `notes/<relative>` paths; source YAML and body bytes are preserved beneath independent jumpyBrain metadata. Daily notes remain ordinary notes. Hidden support, symlinks and non-Markdown/attachments are omitted; hardlinked/special active files, unsafe paths, overlapping roots and collisions fail. No plugin evaluation, attachment copy or link rewriting occurs. Source aliases, dates and protected properties remain body text.

Both paths are required. Unknown/repeated flags and Obsidian `--body-format` fail; booleans accept bare flags or explicit true/false. Remote flags are rejected before credentials/network. Apply is transactional and source-authoritative, with stable managed IDs, no-op reruns and identity-checked removal reconciliation. `--fail-on-conflict` blocks independent destination edits. Separate versioned ownership refuses a different vault path and overlapping Logseq mappings. JSON contains counts, relative metadata/hashes, advisory reference/omission counts and `indexed: false`, never bodies. Index only the destination afterward. See [Obsidian import](obsidian-migration.md) for examples, recovery and rendering/graph limits.

## Logseq migration (local only)

```bash
jumpybrain migrate logseq --source <vault> --root <memory-root> [--body-format readable|preserve] [--apply] [--fail-on-conflict] [--json]
```

Default is a non-mutating dry-run. Import classic Logseq `pages/**/*.md` into `notes/` and `journals/**/*.md` into `sessions/`, under a new frontmatter envelope. Default `readable` removes outer prose/heading outline dashes; tasks, child lists, code and opaque syntax retain structure with explicit limitations. `--body-format preserve` retains exact original body bytes. Format values are strict; previews pin the selected format and report converted/preserved/limited counts. Trusted version-one imports can upgrade with stable IDs; unchanged sources can still need output conversion. `--apply` explicitly writes the destination; the source stays untouched. Reruns overwrite mapped destination edits by default and delete missing-source outputs owned by the prior manifest. `--fail-on-conflict` provides a conservative destination-conflict check, not a merge.

Both paths are required; booleans accept bare flags or explicit `true`/`false`, not arbitrary strings. Remote flags are rejected before policy/credentials/network. JSON returns the app plan/result (counts, relative mappings/hashes, warnings/errors, manifest, `dryRun`, `applied`, `indexed: false`) without bodies. After successful apply, ordinary local recall/search repairs derived state automatically; run `jumpybrain index --root <memory-root>` explicitly to index immediately or configure policy. See [Logseq migration](logseq-migration.md) for limitations, asset omissions, manifest ownership, and safe reruns.

## Reading and retrieving memory

Local recall/search (including compact output and recipes) automatically repair missing/stale derived indexes. Repair, query, and verification share the finite search deadline; concurrent external changes can still produce explicitly partial evidence. Fresh recall runs no indexing worker/models. Automatic repair preserves Markdown and `jumpybrain.json` bytes/absence, uses configured policy or lexical by default, ignores legacy environment migration, and never selects rebuild or downloads models. Provision dependencies/models explicitly; incompatible models require operator intervention.

Use `--no-refresh` to skip repair and pending-publication recovery (`refresh: false` in runtime rich/compact options). This is **not a zero-filesystem-write mode**: searches retain temporary PID-lock coordination. Missing indexes and pending publication are errors; stale published evidence is labeled partial. Status/show/expand never repair. Hosted reads always use the nonrepairing path; server maintenance checks actual canonical freshness every five minutes, including external/git-pull changes. Protected remote clients never send a hidden index command.

| Command | Human explanation |
| --- | --- |
| `jumpybrain recall --root <memory-root> --topic "..." [--limit <n>] [--depth shallow\|normal\|deep] [--json]` | Retrieve prior memories relevant to a current task/topic, with snippets and provenance. Default limit is 5. |
| `jumpybrain recall --root <memory-root> --query "..." [--limit <n>] [--depth shallow\|normal\|deep] [--json]` | Ask a specific memory question and retrieve matching snippets. Default limit is 5 for `recall`. |
| `jumpybrain recall --target-url <url> --topic "..." [--limit <n>] [--depth shallow\|normal\|deep] [--json]` | Retrieve relevant memory from a hosted/shared server. Requires `JUMPYBRAIN_API_KEY`. |
| `jumpybrain recall --target-url <url> --query "..." [--limit <n>] [--depth shallow\|normal\|deep] [--json]` | Ask a specific memory question against a hosted/shared server. Requires `JUMPYBRAIN_API_KEY`. |
| `jumpybrain search --root <memory-root> --query "..." [--limit <n>] [--depth shallow\|normal\|deep] [--json]` | Search memory for a given search term or question. Default limit is 10. |
| `jumpybrain search --target-url <url> --query "..." [--limit <n>] [--depth shallow\|normal\|deep] [--json]` | Search hosted/shared memory. Requires `JUMPYBRAIN_API_KEY`. |
| `jumpybrain expand --root <memory-root> --id <mem_id> --if-match sha256:<hash> [--start-line <n> --end-line <n> \| --section-line <n>] [--max-bytes <n>] [--json]` | Read hash-checked, byte-bounded source evidence. Always JSON. |
| `jumpybrain expand --target-url <url> --id <mem_id> --if-match sha256:<hash> [--start-line <n> --end-line <n> \| --section-line <n>] [--max-bytes <n>] [--json]` | The same bounded read on a hosted server; requires `JUMPYBRAIN_API_KEY`. |
| `jumpybrain show --root <memory-root> --id <mem_id> [--json]` | Read the full Markdown document for a specific memory ID, including its content hash for safe edits. |
| `jumpybrain show --target-url <url> --id <mem_id> [--json]` | Read a full memory document from a remote server by ID. Requires `JUMPYBRAIN_API_KEY`. |

In `show --json`, `content` is the whole file, frontmatter included, exactly as stored; `contentHash` covers those bytes and is the `--if-match` value for `update`. `body` is the exact text after the frontmatter block (line endings preserved), for comparing note text without metadata. To compare a local brain with a server, use `jumpybrain diff`.

Retrieval depth changes what kind of memory is favored:

- `--depth shallow` favors compressed/current memory such as pages and decisions.
- `--depth normal` (the default) weights all memory types equally. Both normal and shallow prefer relevant `dream: true` maps that the ordinary search finds; reindex after editing them.
- `--depth deep` allows more raw session evidence to surface without the dream boost. Explicit source/historical queries also omit that boost. Unrelated dream pages must not dominate; roots without dream pages retain ordinary retrieval.

### Strict read-only retrieval

Add valueless `--read-only` to local/hosted recall/search, compact output or recipes (`readOnly:true` in runtime). Unlike `--no-refresh`, it performs **no derived-state writes**, including temporary locks/schema/cache. It uses the same pinned QMD engine's lexical functions on immutable read-only SQLite, not models. It requires an existing closed published generation and refuses locks (even abandoned ones), pending publication, nonempty WAL, corrupt/mismatched or concurrently changed indexes. Ask authorized maintenance to recover/checkpoint/rebuild outside strict mode; no fallback silently writes. It reports partial `read_only_index` and, on semantic-capable indexes, `read_only_lexical_fallback`. It is not a filesystem snapshot. Remote clients first inspect observational status capability; older servers require upgrade before retrieval is attempted.

Keyword fallback is likewise explicit: only successful strict discovery with no eligible candidates can use up to two meaningful lexical singleton queries in **spare** slots of the existing eight-call budget. Quotes, exclusions, paths/identifiers and Boolean constraints suppress relaxation, vector discovery and token-only temporal backfill; skipped semantic work reports `query_constraints_lexical_only`. `keyword_query_relaxed` marks partial-topic evidence, not a complete answer; unrelated partial matches/noise can still occur. Strict successful retrieval remains unchanged.

An empty result can carry the advisory code `no_matches_try_fewer_keywords`. It appears only when a text (lexical) search of two or more keywords completed against a fresh index and matched nothing: text search needs the keywords to appear together, so `SAP C4C CRM step setup` can miss a note that `SAP C4C` finds. Text output shows `No memory matches found. Try fewer keywords; text search needs them to appear together.`; `--json` and `--compact` list the code in `retrieval.warnings`, local and hosted alike. The CLI does not rerun or broaden the query for you, and the code does not mark retrieval partial. It is omitted when semantic search ran, when a backend query failed, when the index is stale, when a date range was requested, for single-keyword queries, and when matching evidence existed but did not fit a `--max-bytes` budget; those cases keep their own warnings and omission counts.

### Explicit temporal retrieval

Search, recall, and their `run memory:*` recipes accept these optional flags on local or remote targets, with either rich or compact output:

| Flag | Contract |
| --- | --- |
| `--from <date>` | Inclusive evidence-date lower bound. |
| `--to <date>` | Date-only upper bound includes the whole UTC day; timezone-explicit timestamp upper bound is exclusive. |
| `--reference-date <YYYY-MM-DD>` | Explicit UTC anchor required for any `t-Nd` bound; never inferred from the current clock. |
| `--order relevance\|chronological` | Default relevance within the scope; chronological orders evidence oldest first. Chronological alone is permitted. |

```bash
jumpybrain recall --root <memory-root> --query "release decision" --from t-7d --to t-0d --reference-date 2025-01-08 --order chronological
jumpybrain run memory:search --target-url <url> --query "release decision" --from 2025-01-01 --to 2025-01-08 --compact
```

Use real ISO calendar dates or timezone-explicit ISO timestamps with at most three fractional-second digits (millisecond precision). Natural-language dates in the query do not create filters. All recall/search forms parse strictly: malformed/missing values, unknown/repeated flags, and valued booleans fail before credentials. An empty/reversed resolved interval is invalid.

The scope is **document evidence time**, not fact-validity time or last modification. Valid explicit `date` wins; recognized dated session filenames are the conservative fallback. Invalid explicit dates are not replaced by filename/creation dates. Undated syntheses do not acquire dates from filenames; creation/import/mtime never establishes evidence time. Date-bounded retrieval excludes unknown dates; chronological-only retrieval can retain them. Inspect returned coverage and partial/stale warnings: bounded discovery and result limits are not exhaustive corpus coverage, and newest is not necessarily correct.

Rich JSON adds `temporal: { interval, coverage }` and evidence-date provenance. Plain output shows the resolved half-open UTC interval, evidence-date basis, explicit `conflicts_with`/`supersedes` declarations and warnings; declarations are not adjudicated truth. New clients reject servers that omit or mismatch the requested resolved interval, with upgrade guidance and no unfiltered fallback.

### Compact recall/search and conditional expansion

Add `--compact [--max-bytes <n>] [--diagnostics]` to any `recall` or `search` command, locally or remotely:

```bash
jumpybrain recall --root <memory-root> --query "<question>" --compact --max-bytes 8192
jumpybrain search --target-url <url> --query "<question>" --compact --diagnostics
```

Successful compact and `expand` output is always `JSON.stringify(packet) + "\n"`: one compact JSON object plus one LF, with no banners, even without `--json`. Legacy text and non-compact `--json` output are unchanged. `--compact` and `--diagnostics` take no value; search/recall reject `--max-bytes` or `--diagnostics` without `--compact`.

`--max-bytes` is an integer from **1024 to 65536**, default **8192**. It caps actual serialized UTF-8 bytes, not tokens, including the entire successful packet envelope, diagnostics, JSON escaping, and final LF. HTTP headers and error packets are outside this cap. Diagnostics compete with evidence for space; oversized recall passages are omitted rather than shortened.

Compact is **bounded, not universally smaller**: its envelope, citations, source-version hashes, and other metadata can make it larger than plain text at small result counts. Choose text for readable snippets or compact for a predictable aggregate cap and verified expansion handles; neither is universally best. Compact reuses the existing excerpts (each bounded at 1,000 characters). Increasing `--max-bytes` can admit more passages, but does not enlarge an individual excerpt or recover its omitted qualifications. A byte cap is not a token budget or an answer-quality guarantee.

Compact packets contain `passages`, citations, `readiness`, `retrieval` warnings, and candidate-relative `omitted` counts. Their `partial: true` means selected evidence, not a complete answer/document. The existing `date` describes only valid creation metadata (`basis: "written"`), otherwise `basis: "unknown"`. An explicit temporal request adds the resolved `temporal` envelope, separate passage `evidenceDate`, and optional declared `relationships`, all inside the same byte budget. Without temporal flags, these additions are absent. Changed source frontmatter/body-start coordinates or incomplete headers during verification cause candidate omission and a partial `source_changed` warning, including ID-less sources. Fix malformed headers, refresh the index and retry. See the [packet contract](shared-memory-protocol.md#post-memoriesallrecallcompact).

Answer from sufficient passages. Plain text provides path/line citations, **not verified ID/hash expansion handles**. For text evidence gaps, narrow recall on the same root/target. With local filesystem access, a file tool can read a cited range after resolving the actual source root (including configured `indexRoot`); this is an ordinary current-file read, not hash-checked expansion, and edited source coordinates may have shifted. For guarded local or hosted expansion, rerun the relevant query with `--compact` and select `expansion.available: true`. Do not invent a hash, use a hit ID, or assume a citation alone meets the precondition.

Expand the relevant lines/section on the **same target**, using the available passage's `expansion.id` and `expansion.expectedContentHash`:

```bash
jumpybrain expand --root <memory-root> --id <mem_id> --if-match sha256:<hash> --start-line 20 --end-line 40
jumpybrain expand --target-url <url> --id <mem_id> --if-match sha256:<hash> --section-line 25
```

Lines are inclusive, 1-based, and include frontmatter. Omitted start/end bounds default to the document's first/last line; no range requests the whole document scope, still byte-bounded. `--section-line` selects the body anchor's enclosing heading section (including subsections) and cannot combine with line bounds. `text` preserves exact whole lines; cite actual `startLine`/`endLine`, not requested bounds. `partial`/`omittedLines` concern only the requested scope. Continue a partial response with `--start-line <continuationLine> --end-line <requestedEndLine>` and the **same hash** (not `--section-line`). A bounded section prefix may not reach the anchor.

Stale hash/source means refresh recall and reassess evidence, not bypass the precondition. Missing/duplicate IDs never authorize stamping or repair during reads. Unavailable expansion can require a narrower query or an explicitly authorized source refresh; unsupported servers fail with upgrade guidance, **without full-document fallback**. A minimum envelope or first whole line that cannot fit is an error; increase the budget within its bounds or choose another range. Expansion never returns a substring of that line: if it cannot fit even at 65536 bytes including the envelope/escaping, that line is unavailable through bounded expansion. A larger recall budget cannot fix this. Prefer real Markdown headings, separate paragraphs, and manageable source lines; see [source structure](memory-format.md#structure-for-selective-retrieval). `show` remains the explicit whole-document read for editing or broader context, with no range flags.

## Writing and editing memory

`remember` and `run memory:remember` accept optional `--date 2024-02-29` or `--date '2024-03-01T01:30:00+02:00'` for a declared document evidence date, locally and remotely. Real calendar dates and timezone-explicit ISO timestamps are accepted; impossible dates, timezone-less timestamps, relative dates, nonstring API values, and missing/repeated flags fail before saving. Both `--date value` and `--date=value` work. Remember flags are strict; only `--tag` may repeat, and `--dream` retains its optional `true`/`false` spellings.

Backfill dates deliberately. The supplied date/offset is retained exactly; IDs, `created_at`, `updated_at`, and filename prefixes remain writer-owned and use current writing time. Omitting `--date` preserves existing creation behavior. Stdin remains body-only: embedded frontmatter cannot supply creation metadata. An evidence date does not verify event chronology or date every claim in a multi-period synthesis; keep uncertainty and source periods in the body. Body-only/hash-checked updates preserve an omitted `date`; explicit frontmatter can correct it or set `date: ""` to mark evidence time unknown.

Creation JSON preserves existing fields and adds `saved:true`, canonical `id`/`file`, compatibility `indexed`, and `indexing.status: indexed | pending | failed`. Local remember uses nonpersisting freshness after publication and verifies the saved identity is covered; memories excluded by configured `indexRoot` remain pending with explicit scope guidance. Wrapup/hosted writes defer indexing. Saved/index-failed creation exits **0** with explicit partial-success diagnostics; repair indexing for the same root/target, never recreate the memory. Validation/publication errors still fail. Hosted late replay-storage failure also retains identity (`creation_replay_failed`) but warns that reusing the creation key may not be safe. Lost responses/crashes remain uncertain and are never automatically retried.

| Command | Human explanation |
| --- | --- |
| `cat memory.md \| jumpybrain remember --root <memory-root> --type <type> --title "..." [--tag <tag>] [--date <ISO-date>] [--json]` | Store a new durable memory from stdin. Types include `note`, `finding`, `decision`, `preference`, and `page`; add `--dream` for a dream-marked page. Local writes are indexed automatically. |
| `cat memory.md \| jumpybrain remember --target-url <url> --type <type> --title "..." [--tag <tag>] [--date <ISO-date>] [--json]` | Store a new durable memory on a hosted/shared server. Requires `JUMPYBRAIN_API_KEY`. Remote writes mark the server index stale until the next index run. |
| `cat wrapup.md \| jumpybrain wrapup --root <memory-root> --title "..." [--topic "..."] [--limit <n>] [--tag <tag>] [--json]` | Write an end-of-session wrapup from stdin. If `--topic` is provided, jumpyBrain first recalls related memory and prints it before writing. |
| `cat wrapup.md \| jumpybrain wrapup --target-url <url> --title "..." [--topic "..."] [--limit <n>] [--tag <tag>] [--json]` | Write an end-of-session wrapup to hosted/shared memory. Requires `JUMPYBRAIN_API_KEY`. |
| `cat revised.md \| jumpybrain update --root <memory-root> --id <mem_id> --if-match <contentHash> [--json]` | Intentional whole-note replacement. Get `<contentHash>` from `jumpybrain show`; reject intervening changes. Prefer [collaboration](collaboration.md#streaming-agents) for ongoing concurrent edits. |
| `cat revised.md \| jumpybrain update --target-url <url> --id <mem_id> --if-match <contentHash> [--json]` | Intentional whole-note replacement on the authorized remote target, guarded by its content hash. Requires `JUMPYBRAIN_API_KEY`. |

Deprecated forms:

| Deprecated command | Use instead |
| --- | --- |
| `jumpybrain note ...` | `jumpybrain remember ...` |
| `jumpybrain run memory:note ...` | `jumpybrain run memory:remember ...` |

## Failure output and JSON errors

A failing command exits 1. Plain output prints the explanation to stderr and nothing to stdout.

With `--json`, a memory command (`status`, `index`, `tree`/`overview`, `search`, `recall`, `show`, `expand`, `update`, `delete`, `remember`, `wrapup`, `process`), a `run memory:*` recipe, a `board` or a `drawings` command that was parsed successfully prints exactly one object to stdout instead and nothing to stderr:

```json
{ "error": { "code": "rate_limited", "message": "…", "status": 429, "retryAfterSeconds": 60 } }
```

- `code`: a short machine-readable code such as `rate_limited`, `execution_overloaded`, `service_unavailable`, `invalid_api_key`, `precondition_failed`, `missing_id` or `read_only_commands` ([read-only command mode](#read-only-command-mode)); `command_failed` when a local failure has no specific code.
- `message`: the same human explanation plain mode prints, including access-key and stale-hash recovery steps.
- `status`: present for remote HTTP failures (and the client's own 499 cancellation / 504 deadline).
- `retryAfterSeconds`: present only when the response carried a valid `Retry-After` of at most one day. It is guidance, not a guarantee.

Argument/token errors detected before parsing completes (for example `--json=yes` or an unknown flag) stay plain stderr. Other commands keep their documented output; `feedback --json` keeps its `{accepted:false,id,error}` result. `--compact`/`expand` without `--json` print failures as plain stderr with empty stdout, so stdout only ever holds a valid packet; add `--json` to receive the error object instead. Successful output is unchanged in every mode.

Admission refusals use fixed messages: no proxy page, server path, credential or remote message text is shown. `rate_limited` (HTTP 429) is a request-rate refusal by the deployment or its proxy, whose limits jumpyBrain does not know. `execution_overloaded` is the brain's search/index capacity, not a quota. `service_unavailable` is a 503 without a jumpyBrain code. The CLI makes **one attempt per command and never retries automatically**, for reads or writes. A refusal from an intermediary does not prove a write was not applied: check with `show`/`recall` before repeating it. See [proxy rate limits](vps-deploy.md#request-rate-limits-belong-to-your-proxy).

## Retrieval execution limits

Local search/recall (including compact) defaults to a 60-second whole-operation deadline, local index to 600 seconds. Override using `JUMPYBRAIN_SEARCH_TIMEOUT_MS` / `JUMPYBRAIN_INDEX_TIMEOUT_MS` (positive integer milliseconds). `serve` uses the same server-owned environment controls; remote requests cannot set backend deadlines. Remote transport defaults to 70-second reads / 610-second indexing. Local index/search/compact SIGINT/SIGTERM cancels queued/active owned work before exiting. Depth still describes evidence shape, not effort. Overload/deadline errors are actionable failures, never “no memories”; see [all bounds and platform limits](technical.md#bounded-retrieval-execution).

## Processing and maintenance

| Command | Human explanation |
| --- | --- |
| `jumpybrain process --root <memory-root> --mode lint --preview [--topic "..."] [--since <date\|Nd\|Nw>] [--limit <n>] [--json]` | Observe findings, scope, omissions and the proposed report action without writes or backend startup. |
| `jumpybrain process --root <memory-root> --mode lint [--topic "..."] [--since <date\|Nd\|Nw>] [--limit <n>] --apply [--json]` | Write a unique support report of deterministic checks and evidence-bearing answer candidates, never question resolutions. |
| `jumpybrain process --root <memory-root> --mode synthesize --topic "..." [--since <date\|Nd\|Nw>] [--limit <n>] [--if-match <contentHash>] --apply [--json]` | Create or safely refresh an owned extractive source map under `pages/`; no model or reviewed semantic synthesis. |
| `jumpybrain process --root <memory-root> --mode ensure-ids --apply` | Stamp missing `mem_<uuid>` document IDs onto older canonical Markdown files so they can be edited safely by ID. |

`process` is local/server-side only. It is not exposed through the remote client CLI in remote V1. Except explicit lint `--preview`, all modes require `--apply`, `--apply true`, or `--apply=true`; omitted/false apply refuses to run, rather than previewing. Malformed values and repeated `--apply` flags (including mixed spellings) fail.

Lint preview returns `applied:false`, `files:[]`, no `runId`, and the same structured `issues`/`scope` as apply. No reports, IDs, indexes, counters or source changes; no backend is started. Plain output includes issue rationale/evidence; JSON retains existing result fields. `--preview` is a strict valueless Boolean, incompatible with any `--apply` spelling or non-lint mode. Observation scans the full canonical corpus for comparisons and is not a concurrent snapshot; findings never authorize canonical changes. No hosted preview or processing trigger is added.

Lint apply preserves each run under `.jumpybrain/reports/`. JSON includes `runId`, `issueCount` (zero when clean), structured `issues` with code/severity/evidence/rationale, and `scope`: total, eligible, inspected, candidate-document counts and invocation bounds. Topic/since/limit bound inspection, not the full-corpus comparisons or candidate search. Defaults are 100 inspected documents for lint and 8 sources for synthesis. `--since` uses metadata recency (`updated_at`, then `created_at`, then `date`), not inferred event dates. Provenance checks recognize canonical Markdown/reference/wiki links and ID targets regardless of source-section heading; valid links do not establish claim support. Answer candidates carry bounded passages and rationale; returning no candidate means abstention, not proof that a question is unanswered.

Synthesis cites topical source excerpts and original lines, excluding pages and boolean `dream: true` outputs as primary evidence. It refuses human/dream/user-reviewed or different-topic collisions. Updates require a process-owned page with matching topic, `type: page`, and a valid unique ID; existing metadata and creation time are retained. `--if-match` optionally checks the destination hash from `show`; even without it the operation snapshots and rechecks the destination. Unchanged excerpts and cited metadata return `applied: false`, `modifiedCount: 0`, and no files, preserving bytes/timestamps. No topical passage means no page write. Unsafe destinations are rejected; [canonical write safeguards](memory-format.md#document-edit-contract) are not locks against arbitrary external editors. Index separately after canonical changes.

## Dreaming / consolidation workflow

`dream` is a stateless, read-only request for bounded evidence, not an AI call, stored queue, or completion transaction. Use the optional [how-to-dream skill](../skills/how-to-dream/SKILL.md) for the review loop.

```bash
jumpybrain dream --root <memory-root> --from t-0d --days 3 --out packet.json
jumpybrain dream --root <memory-root> --from t-1d --days 3 --json
jumpybrain dream --root <memory-root> --from 2022-05-01 --days 3 --json
jumpybrain dream --target-url <url> --from t-0d --days 3 --json
```

| Flag | Meaning |
| --- | --- |
| `--from t-Nd\|YYYY-MM-DD` | Newest included UTC date; default `t-0d` (today). |
| `--days <n>` | Positive bounded number of inclusive calendar dates; default 3. `t-1d --days 3` means T-1, T-2, T-3. |
| `--date-basis evidence\|modified` | Default `evidence`: valid frontmatter `date`, dated journal filename, valid `created_at`/`createdAt`, then mtime. `modified` selects filesystem modification dates instead. |
| `--offset <n>` | Nonnegative request-local continuation offset; default 0. |
| `--max-files <n>` | Bound included files. |
| `--bytes-per-file <n>` | Bound each returned body. |
| `--max-total-bytes <n>` | Bound total returned body bytes. |
| `--out <path>` / `--json` | Write a JSON packet to a client-side file / print JSON. Keep private packets out of version control. |

Relative dates resolve once per request in UTC. Packet `window` contains `from` (oldest), `to` (newest), `timezone: "UTC"`, and `dateBasis`; CLI `--from` is the newest anchor, not packet `window.from`. For `nextOffset`, repeat the same bounds with `--offset` and use `window.to` as an absolute anchor. Concurrent edits may shift offsets: this is not a snapshot or exact coverage claim.

Inspect warnings, `diagnostics`, missing IDs/path provenance, truncation, and overflow. Each file's `dateConfidence` is `declared` (frontmatter date), `filename` (recognized journal date), `fallback` (creation/mtime), or `modified`; these describe provenance, not verified event dates. Returned-file diagnostics take priority; root-wide date issues are summarized by counts, including outside-window counts. The serialized warning array is capped at 16 KiB/100 entries, each string at 1 KiB, with omitted/truncated counts—not a total packet-size or scan-cost cap. See the [packet contract](shared-memory-protocol.md#get-memoriesalldreamwindow).

Inspect import bursts explicitly: page the evidence window with `nextOffset`, or choose `--date-basis modified --from <modification-UTC-day> --days 1`. Preserved mtimes may differ from import/creation dates. Do not infer event dates from ambiguous filenames or migration `updated_at`. Empty/narrowed windows and final offsets do not prove corpus coverage; historical windows cannot find every later edit. Dream-marked pages are excluded as primary sources; recall/search/show finds related pages outside the window. No source IDs or support state are written, and repeated calls may return the same evidence.

Confirm the target, allowed page writes/indexing, and budget; inspect relevant existing pages before choosing an update, new page, or useful no-op. After authorized review, create a page from **body only**, or show then update an existing dream page with **full Markdown**:

```bash
jumpybrain remember --root <memory-root> --type page --dream --title "Topic map" < body.md
jumpybrain show --root <memory-root> --id <mem_id> --json
jumpybrain update --root <memory-root> --id <mem_id> --if-match <contentHash> < revised.md
jumpybrain index --root <memory-root>
```

Updates preserve an omitted dream marker; explicit boolean `dream: false` removes it. Keep source/human-authored pages intact in ordinary dreaming (workflow guidance, not an ACL). Use the same `--target-url` for remote reads/writes/indexing and require explicit remote-write authorization.

**Legacy compatibility:** CLI `--status`, `--complete`, `--abandon`, `--force`, and `--apply-manifest` fail with deprecation guidance. There is no completion step. Legacy runtime/HTTP batch APIs remain for compatibility and old state is untouched, but default CLI dreaming ignores it. Servers lacking the window endpoint fail clearly; the client never falls back to batch creation.

## `run memory:*` recipe commands

These commands route to the same memory handlers as the top-level commands. They are convenient for installed agent skills/extensions because they can discover a local memory root from the current workspace.

| Command | Human explanation |
| --- | --- |
| `jumpybrain run memory:status [--root <memory-root>] [--json]` | Check memory root status. |
| `jumpybrain run memory:index [--root <memory-root>] [--rebuild]` | Update the derived index; same policy/rebuild options as top-level `index`. |
| `jumpybrain run memory:tree [--root <memory-root>] [--connections] [--show-files] [--limit <n>] [--json]` | Show a memory overview tree. |
| `jumpybrain run memory:overview ...` | Alias for `jumpybrain run memory:tree ...`. |
| `jumpybrain run memory:search --query "..." [--root <memory-root>] [--limit <n>] [--depth shallow\|normal\|deep] [--json]` | Search memories for a given query. |
| `jumpybrain run memory:recall --topic "..." [--root <memory-root>] [--limit <n>] [--depth shallow\|normal\|deep] [--json]` | Retrieve memories relevant to a current topic. |
| `jumpybrain run memory:recall --query "..." [--root <memory-root>] [--limit <n>] [--depth shallow\|normal\|deep] [--json]` | Retrieve memories for a specific question. |
| `jumpybrain run memory:expand --id <mem_id> --if-match sha256:<hash> [--root <memory-root>] [--target-url <url>] [--start-line <n> --end-line <n> \| --section-line <n>] [--max-bytes <n>] [--json]` | Read bounded source evidence; same contract as `expand`. |
| `jumpybrain run memory:show --id <mem_id> [--root <memory-root>] [--target-url <url>] [--json]` | Show a full memory document by ID. |
| `cat revised.md \| jumpybrain run memory:update --id <mem_id> --if-match <contentHash> [--root <memory-root>] [--target-url <url>] [--json]` | Safely replace a whole memory document by ID. |
| `jumpybrain run memory:process --mode lint\|synthesize\|ensure-ids [--topic "..."] [--root <memory-root>] [--since <date\|Nd\|Nw>] [--limit <n>] [--if-match <contentHash>] [--preview \| --apply] [--json]` | Run local memory processing with the same mode-specific bounds and safeguards as `process`. |
| `cat memory.md \| jumpybrain run memory:remember --type <type> --title "..." [--root <memory-root>] [--tag <tag>] [--date <ISO-date>] [--json]` | Store a new durable memory from stdin. |
| `cat wrapup.md \| jumpybrain run memory:wrapup --title "..." [--topic "..."] [--root <memory-root>] [--limit <n>] [--tag <tag>] [--json]` | Write an end-of-session wrapup from stdin. |

`memory:recall` and `memory:search` also accept `--compact [--max-bytes <n>] [--diagnostics]`.

Remote recipe commands also accept `--target-url <url>` where the underlying top-level command supports remote targets, and require `JUMPYBRAIN_API_KEY`.

## Delete one memory

`jumpybrain delete --root <root>|--target-url <origin> --id <mem_uuid> [--json]` previews permanent removal without writing. `jumpybrain run memory:delete` is the equivalent recipe. Read the title, relative file, advisory references and Content-Hash first. Apply with `--apply --if-match sha256:<hash>` to remove exactly that current document. Flags are strict; no path/glob/force/cascade or automatic retries. The device read-only policy blocks deletion invocations before credentials.

Deletion is permanent: there is no Trash/Undo; recovery needs your own backup/Git. Missing/stale/duplicate IDs or unsafe file identity fail closed. Successful removal leaves surviving notes/links unchanged and reports pending/failed derived indexing separately. Run `jumpybrain index` on the same authorized root/target to reconcile retrieval; never repeat deletion to repair indexing.

## Living topic pages and source checks

`dream --check-sources --id <dream-page-id> [--json]` checks a saved Dream page. `dream --check-sources --draft --page-file pages/topic.md [--json]` reads a draft from stdin for a pre-publication check. Both use the normal explicit `--root` or `--target-url`. This read-only operation returns transient source-version outcomes and honest partial coverage; it does not publish, index, verify truth, retain old bytes or close the race before saving. See [schema, examples and budgets](living-topic-pages.md). Exact unchanged-content update submissions return `unchanged:true` without changing bytes/edit time; stale destination hashes still fail.

## Recognizing notes in search

Rich search/recall can show and narrow by declared edit context:

```bash
jumpybrain search --root ./memory --query mistral --recognition --json
jumpybrain search --root ./memory --query mistral --last-editor human --edited-from 2026-10-23 --edited-to 2026-10-23 --time-zone Europe/Berlin --sort edited --limit 24 --json
jumpybrain search --target-url https://brain.example --query mistral --last-editor agent --sort edited --offset 24 --json
```

Options: `--recognition`, `--last-editor human|agent|unknown|you`, `--editor-id <id>` (required for you), `--edited-from/--edited-to YYYY-MM-DD`, `--date-field edited|created`, `--time-zone <IANA-zone>` (UTC by default), `--sort relevance|edited`, and `--offset <n>`. Date bounds are inclusive in the chosen timezone; with `--date-field created` they filter creation, despite the date flag names. These options compose with `--read-only` or `--no-refresh`, but require rich results; omit `--compact`. Existing `--from/--to` still mean **evidence dates**.

Recognition always declares partial coverage over up to 120 ranked candidates, filters before the page cap, and returns optional `recognition.nextOffset`. A filtered empty result does not mean no matching note exists anywhere. Unknown dates sort last; missing/invalid dates fail a date filter. There is no retained edit history.

Set your optional display name once on each machine. Mac onboarding and Settings → Your name use the same local preference:

```bash
jumpybrain identity --name 'Alex'
jumpybrain identity --json                 # inspect; no memory write
jumpybrain identity --name ''              # clear
```

The preference lives in `~/.jumpybrain/identity.json`; `JUMPYBRAIN_IDENTITY_FILE` explicitly selects a different preference file. Renaming affects future declarations, never existing notes, credentials or brain selection. A name is declared provenance, not an account.

Declare the writer on supported creation/update flows:

```bash
cat body.md | jumpybrain remember --root ./memory --type finding --title 'Mistral research' --actor agent --actor-name Codex
# Agent hosts may instead set JUMPYBRAIN_CLIENT_NAME=Codex for their CLI process.
cat revised.md | jumpybrain update --root ./memory --id mem_... --if-match sha256:... --actor human --actor-id personal-editor
```

With owner `Alex`, `--actor agent --actor-name Codex` records `Alex · Codex`. `JUMPYBRAIN_CLIENT_NAME` supplies the client label when `--actor-name` is omitted; with an owner but no client name the label is `Alex · Agent`. Configure that environment variable per agent host rather than sharing one default client across all agents. `--actor human` uses the configured name unless an explicit name is supplied. `collaborate` commands declare agent names from the same owner preference and `JUMPYBRAIN_CLIENT_NAME`; their authenticated principal still owns access, undo and drafts. Final names must fit the existing 120-character actor limit.

`--actor human|agent|unknown` plus optional `--actor-id/--actor-name` supplies declared provenance, not verified identity. Omission/unknown on an edit clears last-editor attribution; it never inherits a previous human editor. Human callers can choose an ID and query it with `--last-editor you --editor-id personal-editor`. The app's You label uses its own browser-local ID and is not a shared account identity. For agent-created Dream pages, pass `--actor agent` explicitly. Imported/legacy authorship stays unknown.

## Shared backends and collaborative agents

See [collaboration](collaboration.md) for `backend start|status|stop`, `access
issue|list|revoke` (on the server with `--root`, or remotely with an admin key
and `--target-url`; `access whoami` is the [read-only check](#checking-access-access-whoami)), and `collaborate open|watch|edit|stream|undo|resync`. These share
one root owner with the app and foreground server. Streaming stdin publishes
bounded UTF-8 chunks before EOF; a stable `--client-id` or JUMPYBRAIN_CLIENT_ID
keeps agent undo scoped across invocations. Existing one-shot commands retain
their data/use-case behavior and guarded whole-document hashes.

For positioned writes, use the body and epoch/revision from `collaborate open
--json` together: `edit --start N --delete N --epoch READ_EPOCH --base-revision
READ_REVISION`, or `stream --start N` with the same read flags. The backend
rebases against that read or rejects it; reopening cannot make stale offsets
current. A stream without `--start` appends to the latest saved body.

`jumpybrain backend list --root <brain> [--root <another>] [--json]` provides a
bounded inventory of at most 32 explicitly named roots through their private
owned descriptors. It reports status, `pidAlive` and available redacted runtime
identity (including stopped historical descriptors). It never scans processes or
unrelated folders, starts services, or changes CLI/app brain selection.

## Drawings

Excalidraw sketches live as `drawings/<Name>.excalidraw` beside canonical Markdown. They are workspace files, not memory: `search`, `recall` and `show --id` never return them. `tree` lists them (newest first, up to `--limit`) with a count; JSON adds `drawings: {count, skipped, names}`.

```sh
jumpybrain drawings list [--json]
jumpybrain drawings show --drawing "Auth flow" [--json]
jumpybrain drawings update --drawing "Auth flow" --if-match <contentHash> --file scene.excalidraw [--json]
```

All three use the usual target selection, or one explicit `--root`/`--target-url`; remote keys resolve as for other commands and the CLI sends them as a bearer key, so agents never need the HTTP routes. A name is the file name without `.excalidraw` (the suffix is accepted). `show` prints element counts, text labels and the content hash; `show --json` returns `{brain, name, scene, contentHash, updatedAt}`. `update` replaces the whole scene with a standard Excalidraw file or a saved `show --json` packet, only if `--if-match` still equals the current hash; a changed drawing fails with `drawing_conflict` and is never merged or retried. A device read-only origin allows `list` and `show` only. Writes do not index. Creating, renaming and deleting drawings stays in the app/browser editor.

## Note attention

Use `jumpybrain attention list --root <brain> --json` to inspect resurfacing and settled notes, totals, omissions and declared creators. Missing declarations remain unknown. Lists cap each group at 100; this is attention, not read/approval status.

Read the current hash with `show --id <mem_id>`, then use `attention settle --id <mem_id> --if-match <hash>`, `attention snooze --id <mem_id> --if-match <hash> --until <future-ISO-timestamp>`, or `attention bring-back --id <mem_id> --if-match <hash>`, with the same `--root` or `--target-url`. Mutations require write access, preserve note content/edit dates, and never retry automatically. Device-local pins are independent.

For consistent named-agent declarations across remember, update and live streams, set `JUMPYBRAIN_CLIENT_NAME`; use `--actor agent` for remember/update. Optional device owner names prefix all three paths. A live `--client-id` identifies the collaboration client, not declared authorship; unknown actor IDs stay unknown.

`index --setup-semantic` plans optional verified model setup; explicitly add `--download-model` or `--model-file /absolute/model.gguf` to provision/select and index. The preset identity is portable; model files stay device-local. All setup flags are local to the brain owner; remote clients cannot send model paths. `smart-search on` is the discoverable name for the same flow. See [installation](install.md#smart-search-optional) for costs, state/recovery and platform limits.
