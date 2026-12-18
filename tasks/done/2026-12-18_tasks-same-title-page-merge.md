# Same-title page merge

Source: beta feedback 2026-12-18 08:32 UTC (app 0.3.35, Mac app, local brain): typing `[[entrepreneur]]` showed "Several pages share this title…" and then "Save failed or navigation is busy…". Owner: merge same-title pages, end to end.

## How duplicates arise today (findings)

- "Same title" everywhere = `normalizedDocumentTitle`: NFKC, trim, lowercase, NFC over frontmatter `title`, across all canonical buckets (`notes`, `findings`, `decisions`, `preferences`, `sessions`, `pages`). Filenames never matter, so `pages/entrepreneur.md` and `notes/x/entrepreneur.md` (or `Entrepreneur` vs `entrepreneur `) collide.
- Renames already refuse `duplicate_title` (core replace), but creation does not check: CLI/agent `remember --type page --title X`, hosted notes POST with an explicit title, Obsidian/Logseq imports, `copy-in` migration and external writers all publish a second file with the same title. Legacy duplicates stay body-editable.
- Typing `[[X]]` in the Mac app runs `ensure-title`; an `ambiguous` answer became a reference-creation error that blocks leaving the note, so navigation then failed with "Save failed or navigation is busy".
- No Trash/Undo exists (core deletion is permanent). Hidden `.trash/` is already skipped by canonical scanners (Obsidian convention).

## Decisions

- Merge lives in core/app: pure planner `core/writing/page-merge.ts` (survivor, body/frontmatter combination, link redirection), use case `app/page-merge` (scan, hash-guarded writes, retirement). Hosts only add live-session hooks, queueing and index bookkeeping.
- Survivor = oldest declared `created_at`/`createdAt`; undated last; ties by path. Stable (a newer duplicate never displaces it) and most likely the page existing path links name.
- Content: survivor body, then each other non-empty body not already contained, after `---`; a repeated `# Title` H1 is dropped; relative Markdown links/images in moved bodies are rebased. Frontmatter: survivor's values win, list values are unioned, keys only another page has are copied; identity/attribution/timestamp keys are never copied. Title: the oldest page already holding the title keeps its spelling.
- Links: title links need no change (the title becomes unique). Path/basename/ID wiki links, Markdown links/definitions and relationship frontmatter (`supersedes`, `related`, …) that resolve to a removed file are pointed at the survivor (wiki → merged title when safe). Fenced code is left alone. Boards that reference a removed page's ID are pointed at the survivor.
- Removed files are retired, not deleted: exact bytes are hard-linked into `.trash/merged-pages/<UTC time>/<original path>` and unlinked from canonical memory. Recovery = move the file back. No in-app restore.
- Apply order: survivor write → link redirects → board updates → retirements, each `ifMatch`-guarded; a concurrent change fails that step without losing content and a rerun completes (bodies already contained are not repeated).
- Live editing: every page that is rewritten or retired goes through the host's `beforeLegacyWrite` first and `notifyCanonicalWrite` after, the same path HTTP PUT/DELETE and CLI backend calls use. The private backend protocol gained `documentHooksAt` so the host injects that hook; a JSON-supplied hook is discarded.
- Existing duplicates: merged on demand (opening an ambiguous `[[reference]]`, renaming onto a title) after a confirmation, or explicitly with `jumpybrain merge-pages` (list / preview / `--apply`, `--all`). Never at startup.
- Typing `[[X]]` when several pages share X is not an error: nothing needs creating, so saving and navigation continue. Opening it asks to merge. The `[[` picker no longer refuses visible duplicate titles.
- Rename onto an existing title: the live title edit fails `duplicate_title` without a save conflict; the typed title stays; on leaving the title field the app asks once "A page named “X” already exists" (Merge / Cancel); the status button offers Merge pages to ask again.
- CLI and agent writes: `remember --type page --title X` (local, and hosted notes POST) adds the body to the existing page titled X, merging existing duplicates of X first, and reports `addedToExisting: true` (human output: "Added to existing page with this title: <file>"). Text already on the page is not repeated; tags are unioned. Other types, daily capture, reference pages and drafts whose duplicates cannot be merged (no unique ID) still create, so writes never fail because of this.

## Progress

- [x] Core planner + link rewriter + retire-to-trash + survivor title exception
- [x] App use case with preview/apply, list groups
- [x] Server-memory facade, HTTP route, gateway allowlist
- [x] Backend protocol op + host live hooks
- [x] CLI `merge-pages`; `remember --type page` existing-title behavior
- [x] Browser: ambiguous reference creation not an error; open ambiguous reference → Merge dialog; rename onto existing title → Merge dialog; picker allows duplicate titles
- [x] Docs (module docs, user docs), release note, changelog, footprint budgets
- [x] Tests + Chromium run

## Outcome

Pages that share a title can be merged into one, with nothing lost: in the app (when opening such a reference or renaming onto a taken title, after Merge/Cancel) and with `jumpybrain merge-pages`. Typing `[[X]]` for a shared title no longer blocks saving or leaving the note. Agents writing a page with an existing title add to it instead of creating another.

Tested snapshot: branch `t3/merge-same-title-pages` on `e162452f`, the commit that archives this file (working tree identical to it at test time).

## Verification

- `npm test` (build + full `node --test`): 1334 tests, 1330 pass, 1 skipped, 3 failed before fixes. `test/daily-notes-browser.test.js` asserted the old "share this title" picker block; updated, and that file now passes. Two failures are not from this change: `test/browser-app-urls.test.js` "hosted shell carries its base path once" fails on `href="/admin"` from `access-keys-view.ts` (commit `93228d86`, already in the base); `integrations/electron/test_desktop_install.py` refuses the worktree's symlinked `node_modules` (environment only).
- `node --test test/page-merge.test.js`: 11/11 pass. Covers the planner, link rewriter, full merge (trash paths, redirects with fenced code untouched, frontmatter union incl. `supersedes`, settle hooks), rename `include`, ID-less refusal, a concurrent edit → `precondition_failed` then a completing rerun, `remember` into an existing page locally and hosted (with a prior merge), board repointing, the HTTP route (list/preview/apply/400/409 `live_edits_pending`), backend hook injection, CLI list/preview/read-only mode/flag errors/help.
- Focused suites after the final build: page-merge + reference-creation + architecture-boundaries (35 pass); collaboration-editor, macos-companion-gateway, backend-operation-agreement, backend-rpc-contracts, cli-help-validation, read-only-command-mode, remote-access-policy, package-entrypoints, source-graph-contracts, reference-policy, missing-reference-pages, title-heading, canonical-title-resolution, server-title-resolution (98 pass); creation-outcomes, http-client, server-http, collaboration-hub (53 pass); cli-parsing, memory-cli, cli-error-contracts, agent-attribution-cli (23 pass); lexical-bundle + package-footprint (6 pass, after the measured budget raise in `docs/build-footprint.md`).
- Real Chromium against a local server with a disposable brain, `npx --package=playwright node scripts/page-merge-smoke.mjs`, passed twice: shared-title reference → dialog → Cancel (files untouched, "Pages were not merged…", no "Save failed or navigation is busy"); typing `[[Entrepreneur]]` saves and the note can be left; reference → Merge (survivor opens, both texts and tags kept, other file in `.trash/merged-pages/…`); rename to an existing title → dialog on blur → Cancel (typed title kept, Merge pages button) → Merge (both texts on the oldest page, page moved to `.trash`, editor on the survivor). No page errors.
- CLI by hand in a scratch brain: remember, remember again with the same title (appended), `merge-pages` list, preview, `--all --apply` (file retired into `.trash`, index pending).

## Limits

- No in-app restore: recover a merged-away page by moving it back from `.trash/merged-pages/`. Nothing expires `.trash` automatically.
- Pages without a unique `id` are never merged (the dialog and CLI say so); opening the page once in the app gives it an ID.
- A merge is ordered and hash-guarded but not atomic across files; an interruption leaves a state a rerun completes. Coordination is per host queue, not across server processes or external writers that ignore locks.
- Links outside the canonical buckets (other folders, external tools) are not rewritten; title references keep working because the title stays.
- The Mac app (companion gateway) path was not run in a real Mac window: the gateway allowlist and the `ensure-title` ambiguous case are covered by unit tests; the browser flow is the same bundle verified in Chromium against a hosted-style server.
- Hosted notes POST maps a failing live-editor settle while adding to an existing page to the route's existing 422 error path.
- Not seen during these runs: the separate false "unsaved changes" after a title edit (handled by another branch). `collaboration-editor.ts` gains a small `duplicate_title` path here; expect a nearby merge with `t3/fix-local-title-save-conflict`.
