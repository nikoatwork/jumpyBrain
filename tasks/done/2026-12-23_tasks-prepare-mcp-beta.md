# December 23 beta preparation

Prepared locally through the patch dry run. The latest published beta is [v0.3.37](https://github.com/nikoatwork/jumpyBrain/releases/tag/v0.3.37), released December 18. No version bump, installation, push, deployment or publication was requested in this preparation.

- [x] Reviewed [feedback](../feedback.md) at 2026-12-23T08:31:07.210Z, all received non-spam messages with no date bounds. Two pages complete, 92 scanned, two synthetic tests excluded. Both new reports among 90 genuine messages are addressed. No new deferrals. The earlier team MCP request is included.
- [x] Fetched origin/master and tags, checked GitHub releases and reviewed v0.3.37 through `3d784cff5caf5b94ab92da0cf4df94b4ce9740ea`. This includes the [MCP implementation](2026-12-21_tasks-org-mcp-access.md) and [Mac and web integration](2026-12-23_tasks-mcp-settings-mac-feedback.md). The [pending notes](../todo/release-next.md) cover hosted MCP, shared setup, checkbox position and Mac spellcheck.
- [x] Verified on macOS 15.7.7 arm64, Node 26.7.0, QMD 2.8.3. Production audit found zero vulnerabilities. The build, desktop package, 114 focused tests, Electron, desktop and web checks passed. The core lifecycle smoke covered real capture, search, graph navigation, concurrent edits, narrow views, deletion, retained backlinks and index refresh. See the integration record for commands and the pre-existing restart proof timeout. No new fixture daemons remained.
- [x] `npm run release -- --dry-run` passed in a clean local clone of master at `3d784cff` with unrelated untracked work excluded. Both manifests and both lockfiles agree at 0.3.37. The patch preview selected 0.3.38 beta. The dry run left the clone clean.

## Before publication

`npm run dogfood:status` showed a superseded candidate. No normal-use window on this build or live Claude cloud account test is claimed. The release workflow still owns versioning, the full versioned test suite, distribution, publication and asset verification. Recheck feedback and release timing when shipping. Keep the pending notes until verified publication.
