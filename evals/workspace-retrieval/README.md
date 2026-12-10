# Knowledge-workspace retrieval evaluation

This opt-in developer suite measures realistic page finding and evidence delivery over fictional Markdown. Read [the protocol](PROTOCOL.md) before interpreting scores. Evaluation assets are excluded from installation; scores do not establish answer accuracy.

```sh
npm ci
npm ci --prefix evals/workspace-retrieval
npm run build
JUMPYBRAIN_QMD_BIN=/absolute/path/to/qmd npm run eval:workspace -- --modes lexical --repeats 2
JUMPYBRAIN_QMD_BIN=/absolute/path/to/qmd npm run eval:workspace -- --modes semantic --model /absolute/provisioned/embedding.gguf --repeats 2
```

QMD 2.8.3 must already be installed with its SDK/native dependencies; semantic models must be provisioned beforehand. The runner does not download models or build native code. `--name <unique-name>` names a run; existing directories are refused. Failed runs remain available for diagnosis. The lexical run needs no model or API credentials. Provisioning dependencies is separate from offline evaluation execution.

The runner prints progress and writes ignored `.runs/<name>/REPORT.json`, a `FREEZE.json`, per-mode packets, scores, index observations and logs. These include local machine paths and should not be published as-is. Commit a compact reviewed report and reproducibility manifest under `reports/`; archive bulky raw records separately with a checksum. Keep baseline failures and operational corrections visible.

The installable runtime already lives in generated, ignored root `dist/`. `package.json` uses an explicit `files` allowlist, and pack validation rejects `package/evals/`. Evaluation code, fixtures, its dependency installation, and run outputs belong to the development checkout and are excluded from the shipped tarball. Git tracking and package inclusion are separate: version the small reproducible suite/report; ignore generated runs. No app relocation is needed. Local build/pack commands do not require committing unfinished evaluation work. The published-release workflow still requires a clean agreed snapshot; use its documented clean-checkout approach when unrelated work is in progress, rather than weakening that safeguard or shipping it.

`build-corpus.mjs` deterministically materializes the authored fixture and rubrics from `scenarios.mjs`. Do not regenerate or edit frozen inputs mid-run. Dataset changes need a new protocol/input version and baseline; they cannot silently improve an old score. Normal `npm test` runs only small pure scoring/data-flow regressions and never this full suite or its tokenizer/model installation.

## Isolated retrieval experiments

[Experiment contract](EXPERIMENTS.md) freezes affected slices and quality/context/resource gates. `--suite augmented` retains v1 and adds six longer operating workflows; `--suite confirmation` additionally includes the fresh ferry/reservoir confirmation cases. `--arm baseline|evidence|rerank|neighbors|identity` selects evaluation-only instrumentation of the real compiled driver and verified compact packet seams. Gold remains scoring-only. A seam mismatch aborts instead of silently changing the experiment. These controls are developer tooling, not installed runtime options.

```sh
npm run eval:workspace -- --suite augmented --arm baseline --repeats 1 --name control-v2
npm run eval:workspace -- --suite augmented --arm evidence --repeats 1 --name evidence-v2
npm run eval:workspace -- --suite augmented --arm rerank --rerank-model /absolute/provisioned/reranker.gguf --repeats 1 --name rerank-v2
npm run eval:workspace -- --suite augmented --arm neighbors --repeats 1 --name neighbors-v2
npm run eval:workspace -- --suite confirmation --arm baseline --repeats 1 --name control-v3
npm run eval:workspace -- --suite confirmation --arm identity --repeats 1 --name identity-v3
node evals/workspace-retrieval/compare-experiments.mjs evals/workspace-retrieval/.runs/control-v2 /tmp/comparison.json evals/workspace-retrieval/.runs/evidence-v2 evals/workspace-retrieval/.runs/rerank-v2 evals/workspace-retrieval/.runs/neighbors-v2
```

A historical comparison requires the exact unchanged product snapshot named in its report, not whatever runtime is currently built. Keep the original v1 fixture intact. The Python builders materialize the separately authored augmentation/confirmation inputs; never regenerate frozen data during a run. Model-cost probes must use the run's `offline-guard.mjs` via `NODE_OPTIONS=--import=/absolute/path/to/offline-guard.mjs`; `rerank-probe.mjs` takes a captured packet, provisioned model, output path, candidate count and repeat count. CPU feasibility uses `QMD_LLAMA_GPU=off`. Quality runs and diagnostic probes may overlap, but their timings cannot pass a quiet-window gate. `time-identity.mjs` is a separate sequential 20-pair timing/RSS probe for a quality-passing identity arm.

[The v2 report](reports/2026-10-28-experiments-v2.md) records why the original three prototypes were rejected. Actual answer accuracy, independent judgments and VPS performance are separate from the canonical required-span diagnostic.

`--runtime-root /absolute/frozen/runtime-root` reads `src/` and built `dist/` from an isolated snapshot and rechecks that full map at completion. It does not rebuild or mutate that source tree. This avoids concurrent checkout edits invalidating a historical comparison. The [identity follow-up report](reports/2026-10-28-identity-v4.md) records both unsuccessful confirmation sets and the final no-adoption decision. Use `--suite confirmation-extra` to retain all 210 pages / 124 tasks; all reserved families are now seen controls.

## Named-source discovery follow-up

[The discovery contract](DISCOVERY-EXPERIMENT.md) tests the next failure stage: a required named source absent from ordinary candidates. `--suite discovery-confirmation` retains all v1–v4 controls and adds separately authored fresh cases. Freeze the complete inputs before running any arm; fresh cases become seen after this comparison.

```sh
npm run eval:workspace -- --suite discovery-confirmation --arm baseline --runtime-root /absolute/frozen/runtime-root --repeats 2 --name discovery-v5-control
npm run eval:workspace -- --suite discovery-confirmation --arm discovery --runtime-root /absolute/frozen/runtime-root --repeats 1 --name discovery-v5-only
npm run eval:workspace -- --suite discovery-confirmation --arm discovery-identity --runtime-root /absolute/frozen/runtime-root --repeats 1 --name discovery-v5-ordered
```

Discovery adds at most eight missing canonical title/alias/tag matches at score zero before the real driver's source repair. Original candidates survive. The combined arm additionally applies the unchanged prior identity policy to the first 40 grouped results. These are separate mechanisms; admission alone does not establish sufficient displayed evidence or an adoption win.

Packets record separate search and compact-recall diagnostics, with canonical candidate files before/after supplementation and complete grouped file paths. Scores bind required-file admission to the scoring rubric only after execution. Comparison rejects mismatched input/product/backend/tokenizer identities and records lost unit labels, including a lost unit masked by a different gained unit. Instrumentation adds no installed API or model.

The [v5 outcome](reports/2026-10-29-discovery-v5.md) rejects discovery alone and adopts the passing combined policy for lexical production retrieval after fresh quality, source review, quiet operating-cost and exact 140-case production parity checks. The eval arm names remain developer-only instrumentation. `--arm baseline` on a newly built production runtime observes its new default; reproduce the unchanged control with the archived original runtime. There is no product flag to disable the new policy. All v5 cases are now seen controls.

## Selection-boundary comparison (v6)

The [selection contract](SELECTION-EXPERIMENT.md) tests the current production first-forty ordering against the full already-bounded grouped pool, independently from evaluator-only rank-spread reads. `boundary-confirmation` retains all 140 earlier tasks as seen controls and adds separately authored cases with varied paragraph positions and long records. These experimental arms do not introduce runtime flags or automatic product reads.

```sh
npm run eval:workspace -- --suite boundary-confirmation --arm baseline --runtime-root /absolute/frozen-current-runtime --repeats 2 --name selection-v6-control
npm run eval:workspace -- --suite boundary-confirmation --arm ordering-all --runtime-root /absolute/frozen-current-runtime --repeats 1 --name selection-v6-ordering
npm run eval:workspace -- --suite boundary-confirmation --arm read-spread --runtime-root /absolute/frozen-current-runtime --repeats 1 --name selection-v6-reads
npm run eval:workspace -- --suite boundary-confirmation --arm ordering-all-read-spread --runtime-root /absolute/frozen-current-runtime --repeats 1 --name selection-v6-combined
```

Use the same input/runtime identities for all arms. Do not interpret the read-spread baseline as missing-evidence detection; it intentionally explores the last returned expandable document instead of reading the third. Keep negative results and source-review qualifications alongside aggregate span diagnostics.

[Measured v6 outcome](reports/2026-10-29-selection-v6.md): all three arms rejected; retain current production and default first-three reads.

## Natural questions and cited-range diagnostics (v7)

[The diagnostic contract](CONSTRAINT-RANGE-EXPERIMENT.md) keeps all prior cases and adds 16 same-author questions / eight fictional pages, including two handbooks larger than 32 KiB. This single-agent study cannot justify adoption. Production remains unchanged.

```sh
npm run eval:workspace -- --suite constraint-range --arm baseline --runtime-root /absolute/frozen/runtime --repeats 2 --name constraints-v7-control
npm run eval:workspace -- --suite constraint-range --arm natural-question --runtime-root /absolute/frozen/runtime --repeats 1 --name constraints-v7-natural
npm run eval:workspace -- --suite constraint-range --arm read-cited --runtime-root /absolute/frozen/runtime --repeats 1 --name constraints-v7-cited
npm run eval:workspace -- --suite constraint-range --arm natural-question-read-cited --runtime-root /absolute/frozen/runtime --repeats 1 --name constraints-v7-combined
node evals/workspace-retrieval/audit-constraint-range.mjs /path/to/control /path/to/audit.json /path/to/natural /path/to/cited /path/to/combined
```

The natural-question arm narrowly reclassifies lowercase negation and alphabetic hyphens in interrogative questions; explicit syntax remains governed by existing checks. The cited-read arm keeps baseline source selection and starts eight lines before each first visible citation. Continuations are reported, but never automatically consumed. Full packet/read costs and individual evidence losses determine whether either mechanism warrants independent confirmation.

[The v7 result](reports/2026-10-29-constraints-ranges-v7.md) rejects all three arms: natural-question classification gains 14 complete packets but costs +11.98% tokens and retains syntax ambiguity; cited ranges lose ten required units with no complete-task gains. Two clean controls reproduce 100/168 complete packets and 458,055 tokens exactly. The corrected fixture and rejected/accepted attempts are retained; no production adoption. Run full installer tests before starting mutable eval roots: their source-copy checks can race transient SQLite WAL files.

## Simplification ablations (2026-12)

`--arm` also accepts `no-expansion`, `no-relaxation`, `no-boosts`, `no-title`, `no-depth`, `no-dream`, `no-depth-dream`, `no-named`, `no-diversify` and `plain`. Each turns off one production heuristic family, or all of them, through the same load-hook seams (`SIMPLIFY_ARMS` in `experiment-hooks.mjs`). [Results and decision](../../tasks/done/2026-12-04_tasks-retrieval-simplification-tests.md). After the type-neutral default shipped, `no-depth` affects only explicit `shallow`/`deep` cases.

The 2026-12-10 follow-up added leave-one-out boost arms (`no-exact`, `no-metadata`, `no-temporal`, `no-strength`, `no-confidence`) and `no-dream-cap`, plus `--suite topic-pages`: the 152 boundary cases and 12 fresh cases where a topic page is either the only efficient route or must not displace dated evidence (`build-topic-pages.py`, frozen contract in [TOPIC-PAGE-EXPERIMENT.md](TOPIC-PAGE-EXPERIMENT.md)). `compare-simplify.mjs topic|cap|boost <control> <arm>...` applies the frozen conditions. The extra topic-page query, its separate collection and the `no-metadata`/`no-confidence` terms are now gone from the product, so `no-metadata` and `no-confidence` only load on runtimes built before that change. [Results and decisions](../../tasks/done/2026-12-10_tasks-retrieval-simplification-follow-ups.md).

## Independent semantic feedback candidates

The [November 3 comparison](reports/2026-11-03-feedback-semantic.md) retains 248 old pages / 168 controls plus an independently authored 30-page / 18-case fixture. Separate agents authored cases and implemented isolated eligibility/vector-only candidates under the [frozen policy](FEEDBACK-SEMANTIC-POLICY.md). Both candidates were rejected; production retrieval remains unchanged. All current cases are now seen regression controls.

`run-feedback-semantic.mjs --help` describes the four required semantic runs over three independently built runtime snapshots. Snapshots must differ only in the frozen `qmd-query` candidate, with exact source hashes checked. Apply the [preserved patches](candidates/feedback-semantic/IDENTITY.json) to disposable copies and use TypeScript emission that retains the evaluator seams; do not rebuild shared `dist` during runs. The model and supported QMD/native runtime must already be provisioned. `--lexical` additionally schedules optional lexical replication; use it deliberately and preserve any canceled/unexecuted planned cases.

`verify-feedback-packets.mjs --run-root <output> --runtime <baseline-snapshot>` adds exact request/wire, canonical source/hash/range and response-budget checks. It retains missing cases and returns nonzero for incomplete plans. `run-feedback-cost.mjs` is separately gated on the original passing quality summary and parent-confirmed quietness; its six-query selection is frozen before candidate outputs. Neither rejected arm qualified for that stage in this study. See the report for scope, deviations, source judgments and the checksum-addressed evidence archive.
