# Retrieval simplification follow-ups

## Goal

Remove the extra topic-page search and its separate index collection, and test each ranking boost on its own. Remove only what a frozen eval shows to be dead weight. Context, sources and scope decisions are in the [research note](../later/tasks-retrieval-simplification.md). The earlier test results are in the [A–C record](../done/2026-12-04_tasks-retrieval-simplification-tests.md).

Out of scope: removing embeddings or semantic search (kept on 2026-12-04), the zero-hit relaxation fallback (kept), and repeated closed-loop agent runs (parked).

## 1. Topic-page search and collection

Today every non-deep search with topic pages in the index runs a second QMD query against a separate topic-page collection (`qmd-driver.ts`, `searchGeneration`, `dreamsOnly: true`). Turning that query off changed no one-shot result, and it costs one QMD process per search (p50 about 1.09 s without it against 1.34 s with it). The panel's objection was that no case needs a topic page as evidence. Close that gap first.

### Test first

- [ ] Add fresh eval cases to the workspace fixture where a topic page is the only efficient route: raw-heavy topics, orientation questions, and explicit `--depth shallow`. Make the corpus raw-heavy enough that a topic page can fall below the cutoff, as in the unit test "scoped supplemental candidates survive a raw-heavy cutoff".
- [ ] Add historical and source questions where a topic page must not displace dated evidence.
- [ ] Freeze the cases, arms and tolerances before running. Pass condition: no case with a topic page as gold evidence loses it, and no historical/source case regresses.
- [ ] Run the one-shot eval (lexical, frozen `--runtime-root`) against a real single-collection index, not the `no-dream` hook. Arms: current; without the topic-page query and collection, keeping `dreamBoostFor` and `dreamRelevance`.
- [ ] Measure the shallow source-focused topic-page cap (`qmd-driver.ts`, `isDreamDocument && isSourceFocusedQuery`) separately. Dropping it can lift topic pages from 0.1 to 0.8 on evidence questions. Keep it unless the eval shows it does nothing.

### If the test passes, remove

- [ ] The topic-page-only query in `searchGeneration` and the `candidate.dreamSupplement` admission check that only applies to it.
- [ ] The `dreamsOnly` and `dreamSupplement` plumbing in `qmd-query.ts`, including the `dream_query_failed` warning.
- [ ] Writing `manifest.dreamCollection` and ingesting topic-page rows into the separate collection in `qmd-worker.ts`.

### Keep

- `dreamBoostFor` and `dreamRelevance`: with one collection they are what keeps topic pages findable, and `dreamRelevance` also feeds `temporalBoostFor`.
- `isSourceFocusedQuery`: it also controls recency and chunk limits.
- `groupResultsByFile`, the map-echo branch of `diversifyResults`, and the synthesis-date safeguards.
- The dream window, `--check-sources` and living-topic workflows.

### Compatibility

- [ ] Search accepts legacy manifests and indexes that still have the topic-page collection.
- [ ] The next authorized index retires the duplicate rows transactionally.
- [ ] Strict read-only mode opens old generations without migrating them.
- [ ] HTTP, runtime and CLI request shapes are unchanged, and optional `dreamBoost` decoding still works.
- [ ] Verify on QMD 2.8.3 and 2.9.0.

### Update

- [ ] Tests: `dream-retrieval`, `recall-diversity`, `keyword-relaxation`, `search-ranking`, and `semantic-index-lifecycle`.
- [ ] Docs: `docs/technical.md`, `docs/cli-commands.md`, `src/adapters/qmd/qmd.docs.md`, `src/core/retrieval-policy/retrieval-policy.docs.md`, and the `dream_query_failed` note in `docs/shared-memory-protocol.md`.

## 2. Boosts one at a time

The bundled `no-boosts` arm was mixed: +5/−3 cases, MRR@10 0.61 to 0.57, and historical cases regressed. Split it before changing anything.

- [ ] Add leave-one-out arms to `SIMPLIFY_ARMS` in `evals/workspace-retrieval/experiment-hooks.mjs`, one per score term in `qmd-driver.ts`:
  - `exactBoost`;
  - `metadataBoostFor`;
  - `temporalBoostFor`;
  - `memoryStrengthBoost`, which covers the type and frontmatter `confidence` terms;
  - `provenanceConfidenceBoost`.
- [ ] Freeze the tolerances: a boost is a removal candidate only if turning it off loses no case, including historical cases, and MRR@10 drops by no more than 0.01.
- [ ] Run lexical against `boundary-confirmation` (152 cases) with a frozen `--runtime-root`. No model cost.
- [ ] Remove each boost that meets the tolerance, along with its tests and docs. Expected: temporal stays; `memoryStrengthBoost` and `provenanceConfidenceBoost` are the likeliest to go.
- [ ] Re-run the eval on the final build and confirm the result matches the arms.

## Done when

- Both parts have a recorded outcome, including "no removal".
- Selected checks per `docs/testing.md` pass.
- Pending release notes are updated if behavior changed.
