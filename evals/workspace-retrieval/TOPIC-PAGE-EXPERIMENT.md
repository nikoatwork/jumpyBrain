# Topic-page query and boost follow-up (2026-12-10)

Frozen before any run in this follow-up. Task list: `tasks/todo/tasks-retrieval-simplification-follow-ups.md` (archived to `tasks/done/` on completion). Earlier results: `tasks/done/2026-12-04_tasks-retrieval-simplification-tests.md`.

## Inputs

- `--suite topic-pages`: all 152 `boundary-confirmation` cases as seen controls, plus 12 fresh cases in `topic-pages/` (built by `build-topic-pages.py`, file identities in `topic-pages/AUTHOR-FREEZE.json`).
- The fresh corpus adds two fictional, raw-heavy projects (Quillmoor ledger scanning, Brackenfold seed library). Each has 60 dated session logs repeating the project vocabulary, one living topic page (`dream: true`), an original plan and dated events.
- Each fresh rubric row carries `route`:
  - `topic-page` (6 cases): the gold clause exists only on the topic page. Orientation and current-state questions at the default depth, plus one terse `--depth shallow` question per project.
  - `dated-evidence` (6 cases): historical and source questions whose gold is a dated session or the original plan, which the topic page summarizes or contradicts. One uses `--depth deep`.
- The author knew the mechanism under test (the topic-page-only query admits topic pages after the ordinary cutoff) and wrote the sessions to be raw-heavy on purpose. The author did not inspect retrieval outputs before this freeze. Once compared, the cases are seen controls.

## Part 1 arms (topic-page query and collection)

Lexical, one repeat, `--runtime-root` snapshots that differ only in the change under test:

| Arm | Runtime | Eval arm |
|---|---|---|
| control | current `master` build (dist + src copy) | `baseline` |
| candidate | the same tree without the topic-page-only query, its `dreamsOnly`/`dreamSupplement` plumbing and the separate `jumpybrain-dreams` collection; `dreamBoostFor` and `dreamRelevance` kept | `baseline` |
| cap | control runtime with the shallow source-focused topic-page cap removed | `no-dream-cap` |

The candidate indexes a real single-collection QMD store; it does not use the `no-dream` hook.

### Pass condition for removing the query and collection (candidate vs control)

1. Every fresh `topic-page` case keeps every unit it covers under control (final evidence), and if its topic page is in control's search top 10 it stays there.
2. Every `dated-evidence` case and every control case with journey `historical` keeps every unit it covers under control, and every required file in control's search top 10 stays in the top 10.
3. No case in the suite goes from all required spans covered to not covered.

All three must hold. Search MRR@10, tokens and timing are reported, not gated. Timing is observational: arms may overlap.

### Cap

The cap is kept unless removing it changes nothing: identical search top-10 file lists, recall file lists and unit coverage for every case. Any difference keeps it.

## Part 2 arms (boosts one at a time)

`--suite boundary-confirmation` (152 cases), lexical, one repeat, on the runtime that results from Part 1. Arms: `baseline`, `no-exact`, `no-metadata`, `no-temporal`, `no-strength` (type and frontmatter `confidence` terms of `memoryStrengthBoost`), `no-confidence` (`provenanceConfidenceBoost`).

A boost is a removal candidate only if turning it off:

1. moves no case from all required spans covered to not covered;
2. loses no covered unit in any case with journey `historical` or a protected case;
3. lowers search MRR@10 by no more than 0.01.

Other unit changes are reported. After removals, the final build is re-run with `baseline` and must reproduce the per-case results of the matching arm (one removal) or show no new loss against the control (several removals).

`compare-simplify.mjs` applies these conditions mechanically.
