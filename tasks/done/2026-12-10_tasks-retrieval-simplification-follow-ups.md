# Retrieval simplification follow-ups

Status: done 2026-12-10. The extra topic-page search and its separate index collection are removed. Two of five ranking boosts are removed: the frontmatter-keyword boost and the provenance-confidence boost. The shallow source-focused topic-page cap, the exact-phrase, temporal and memory-strength boosts stay.

## Goal

Remove the extra topic-page search and its separate index collection, and test each ranking boost on its own. Remove only what a frozen eval shows to be dead weight. Context, sources and scope decisions are in the [research note](../later/tasks-retrieval-simplification.md). The earlier test results are in the [A–C record](2026-12-04_tasks-retrieval-simplification-tests.md).

Out of scope: removing embeddings or semantic search (kept on 2026-12-04), the zero-hit relaxation fallback (kept), and repeated closed-loop agent runs (parked).

## Outcome

| Part | Result | Change |
|---|---|---|
| 1. Topic-page query and collection | Pass. All 6 fresh topic-page cases stay complete with the same topic-page rank; all 18 dated or historical cases keep every unit and required file; no case lost; one gained (`orbit-orientation`). | Removed. Search runs one QMD query process instead of two when topic pages exist. The next authorized index retires the old duplicate rows. |
| 1. Shallow source-focused cap | No change when removed, but no case is both shallow and source-focused, so the cap was never exercised. | Kept (see Decisions). |
| 2. Boosts | `no-metadata` and `no-confidence` meet the frozen tolerance; `no-exact` (+5/−5 cases, MRR −0.016) and `no-strength` (lost `harbor-rationale`) do not; `no-temporal` meets it. | Removed the frontmatter-keyword (`metadataBoostFor`) and provenance-confidence (`provenanceConfidenceBoost`) terms. Temporal kept by decision. |
| Final build | Boundary suite: same per-case results as the `no-metadata` arm on all 152 cases (units, search order and recall). Topic-page suite: passes the Part 1 conditions against the original control. | — |

### Part 1: topic-page suite (164 cases, lexical, 1 repeat)

| Run | Runtime | Complete | Search MRR@10 | Hit@5 | Tokens | Search p50 |
|---|---|---|---|---|---|---|
| control | `master` at `4d080ef7` | 110 | 0.6258 | 0.799 | 469,244 | 1.60 s |
| candidate | without topic-page query and collection | 111 | 0.6252 | 0.799 | 469,066 | 1.34 s |
| cap removed | control + `no-dream-cap` | 110 | 0.6258 | 0.799 | 469,244 | 1.60 s |
| final | candidate + boost removals | 111 | 0.6151 | 0.799 | 467,675 | 1.03 s |

Timing is observational: runs overlapped and machine load differed. The final run's MRR change (−0.0108 against control) comes from the boost removal: `quillmoor-topic-current` moved its topic page from rank 1 to 2 and stays complete.

### Part 2: boundary-confirmation (152 cases, lexical, 1 repeat, candidate runtime)

| Arm | Complete | ΔMRR@10 | Cases +/− | Searches changed | Removal candidate |
|---|---|---|---|---|---|
| baseline | 99 | 0.6169 | — | — | — |
| `no-exact` | 99 | −0.0160 | +5 / −5 | 83 | No |
| `no-metadata` | 99 | −0.0066 | 0 / 0 | 47 | Yes → removed |
| `no-temporal` | 99 | −0.0055 | 0 / 0 | 35 | Yes → kept by decision |
| `no-strength` | 100 | −0.0006 | +2 / −1 (`harbor-rationale`) | 59 | No |
| `no-confidence` | 99 | 0 | 0 / 0 | 0 | Yes → removed |
| final build | 99 | −0.0066 | 0 / 0 | 47 | identical to `no-metadata` |

## Decisions made during execution

- **Shallow source-focused cap kept, against the literal frozen rule.** The frozen rule said to keep the cap unless removing it changes nothing, and nothing changed. But 0 of 164 cases are both shallow (20) and source-focused (13), so the eval never exercised the cap. "Untested" is not "dead"; removing it could lift a topic page from 0.1 to 0.8 on shallow evidence questions. A future case set with shallow evidence questions can settle it.
- **Temporal boost kept although it met the tolerance.** It is nonzero in 66 of 152 cases and changes 35 searches. 12 cases carry a recency cue, but none was built to need recency, and the ISO-anchor branch had 0 cases. Temporal correctness is a product pillar and the task expected it to stay. Confirmed by the owner on 2026-12-10: the temporal boost stays; do not propose removing it on eval tolerance alone.
- **`metadataBoost` kept in the response as `0`.** The HTTP client's bounded-response validator in released clients (up to 0.3.33) requires the field. `provenanceConfidence` was already optional there, so it is simply no longer sent.
- **Retirement deactivates rows rather than rebuilding the store.** Ingest deactivates the old collection's rows, which removes their FTS rows by trigger, and deletes the collection in the same transaction as the generation commit. On QMD 2.9.0, the per-collection vector partition rows of the retired collection are left for QMD's own cleanup; search never reads them.
- **Strict read-only accepts only the ordinary collection.** An old generation still opens unchanged; a direct `-c jumpybrain-dreams` read is refused with `read_only_arguments`.
- **The fresh cases were written by the same author who knew the mechanism**, and made raw-heavy on purpose (60 sessions per project). This is recorded in the frozen contract.
- **Final comparison used `--allow-hook-change`.** `experiment-hooks.mjs` learned the new score line after the control runs. The comparison allows that single differing input only when both runs use `baseline`, which rewrites no seam, and records the exception in its output.

## 1. Topic-page search and collection

### Test first

- [x] Add fresh eval cases to the workspace fixture where a topic page is the only efficient route: raw-heavy topics, orientation questions, and explicit `--depth shallow`.
  - Proof: `evals/workspace-retrieval/build-topic-pages.py` generates `topic-pages/` (two fictional projects, 60 dated sessions each, one living topic page each); 6 `topic-page` cases, 2 of them shallow.
- [x] Add historical and source questions where a topic page must not displace dated evidence.
  - Proof: 6 `dated-evidence` cases (original plans, first records, a dated test note, one `--depth deep`), plus 12 historical control cases.
- [x] Freeze the cases, arms and tolerances before running.
  - Proof: [TOPIC-PAGE-EXPERIMENT.md](../../evals/workspace-retrieval/TOPIC-PAGE-EXPERIMENT.md), `topic-pages/AUTHOR-FREEZE.json`; the run freezes hash both.
- [x] Run the one-shot eval (lexical, frozen `--runtime-root`) against a real single-collection index.
  - Proof: `.runs/tp-control` vs `.runs/tp-candidate`; `compare-simplify.mjs topic` → `pass: true` (table above).
- [x] Measure the shallow source-focused topic-page cap separately.
  - Proof: `.runs/tp-cap` (`no-dream-cap`) → 0 searches or recalls changed; kept, see Decisions.

### If the test passes, remove

- [x] The topic-page-only query in `searchGeneration` and the `candidate.dreamSupplement` admission check.
- [x] The `dreamsOnly` and `dreamSupplement` plumbing in `qmd-query.ts`, including the `dream_query_failed` warning.
- [x] Writing `manifest.dreamCollection` and ingesting topic-page rows into the separate collection in `qmd-worker.ts`.
  - Proof: `rg 'dreamsOnly|dreamSupplement|dreamCollection' src --type ts` finds nothing (only `qmd.docs.md` describes the legacy marker); `QMD_DREAM_COLLECTION` is used only to retire old rows and in the read-only precheck.

### Keep

- `dreamBoostFor`, `dreamRelevance`, `isSourceFocusedQuery`, `groupResultsByFile`, the map-echo branch of `diversifyResults`, the synthesis-date safeguards, the dream window, `--check-sources` and living-topic workflows: all unchanged.

### Compatibility

- [x] Search accepts legacy manifests and indexes that still have the topic-page collection.
  - Proof: `dream-retrieval` "legacy manifests with a topic-page collection marker…"; `semantic-index-lifecycle` "an older generation's topic-page collection is searchable…".
- [x] The next authorized index retires the duplicate rows transactionally.
  - Proof: lifecycle test fails the commit first (DB bytes unchanged, rows still active), then succeeds (rows inactive, collection deleted, marker gone from manifest and `index.yml`).
- [x] Strict read-only mode opens old generations without migrating them.
  - Proof: `qmd-read-only-real` "real legacy topic-page collection: strict reads open it unchanged…" on QMD 2.8.3 and 2.9.0.
- [x] HTTP, runtime and CLI request shapes are unchanged, and optional `dreamBoost` decoding still works.
  - Proof: `bounded-retrieval-http` (17), `memory-cli` (30), `cli-retrieval-validation`; no request type changed.
- [x] Verify on QMD 2.8.3 and 2.9.0.
  - Proof: `qmd-read-only-real.test.js` 3/3 on both; a scratch upgrade check from a real old build to the new build passed lexical on both and semantic on both (2.8.3 legacy vectors, 2.9.0 partitioned vectors); `scripts/semantic-index-smoke.mjs` ok on both with the embedding model.

### Update

- [x] Tests: `dream-retrieval`, `recall-diversity`, `keyword-relaxation`, `search-ranking`, `semantic-index-lifecycle`, plus `recall-fusion`, `temporal-retrieval`, `dream-handoff-cli`, `qmd-read-only-real`, `memory-cli` and the fake QMD fixture. `recall-diversity` needed no change.
- [x] Docs: `docs/technical.md`, `docs/cli-commands.md`, `docs/agent-workflows.md`, `docs/memory-format.md`, `src/adapters/qmd/qmd.docs.md`, `src/adapters/http-client/http-client.docs.md`, `docs/shared-memory-protocol.md` (`dream_query_failed` only from older servers), `skills/how-to-dream/SKILL.md`, the eval README. `src/core/retrieval-policy/retrieval-policy.docs.md` needed no change: it never described the topic-page query.

## 2. Boosts one at a time

- [x] Add leave-one-out arms to `SIMPLIFY_ARMS`: `no-exact`, `no-metadata`, `no-temporal`, `no-strength` (type and frontmatter `confidence`), `no-confidence`; plus `no-dream-cap`.
  - Proof: every arm loads on the old, final and repo runtimes; `no-metadata`/`no-confidence` refuse runtimes without those terms, by design.
- [x] Freeze the tolerances: no complete case lost, no historical or protected unit lost, MRR@10 drop ≤ 0.01.
  - Proof: TOPIC-PAGE-EXPERIMENT.md, applied by `compare-simplify.mjs boost`.
- [x] Run lexical against `boundary-confirmation` (152 cases) with a frozen `--runtime-root`.
  - Proof: `.runs/bc-base`, `.runs/bc-no-*` (table above).
- [x] Remove each boost that meets the tolerance, along with its tests and docs.
  - Proof: `metadataBoostFor` and `provenanceConfidenceBoost` removed from `qmd-ranking.ts` and the score sum; `memory-cli` asserts `metadataBoost === 0` and no `provenanceConfidence`. Temporal kept by decision.
- [x] Re-run the eval on the final build and confirm the result matches the arms.
  - Proof: `.runs/bc-final` equals `.runs/bc-no-metadata` on all 152 cases (units, search order, recall); `.runs/tp-final` passes the Part 1 conditions.

## Verification

- `npx tsc --noEmit`: clean.
- Focused tests, all passing: `memory-cli` 30, `bounded-retrieval-http` 17, `search-ranking` 8, `temporal-retrieval` 11, `dream-retrieval` 9, `recall-diversity` 10, `keyword-relaxation` 13, `semantic-index-lifecycle` 33, `depth-policy-properties` 5, `recall-fusion` 5, `cli-retrieval-validation` 1, `graph-search` 4, `dream-handoff-cli` 1, `qmd-read-only` 21, `dream-skill-distribution` 7; eval harness `workspace-eval`, `retrieval-experiments`, `workspace-selection`, `workspace-experience` 15.
- Real engine: `JUMPYBRAIN_TEST_QMD_BIN=<qmd> node --test test/qmd-read-only-real.test.js` 3/3 on QMD 2.8.3 and 2.9.0; `scripts/semantic-index-smoke.mjs` `ok: true` on both.
- Eval comparisons: `node compare-simplify.mjs topic .runs/tp-control .runs/tp-candidate`, `cap .runs/tp-control .runs/tp-cap`, `boost .runs/bc-base .runs/bc-no-*`, and the final `--allow-hook-change` comparisons. `.runs/` is ignored; the numbers above are the record.

## Limits

- One lexical repeat per arm; no semantic eval runs for the ranking change.
- The fresh cases are fictional, from one author who knew the mechanism, and only 12. The topic-page conclusion holds for this corpus shape, not every brain.
- The cap and the temporal anchor branch are untested by any case.
- Timings overlapped and are not a performance claim; the saved QMD process per search is structural.
- No release, install or hosted deployment was done.

## Relevant files

- `src/adapters/qmd/qmd-driver.ts`, `qmd-query.ts`, `qmd-worker.ts`, `qmd-lifecycle.ts`, `qmd-read-only.ts`, `qmd-ranking.ts`, `qmd-cli.ts`, `src/types.ts`
- `evals/workspace-retrieval/TOPIC-PAGE-EXPERIMENT.md`, `build-topic-pages.py`, `topic-pages/`, `compare-simplify.mjs`, `experiment-hooks.mjs`, `run.mjs`
