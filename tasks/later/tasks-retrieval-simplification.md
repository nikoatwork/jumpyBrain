# Retrieval simplification: does the agent loop make our heuristics redundant?

Status: research note, recorded 2026-12-04. Tests A–C were run on 2026-12-04, and one change shipped: type-neutral default depth ([results, panel verdicts and verification](../done/2026-12-04_tasks-retrieval-simplification-tests.md)). The follow-ups below remain deferred. Shape them into task lists under `tasks/todo/` before starting work.

## Goal

Remove retrieval code and complexity where a capable agent re-searching on its own does as well. Keep only mechanisms that earn their place once the agent can search again. Human search without an agent remains a separate quality gate.

## Sources read (2026-12-03)

- [Hatchery: The bitter lesson for agent memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory) (2 Dec 2026). Thesis: keep memory thin and lossless. Use an append-only event log with agent-driven FTS5/SQL/list/read tools, and defer compression until query time. Reported results:
  - DolphinBench: raw logs 85.7% at $4.73, against Mem0 70.7% at $96.
  - Gains grow with model strength and history size. BEAM-10M went from 53.2 to 67.0.
  - Wiki pages written after each task by a dreaming step helped weaker models by +0.13 to +0.23. The effect was about zero or slightly negative for the strongest models (Opus 5.5 −0.011, GPT-6.1 Terra −0.004). In their example, a stale wiki missed a schema migration.
  - Proposed tiers: L0 hot cache of facts kept in context with references back to log events; L1 high-scent pointers; L2 the log.
  - Caveats:
    - The authors sell the winning system, and competitor numbers come from other runs.
    - LongMemEval V2 came second (79.8% against 81.2%).
    - The L0/L1/L2 design is admitted untested.
    - Embeddings were never benchmarked.
    - All benchmarks measure recall of past conversations, not knowledge work.
- [Letta: Is a filesystem all you need?](https://www.letta.com/blog/benchmarking-ai-agent-memory/) (Aug 2025). File tools with GPT-4o-mini scored 74% on LoCoMo. The file tools embedded every file and forced a semantic `search_files` call first, so this is not evidence of grep beating embeddings. Single benchmark and single model.
- X thread (arjunkmrm, dcolascione, spyced, 2026-12-02/03):
  - FTS5 and simple queries go far, much like grep in coding agents.
  - Semantic indexing may add "information scent" along other axes, but this is untested.
  - The open problem is how the agent knows when to search. The proposed answer is layered views over the log: cached facts in context, plus higher-scent pointers to cut hops. Dreaming can help build them.

## Prior evidence in this repository

- Our LoCoMo pilot ([record](../done/2026-11-07_tasks-locomo-retrieval-pilot.md)) scored grep/read 29/39, BM25 32/39, and BM25 plus optional vectors 28/39. Vectors were called in five cases with no paired gain. The pilot was exploratory and does not establish non-inferiority.
- The workspace eval ([parent record](../done/2026-11-18_tasks-workspace-retrieval-evaluation.md)) scores one-shot packets only. Heuristics were adopted against it. Named-source discovery plus identity ordering was adopted on 2026-10-29 after gates passed. Rerank, evidence and neighbors were rejected.
- The 2026-11-07 embedding assessment, in that parent record, already defines the full comparison needed before removing embeddings.

## Hints

1. **A capable agent re-searches on its own.** Both posts get their gains from agent reformulation and repeated search, not from better single-shot ranking. Our stack is built to win single searches:
   - query relaxation, salient-adjacent queries and term weights;
   - temporal, metadata, memory-strength and confidence boosts;
   - named-subject identity ordering;
   - the dream supplement collection and dream boost;
   - temporal backfill and diversification.

   That's about 3,200 lines in `src/adapters/qmd/` plus 600 in `src/core/retrieval-policy/` (2026-12-04 count, not all removable). Our eval only scores single searches, which is exactly where these heuristics look best.
2. **Topic pages help weaker models, not strong ones.** If this holds for knowledge work, topic pages can stay as ordinary notes. The special retrieval treatment becomes suspect: `dreamBoostFor`, `dreamRelevance`, the dream QMD collection, and map suppression in `diversifyResults`. The agent-driven dream window and `--check-sources` workflow are separate and may still help cheaper agents.
3. **Plain text search goes a long way.** Our pilot agrees. Embeddings stay optional until the product decides otherwise.

## Usage evidence (2026-12-04)

I scanned local Claude Code transcripts (`~/.claude/projects/**/*.jsonl`) and Codex sessions (`~/.codex/sessions`) for `jumpybrain recall|search` invocations.

- About 172 Claude Code command matches across 26 sessions, plus 5 Codex sessions.
- Agents almost always pass only `--query`/`--topic`, `--limit`, and a `--root`/`--target-url`/`--brain`, sometimes with `--compact` or `--json`.
- `--depth` appeared 4 times. Agents never used temporal, order or dream flags.
- Codex sessions showed `--edited-from/--edited-to`, `--last-editor` and `--sort` a few times.

Limits:
- Many sessions were development work in this repository, so the sample is biased.
- Browser/UI usage is not covered.
- This was a pattern scan, not a parsed audit.

So for agents, the default ranking path is what matters; the options are rarely steered.

## Approach (cheapest first)

Freeze each test's arms, cases and pass/fail tolerances before running it. A no-removal outcome is valid.

### A. Turn heuristics off in the existing eval

- Add an eval-only `plain` arm in `evals/workspace-retrieval/experiment-hooks.mjs`: QMD BM25 top-k plus the existing excerpt and compact packet path, with every boost, supplement, relaxation, backfill and reordering disabled.
- Add one leave-one-out arm per heuristic family.
- Run lexical against the seen suites (`confirmation-extra`, `discovery-confirmation`), using a frozen `--runtime-root`.
- Cost: no model or API. Setup takes an hour or two, and each run takes minutes.
- Decision: a heuristic with no measurable benefit in this one-shot setting, which is biased toward it because these cases were used for tuning, is dead weight. Remove it unless human navigation cases need it.

### B. Same arms with an agent that can re-search

- Reuse the LoCoMo pilot harness (external research repository, commit `f8c8ae4f`).
- Use about 40 knowledge-work cases drawn from the workspace fixture.
- Arms:
  1. grep/read over the Markdown folder;
  2. plain BM25 `search` plus `show`/read;
  3. current `recall` plus expand.
- Use one strong agent and one cheaper agent on the subscription, with repeated answers.
- Score source-supported answers, temporal qualification and abstention, plus total tokens and tool calls.
- Apply the pilot's corrections: deterministic grep ordering and pagination, and the corrected citation gate.
- Decision: if plain BM25 is non-inferior to current `recall` for the strong agent, remove most of the ranking stack. If only the cheaper agent benefits, keep the smallest set that explains the gain.

### C. Topic pages present or absent

- Run B's arms with and without `dream: true` pages in the corpus. The fixture needs a few realistic topic pages, some deliberately stale.
- Decision:
  - **Remove** the dream retrieval special-casing (boost, separate collection, map suppression) if strong agents gain nothing.
  - **Keep** the dream window and source-check workflow if cheaper agents gain.
  - **Keep** `--check-sources` if stale pages hurt strong agents, since it is the mitigation.

### D. Embeddings

- Already measured in the pilot: no gain. Removal is a product decision rather than an eval question. Embeddings also drive the inferred graph, Related pages, and the Mac smart-search setting in progress (`tasks/todo/tasks-mac-smart-search-setting.md`).
- Removal candidates if decided:
  - `qmd-warm.ts`/`qmd-warm-worker.ts`, about 600 lines;
  - `model-setup.ts`;
  - `semantic-setup.ts`;
  - `semantic-links.ts` and the graph worker;
  - model provisioning in install and docs.
- If B's semantic arm is wanted, follow the 2026-11-07 assessment's comparison design.

## Constraints and caveats

- People searching without an agent need ranking that works in one shot. Navigation (exact titles, named pages) must stay acceptable in a plain arm, or a minimal UI-only set stays.
- Local and hosted CLI, scope, provenance, temporal and guarded-read contracts must survive any removal. Temporal filters may still be needed by the browser and by explicit date questions, even if agents rarely pass them.
- Seen cases only prove regressions. Any adoption claim needs fresh cases.
- No backend replacement, no internal LLM planner, and no published efficiency claims.

## Related ideas, not part of this simplification

- An L1 "describe the brain" map (counts by type, date span, main topic titles and IDs, recent activity). It is a cheap, deterministic way to tell the agent when to search.
- An L0 hot page of facts, each citing a source ID and hash and invalidated through `--check-sources`. AGENTS.md lists an "optional generated hot cache", but nothing implements it.
- Opt-in, local-only indexing of host transcripts where they already live. This is privacy-sensitive, so build it only if B/C show that curated notes miss answers the transcripts contain.

## Follow-ups after the 2026-12-04 tests (deferred, with implementation suggestions)

### F1. Topic-page (dream) retrieval special-casing: settle with a targeted test before any removal

The panel split: Codex rejected removal, Mistral approved a narrower scope. Topic pages helped neither agent in the closed loop, and the dedicated boost and extra query changed no one-shot result. The eval still cannot show harm, because no case needs a topic page as evidence.

- **Test first.**
  - Add fresh cases where a synthesis page is the only efficient route: raw-heavy topics, orientation questions, and explicit `shallow`.
  - Add historical/source cases where a map must not displace evidence.
  - Run against an actual one-collection index, not a hook.
  - Repeat at least twice, and include a closed-loop cheap-agent arm.
- **If the test supports removal**, remove:
  - the dream-only supplemental search in `searchGeneration`;
  - the `dreamsOnly`/`dreamSupplement` plumbing in `qmd-query.ts`;
  - the `dreamBoostFor` score term;
  - the shallow source-focused dream cap.

  Test that cap separately, since dropping it can raise maps from 0.1 to 0.8 on evidence queries. Stop writing `manifest.dreamCollection` and stop ingesting dream rows in `qmd-worker.ts`.
- **Keep:**
  - `dreamRelevance`: it also feeds `temporalBoostFor`;
  - `isSourceFocusedQuery`: it also controls recency and chunk limits;
  - `groupResultsByFile`;
  - the map-echo branch of `diversifyResults` (never ablated);
  - synthesis-date safeguards;
  - the dream window, `--check-sources` and living-topic workflows.
- **Legacy tolerance:**
  - search must accept legacy manifests and collections;
  - retire duplicate rows transactionally on the next authorized index;
  - strict read-only must open old generations without migration;
  - keep the HTTP/runtime/CLI request shapes and optional `dreamBoost` decoding;
  - verify on QMD 2.8.3 and 2.9.0.
- **Update:**
  - the dream-retrieval, diversity, semantic-lifecycle, keyword-relaxation and search-ranking tests;
  - `docs/technical.md`, `docs/cli-commands.md`, `qmd.docs.md` and `retrieval-policy.docs.md`;
  - the shared-memory protocol note on `dream_query_failed`.

  Expected gain: up to two fewer QMD processes per non-deep search, and a smaller index.

### F2. Relaxation fallback: measure on zero-hit queries

`no-relaxation` changed no packet, but the eval barely exercises queries where a strict AND finds nothing.

- Add a small frozen zero-hit slice: typos, an absent term, over-specified questions.
- Score human search and one-shot recall with and without relaxation.
- Remove it only if it rescues nothing.

### F3. Boost family: decompose before touching it

`no-boosts` bundled five signals (+5/−3 cases, MRR 0.61 to 0.57, historical regressions).

- Test exact, metadata, temporal, memory-strength and confidence boosts one at a time.
- Likely outcome: keep temporal, and test whether the confidence and memory-strength boosts can go.

### F4. Closed-loop confirmation with repeats

- Repeat B/C with 3 runs per arm, at least 60 cases, the shipped type-neutral default, and a second grader.
- The cheap-agent signal (plain search 27 against current 23 of 33) is directional only. Confirm it before changing what agents receive.

### F5. Agent-facing direction (no code yet)

- Strong agents answered equally well with grep, plain search or full recall. Further ranking heuristics are unlikely to help agents.
- Prefer investment in connected-notes navigation (links, backlinks, the L1 "describe" map) and human one-shot search, where named-subject handling, expansion and titles demonstrably matter.
