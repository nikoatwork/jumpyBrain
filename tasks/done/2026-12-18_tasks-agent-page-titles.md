# Agent pages lose or lack titles

Owner report 2026-12-18: pages written by Codex through `jumpybrain` show without a name in the Mac app; title-based features (`[[Title]]`, title search, same-title merge) cannot reach them. One older note lost its title after an agent edit.

## Evidence (owner brain, read-only)

- Exactly three canonical files in the brain lack `title`: `pages/2026-12-18-habit-log.md`, `pages/2026-12-18-focus-and-calm.md`, `notes/2026-09-30-open-tasks-2026-09-30.md`. All three carry `last_editor_*` from Codex and a frontmatter order of `creator_*, id, type, created_at, source, confidence, updated_at, last_editor_*`, which is exactly what `mergeMemoryDocumentUpdate` renders when the submission has no frontmatter.
- Codex session log (`~/.codex/sessions/2026/12/18/…47571fdbee58.jsonl`): both pages were created with `remember --type page --title "…"` (filenames are title slugs). Each of the three files was then edited with `jumpybrain show --id … --json | jq .body | <edit> | jumpybrain update --id … --if-match <hash>` (10:07:36, 10:16:55, 10:33:15 UTC). The page that was never updated (`…focus-and-calm-through-new-year-s-eve.md`) kept its title.
- Codex ran the Mac app's bundled CLI (`~/Applications/jumpyBrain.app/…/runtime/dist/cli.js`), which delegates writes to the root backend.

## Tasks

- [x] Reproduce title loss with failing tests: core merge, CLI end to end through the root backend, and a raw body-only RPC (old client against new daemon).
- [x] Fix `mergeMemoryDocumentUpdate`: a submission without frontmatter replaces only the body; a submission whose frontmatter lacks a usable title keeps the existing title.
- [x] CLI `update`: prefix the current frontmatter to body-only stdin (hash-checked), so a new client is safe against an older daemon or server.
- [x] Core title derivation: opening heading, else first words of the opening text, else a dated fallback; safe characters, bounded length, no trailing punctuation.
- [x] Writers derive a title when none is given (local + hosted), never same-title-merge on a derived title, and pick a distinct title on collision.
- [x] CLI `remember`: `--title` optional with a stderr warning naming the derived title; help and errors name `--title`.
- [x] Repair: `jumpybrain process --mode ensure-titles` preview by default, `--apply` to write.
- [x] Guidance: skills, `instructions --topic write`, CLI usage, docs (`memory-format.md`, `cli-commands.md`, module docs).
- [x] Verification: focused tests, CLI end to end with a root backend, old-client/new-daemon and new-client/old-daemon combinations.
- [x] Finalize: record, archive, release note, changelog, commit.

## Cause

- **Reproduced:** `jumpybrain update` with body-only stdin removes `title`, `tags` and every other editable frontmatter key. `mergeMemoryDocumentUpdate` (`src/core/document-update.ts`) rebuilt frontmatter from the submitted content plus a protected list (`id`, `type`, `created_at`, `source`, …); a submission without frontmatter therefore kept only those. `show --json` has offered `body` since 2026-11-19, and Codex used `show --json | jq .body | … | update`. A disposable-brain replay of that sequence through the root backend produced exactly the owner's frontmatter key order (`creator_kind creator_name id type created_at source confidence updated_at last_editor_*`), and the same loss through `serve` with the unchanged v0.3.36 build.
- **Not caused by v0.3.36.** The merge rule is unchanged since the initial snapshot (only a dream-marker tweak on 2026-12-14). The same-title merge work did not touch it.
- **"Pages created without a title" was not a creation bug.** All three files were created with `--title` (their filenames are the title slugs) and lost the title in a later update. Creation itself could only produce the shared generic title `Untitled memory` for a blank title (hosted API or `--title ""`); the CLI required `--title`.
- **Version skew was not a factor locally:** Codex ran the Mac app's bundled CLI, the same build as its root backend, and a local backend from a different build is refused (`backend_version_mismatch`). Skew matters for hosted servers; covered below.

## Fix

- Core update merge: a submission without a frontmatter block replaces only the body and keeps every metadata key; a submission with frontmatter whose `title` is missing, blank or not text keeps the existing title. The replace path also gives body-only text the file's exact frontmatter, so an unchanged body is an exact no-op. Applies to CLI, root backend, hosted HTTP and older clients (the merge runs where the write lands).
- CLI `update`: body-only stdin is sent with the current frontmatter after a hash check, so a new CLI is safe against older daemons and hosted servers.
- Default title (`deriveDocumentTitle`, `src/core/document-title.ts`): the opening heading, else the first words of the opening text (first sentence, at most eight words), else `Untitled <type> <YYYY-MM-DD>`; `[ ] | # \ /` and control characters removed, at most 60 characters at a word boundary, no trailing punctuation. Local and hosted writers use it when no title is given and make it distinct (`Name (2)`) from every canonical title; a derived title never same-title-merges. Rule documented in `docs/memory-format.md#titles`.
- CLI `remember`: `--title` is optional; without it the CLI warns (stderr, or `warning` in JSON) and the result has `title`/`titleDerived`. Help, `instructions --topic write`, the skill, the Pi tool description and CLI docs tell agents to always pass `--title` and that body-only updates keep metadata.
- Repair: `jumpybrain process --mode ensure-titles` previews (also with `--preview`), `--apply` writes through the hash-checked update as `jumpyBrain processing`. Title from the writer file-name slug (lossless when the body's own derived title has the same slug, dates kept), else the default rule; distinct titles; skips files without frontmatter, without a valid id or with multi-line YAML; bodies untouched; idempotent.
- Live editor: already refuses a blank title (`invalid_title`); no change. Same-title merge keeps the survivor's title; no change.

## Verification

Tested on the worktree build of `8a02e4b3` plus this change.

- Failing first: `node --test test/page-titles.test.js` failed 5 of 6 reproduction cases before the fix (core merge, blank title, hosted update route, CLI `show --json .body | update` through the root backend, raw body-only RPC as an older client sends it). After: 10/10 pass, including derivation (heading, words, fallback, length, characters, collision, file names), CLI remember without `--title` (warning, distinct, no merge; explicit title still merges), hosted creation without a title, and ensure-titles preview/apply/idempotency/skips.
- Affected suites: 34 files, 238 tests pass (`canonical-document-update`, `page-merge`, `memory-cli`, `server-daily-note` (expectation updated from `Untitled memory` to the dated default), `collaboration-*`, `processing-*`, `admission-errors`, `cli-help-validation`, `read-only-command-mode`, `architecture-boundaries`, `package-footprint`, `package-entrypoints`, and others).
- Version combinations over `serve` (`--target-url`), old = unchanged v0.3.36 build in the main checkout: old client + old server loses title and tags (bug reproduced); new client + old server, old client + new server, new client + new server keep `title: "Habit log"` and `tags: ["habits"]`.
- Manual replay of the Codex `jq` sequence on a disposable brain through the root backend keeps the title; remember without a title warns; ensure-titles preview then apply on a simulated titleless page.
- Repair preview on a throwaway copy of only the three affected owner files (deleted afterwards; the owner brain was not touched): `Focus and calm`, `Habit log`, `Open tasks 2026-09-30`, all from the file name.
- `git diff --check` clean. No browser-visible change, so no Chromium run.

## Limits

- The owner's three files still need `jumpybrain process --root ~/.jumpybrain/memory --mode ensure-titles` (preview) then `--apply`, with an app/CLI build that includes this change; the real run checks collisions against the whole brain and may add ` (2)`.
- A body whose text itself starts with a `---` line followed later by another `---` line is still read as frontmatter by every update path (pre-existing ambiguity).
- Title recovery from file names is lossy for punctuation and case beyond the first letter (for example `New Year’s Eve` → `new year s eve`).
- A hosted server older than this version still names a titleless `remember` `Untitled memory`.
- Device read-only command mode blocks every `process` invocation, including the ensure-titles preview (as for lint `--preview`).
