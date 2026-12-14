# Code reduction: same functionality, less code

Status: done (2026-12-12). Time-boxed to two hours; stop condition was −50% code lines or the time box.

## Goal

Keep the CLI, Mac app, hosted API-key server, and local/hosted memory working as they are, while removing as much code and test bulk as possible and lowering complexity. Do not remove user-facing features without an owner decision.

## Outcome

- Code lines (tracked `.ts/.js/.mjs/.cjs/.swift/.css/.html/.sh/.py`, lockfiles excluded): **145,874 → 93,838 (−35.7%)**.
- Node tests: 2,260 → ~1,340. Each remaining test covers a distinct contract; removed tests covered unlikely races, symlink/hardlink/permission edge cases, markup/CSS echoes, wording, I/O counts and duplicates.
- Work ran as module-scoped agents in separate worktrees, merged locally into `master`:
  - **Tooling:** deleted `prototypes/`, `evals/`, the desktop RAM and graph benchmarks, multiplayer proof/evidence generators, ~95 feature smokes outside release gates and the `docs/testing.md` live-editing table, and their package scripts. Release, pack, install, hooks, feedback inbox and routine live-editing smokes stay.
  - **Browser UI:** removed the unreachable HTTP-only note editor (the app always uses the live editor), old-server fallbacks (boards unsupported state, backlink re-check, drawing rename without `mentions`, per-row sidebar preview reads) and the CSS drift ratchet in `design-tokens.test.js` (palette role parity remains; drift rules are review conventions now).
  - **Server/transport:** shared helpers in the collaboration hub and live gateway; removed the legacy dream batch API (HTTP routes, backend protocol/RPC, server memory, client, local app functions and runtime exports), the unused overview alias route, the expired v2 key-cookie sign-in path, and over-strict reply schema checks in `bounded-response.ts`. Read-only searches no longer send a separate status probe.
  - **Core/CLI:** consolidated property/argument tests, removed eval-prototype and duplicate CLI tests, dead types, a duplicate fsync helper and unused local-transport dream methods; `diff`/`migrate remote` use the shared strict flag parser with identical messages.
  - **Mac app:** removed the old standalone-menu smokes, never-run Python tests and unused gateway options/exports; trimmed installer/updater/gateway tests. The coordinator restored the gateway fail-closed role, invalid-TLS, redirect-rejection, writer-role and role-table tests because API-key security is core scope.
  - **Orphans:** unused re-export shims, fixtures and helpers left by the above.
- Rejected during review: commits whose savings came from packing statements onto long lines (up to 3,452 characters) or collapsing import lists. Those were redone or left out.

## Verification (merged `master`)

- `npm test` (final, at the orphan-cleanup merge): 1,338 tests, 1,337 pass, 0 fail, 1 skipped. Baseline on `bed129d3` was 2,260 tests with 1 failure (package runtime budget), which now passes.
- Chromium smokes: `note-lifecycle`, `collaboration-overlap`, `multi-brain-companion`, `ux-uncertain-save --kind accepted-body --width 1280`, `ux-editor-availability`, `ux-credential-draft`, `collaboration-retained-versions` passed on the pre-orphan merge; `note-lifecycle`, `collaboration-overlap`, `multi-brain-companion` and `ux-uncertain-save` passed again on the final merge.
- Desktop: `scripts/electron-smoke.mjs` and `scripts/unified-desktop-smoke.mjs` passed on both merges.
- `scripts/companion-gateway-smoke.mjs` fails one check ("real overlapping live edit blocks UI and native switches without overwrite", 12 s timeout) identically on the pre-work commit `bed129d3`, so it is pre-existing. `collaboration-editor-smoke` also times out at `runRestartIntentProof` on `bed129d3`.

## Limits and follow-ups

- −50% was not reached by trimming alone. The rest sits in user-facing features; an inventory with line counts (extensions ~3.7k, dream ~3.1k, graph ~3.1k, multi-brain switching ~2.7k, Obsidian/Logseq import ~2.6k, feedback/diagnostics ~2.1k, boards ~1.2k, legacy standalone menu-bar mode ~1.5k, related pages ~1.1k, processing ~1k) needs an owner decision.
- Browser smoke coverage for graph, boards, drawings, sidebar, theme, imports and extensions UI was deleted; their deterministic tests remain. The drawing smokes can be recovered from `bed129d3` (the Excalidraw multiplayer list plans a new two-browser smoke).
- Hosted servers and clients must ship together: old-server fallbacks and the legacy dream batch API are gone.
- Public runtime API no longer exports the dream batch functions/types.
- The legacy standalone menu-bar mode, the Electron updater stack and installer safety checks were left unchanged (owner decision / risk).
- Ignored local leftovers of the deleted eval tree (`evals/**/node_modules`, `.runs`, `.env.local`) remain untracked on the owner's machine.

## Follow-up 2026-12-14: feature removals

The owner approved removing Dream and the standalone menu-bar mode. Both were removed and merged into master: 93,924 → 88,920 code lines, about −39% overall since the start. Full `npm test` passes (1,277 tests, 0 failures, 1 skipped). These pass: note-lifecycle and electron smokes, the gateway security tests, native Swift compile, the Electron install Python tests, and the unified-desktop smoke on the branch.
- **Standalone app users:** anyone still on the old standalone app is told by `jumpybrain update` to rerun the installer with `--with-app`, which migrates the old app.
- **Swift recompile:** the native artifact fingerprint changed, so the next desktop update recompiles Swift once.
