# Retrieval simplification tests (A–C)

Status: complete 2026-12-04. Implemented one panel-approved change: type-neutral default `normal` depth. Research context and deferred follow-ups: [retrieval simplification note](../later/tasks-retrieval-simplification.md).

## Goal

Find which retrieval heuristics earn their place for a connected-notes knowledge base that humans and agents both navigate. Measure first, then remove only what the evidence and an independent review support.

## Tasks

- [x] A. One-shot ablations in the workspace eval (lexical, `boundary-confirmation`, 152 cases, one repeat per arm).
- [x] B. Closed-loop answering with subagents: 33 stratified cases × {grep/read, plain search, current recall} × {Opus 5.5, Haiku 5.5}, blind-graded by Sonnet 5.5 against the frozen rubric.
- [x] C. Current recall with and without the 11 `dream: true` topic pages, same agents and cases.
- [x] Record results and proposals.
- [x] Independent panel review (Codex GPT-6.2 Sol, high; Mistral Large 4, high thinking), read-only. Implement only what both approve.
- [x] Implement proposal 2 and verify it on this machine.
- [x] Clean up run directories, scratch corpora, backend daemons and wrappers.

## Setup

- Eval-only arms in `evals/workspace-retrieval/experiment-hooks.mjs` (`SIMPLIFY_ARMS`), each turning off one heuristic family by rewriting the compiled driver through the existing load-hook seams:
  - `no-expansion`: one stopword-free query instead of adjacent-pair and salient-pair variants;
  - `no-relaxation`: no zero-hit single-term fallback;
  - `no-boosts`: no exact, metadata, temporal, memory-strength or confidence boosts;
  - `no-title`: no title boost or exact-title supplement;
  - `no-depth`: no type/depth bucket boost;
  - `no-dream`: no topic-page boost or extra dream-collection query;
  - `no-depth-dream`: both of the previous two;
  - `no-named`: no named-subject admission or ordering;
  - `no-diversify`: no map and echo suppression;
  - `plain`: everything off.

  No runtime flag ships.
- Closed loop: a scratch copy of the same 240-page corpus (229 without topic pages), indexed lexically. Agents used the real CLI `recall` as their search command. The plain arm used its own root, with the hook passed to its backend daemon through `NODE_OPTIONS`; the CLI runs searches inside a per-root detached daemon, so a hook on the CLI process alone never reaches the search code.
- Cases: deterministic hash-ordered stratified sample across all 11 journeys. No sampled case uses a topic page as gold evidence.

## Results

### A. One-shot ablations (152 cases)

| Arm | Search hit@5 | MRR@10 | Cases with all required spans | Δ cases (+/−) | Notes |
|---|---:|---:|---:|---|---|
| baseline (current) | 0.78 | 0.61 | 95 | — | |
| no-dream | 0.78 | 0.60 | 95 | 0 / 0 | Identical quality; one fewer QMD process per search (p50 about 1.09 s vs 1.34 s for the concurrent no-depth run) |
| no-depth | 0.79 | 0.63 | 99 | +5 / −1 | Default `normal` depth: +4 / −0. Explicit `shallow`: +1 / −1 |
| no-depth-dream | 0.79 | 0.63 | 99 | +5 / −1 | Same as no-depth |
| no-relaxation | 0.78 | 0.61 | 95 | 0 / 0 | No packet changed. Relaxation is a zero-hit fallback, and this eval barely exercises zero-hit queries; not evidence that it is dead |
| no-diversify | 0.78 | 0.61 | 95 | 0 / 0 | No packet changed |
| no-title | 0.78 | 0.60 | 95 | 0 / 0 | 21 packets reordered, same completion. Exact-title navigation matters for people |
| no-boosts | 0.78 | 0.57 | 97 | +5 / −3 | Mixed: MRR drops, historical cases regress |
| no-expansion | 0.73 | 0.57 | 89 | +11 / −17 | Expansion earns its place in one-shot search |
| no-named | 0.69 | 0.52 | 76 | 0 / −19 | Named-subject handling strongly earns its place |
| plain (all off) | 0.19 | 0.16 | 26 | 0 / −69 | Natural-language questions require every word to match |

Timings are observational only: arms overlapped and some ran in parallel.

### B and C. Closed-loop answers (33 cases, one run each)

| Arm | Correct (incl. correct abstention) | Partial | Wrong | Required units | Subagent tokens | Tool calls |
|---|---:|---:|---:|---:|---:|---:|
| Opus: grep/read | 30 | 3 | 0 | 55/59 | 117k | 43 |
| Opus: plain search | 31 | 2 | 0 | 57/59 | 131k | 59 |
| Opus: current recall | 31 | 2 | 0 | 57/59 | 128k | 39 |
| Opus: current, no topic pages | 31 | 2 | 0 | 57/59 | 128k | 37 |
| Haiku: grep/read | 24 | 9 | 0 | 48/59 | 134k | 37 |
| Haiku: plain search | 27 | 6 | 0 | 52/59 | 133k | 66 |
| Haiku: current recall | 23 | 10 | 0 | 47/59 | 138k | 48 |
| Haiku: current, no topic pages | 25 | 8 | 0 | 50/59 | 137k | 46 |

Paired cases, correct minus correct:
- Haiku: plain vs current +5/−1, no topic pages vs current +4/−2, grep vs current +4/−3.
- Opus: every pair within ±1.

No arm produced a wrong or invented answer. Every arm abstained correctly on the unknown-approver and bounded-unknown cases.

### Interpretation

- A strong agent answers equally well with grep, plain BM25 or the current recall stack (30–31 of 33). The ranking heuristics do not change its outcome; current recall only saves it search calls.
- A cheap agent did not benefit from the current stack. Plain search scored highest (27 against 23), at the cost of more search calls. With n=33 and one run this is directional, not significant.
- Topic pages (dream pages) helped neither agent (Opus 31=31; Haiku 25 without against 23 with). In one-shot search, their dedicated boost and extra query change no result. This matches Hatchery's finding that consolidated pages add nothing for strong models.
- Type/depth boosting at the default `normal` depth costs evidence: 4 cases gained and none lost when it is neutral. Agents almost never pass `--depth` (4 of about 172 observed calls), so the default is what matters.
- Named-subject handling, query expansion and exact-title navigation earn their place in one-shot human search. The `plain` collapse confirms that people searching without an agent need them.

### Limits

- Fictional, seen corpus. Closed loop: one run per arm, n=33, and agents answered questions in sequence, so later questions could carry over knowledge.
- One Sonnet grader per case, spot-checked by me on 3 cases.
- Protocol breaches, each self-reported:
  - plain-search Haiku ran one forbidden `ls` (estuary);
  - plain-search Opus opened one guessed path (meadow);
  - grep Opus reused searches across questions.
- Token counts are whole-subagent totals, including each agent's fixed system context.
- No semantic-mode or VPS run, and no human search study.

## Proposals for panel review

1. **Remove topic-page (dream) retrieval special-casing.**
   - Remove `dreamBoostFor`, the dream-only supplemental QMD query on each non-deep search, the derived dream QMD collection, `dreamRelevance` admission gating, the related `isSourceFocusedQuery` dream cap, and the dream-specific branch of `diversifyResults`.
   - Keep `dream: true` pages as ordinary page documents, along with the dream window, `--check-sources` and topic-page workflow.
   - Evidence: zero one-shot quality effect, one fewer process per search, no closed-loop benefit.
2. **Make the default `normal` depth type-neutral.**
   - Set zero bucket boosts at `normal`. Keep explicit `shallow` (pages first) and `deep` (raw sessions) as opt-in shaping, as AGENTS.md requires.
   - Evidence: +4/−0 at `normal`.
3. **Keep everything else for now:** named subject, expansion, title navigation, relaxation fallback, boosts. Each either earns its place or needs a targeted test first: zero-hit queries for relaxation, historical cases for boosts.

## Panel verdicts

| Proposal | Codex | Mistral | Outcome |
|---|---|---|---|
| 1. Remove topic-page retrieval special-casing | Reject for now | Approve with a narrower scope (keep the echo filter and `dreamRelevance`) | **No consensus. Deferred** with a test plan in the [follow-up note](../later/tasks-retrieval-simplification.md) |
| 2. Type-neutral default `normal` depth | Approve with changes: keep the measured dream calibration and confirm against a same-harness control | Approve: zero the `normal` table only | **Implemented** |
| 3. Keep named subject, expansion, title, relaxation and boosts | Approve | Approve | No change |

Points both reviewers raised that shaped the work:
- No sampled case used a topic page as gold evidence, so the eval cannot show harm from removing topic-page handling.
- `no-dream` did not ablate the source-focused cap, the echo filter or the duplicate index rows.
- One repeat per arm means the results are directional only.
- Relaxation's 0/0 means "untested", not "dead".

## Implementation

- `src/core/retrieval-policy/index.ts`: the `normal` depth bucket boost is 0 for every type. The `shallow` and `deep` tables are byte-identical. `dreamBoostFor` is unchanged; with no bucket boost at `normal`, a fully relevant dream receives the full 0.55 target.
  - My first attempt used a fixed 0.45, which preserved the measured page calibration. It failed `test/dream-retrieval.test.js` "scoped supplemental candidates survive a raw-heavy cutoff": a `notes/` map's bonus fell from 0.55 to 0.45 and raw sessions outranked it. This is the synthesis-discovery risk Codex named.
  - Keeping the original formula is simpler and passes. Because it differs from the measured arm by +0.1 for page dreams, the shipped build was measured directly (below).
- Tests:
  - `test/depth-policy-properties.test.js` adds "normal depth is type-neutral while shallow and deep keep their shaping".
  - `test/dream-retrieval.test.js` expects the 0.55 normal dream increment.
- Docs: `docs/technical.md`, `docs/cli-commands.md` and `retrieval-policy.docs.md` describe `normal` as type-neutral. AGENTS.md's shallow/deep rule is unaffected.

## Verification (2026-12-04, base `b08c9af2` plus this change, QMD 2.8.3, macOS)

- `npm run build`, then `node --test` on 8 files, all passing:

  | Test file | Passed |
  |---|---:|
  | `depth-policy-properties` | 5 |
  | `dream-retrieval` | 9 |
  | `search-ranking` | 8 |
  | `temporal-retrieval` | 11 |
  | `recall-diversity` | 10 |
  | `keyword-relaxation` | 13 |
  | `bounded-retrieval-http` | 17 |
  | `memory-cli` | 30 |

  `cli-retrieval-validation` (1 passed) ran before the dream-formula correction.
- Workspace eval, same harness, lexical, `boundary-confirmation`, 152 cases:

  | Run | Search hit@5 | MRR@10 | Cases with all required spans | Changes |
  |---|---:|---:|---:|---|
  | Control (unchanged code) | 0.78 | 0.61 | 95 | — |
  | Shipped change | 0.79 | 0.62 | 99 | +4 / −0 cases |

  - The four gained cases are meadow-discovery, meadow-rationale, forum-discovery and forum-current.
  - Shallow recall file lists are unchanged in all 18 shallow cases. Recall file lists changed in 59 of 134 normal cases.
  - The already-incomplete case `cedar-current` lost one unit ("scope remains conditional").
  - The control reproduced the first baseline exactly. Its end-of-run freeze check failed because `src/` was edited while it ran; `dist/` was rebuilt only after it finished, so the measured runtime was the unchanged build.
- Real CLI on this machine, against a scratch copy of the corpus:
  - `recall` with no depth and with `--depth normal` reported `depthPolicyBoost=0` for pages and notes;
  - `--depth shallow` reported page 0.8, decision 0.45 and note −0.08;
  - `--depth deep` reported page 0.02;
  - `--compact` reported `depth: normal`.
- `git diff --check` passed.

## Remaining limits

- Fictional seen corpus, one repeat, lexical only. No semantic-mode, hosted VPS or human-search measurement.
- The closed-loop comparison measured the pre-change stack; the shipped change was measured only in the one-shot eval.
- Topic-page discovery in raw-heavy real brains is covered only by the unit fixture.

## Cleanup

- Removed:
  - my `simplify-*` eval run directories;
  - the scratch corpora, wrappers, answers and grades (graded results are summarized above);
  - a stray grader helper at `/tmp/g2.js`.
- Stopped the three scratch backend daemons, and confirmed no daemon from this checkout's `dist/` remains.
- Kept the eval-only `SIMPLIFY_ARMS` instrumentation for reproducibility.
- Older ignored run directories under `evals/workspace-retrieval/.runs/` (about 890 MB, from earlier experiments) were not created by this task and are left for the owner to decide on.
