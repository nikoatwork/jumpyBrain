# Core retrieval-policy docs

## Responsibilities

- Normalize supported retrieval-depth values and expose deterministic depth-policy boosts.
- Classify canonical Markdown documents by frontmatter type or memory-directory bucket.
- Stay backend-agnostic so QMD-backed search and future retrieval adapters can apply the same policy.
- Own pure source-excerpt selection in `excerpts.ts`: supplied lines/window/query terms become bounded evidence and actual line citations, without I/O or backend knowledge.
- Recognize literal named subjects from supplied canonical metadata in `named-subject.ts`, without source bodies or backend types.

## Non-responsibilities

- Do not call QMD, build indexes, read files, or execute search.
- Do not parse CLI arguments beyond validating the already-selected depth value.
- Do not depend on runtime, processing, server, or adapter modules.

## Named subjects

`namedSubjectFor(query, records)` recognizes exactly one literal capitalized word present in the query that begins at least two distinct declared titles or is a declared single-word alias. Duplicate titles do not supply two observations; multiple recognized names return no subject. Recognition preserves case, whole-word boundaries and the existing spelling, without inferred names, body inspection or a model. `matchesNamedSubject(metadata, subject)` matches that exact title prefix or alias, or a case-insensitive exact tag. Tags alone never establish a subject.

These functions are relevance hints, not source support, approval, current truth or an answer. The adapter owns constraint, exact-navigation and explicit-temporal bypasses, canonical file deduplication, bounded candidate supplementation, stable ordering and caller output limits. Metadata recognition does not authorize extra unbounded source reads or index work.

## Evidence excerpts

Heading/fence recognition is shared with canonical evidence expansion via `core/canonical/markdown-structure.ts`; excerpt policy remains owned here.

Select a matching line within the supplied window, discounting repeated topic/title mentions relative to rarer requested detail. A heading at the first nonblank body line (ATX or setext, regardless of level) is the main title: exclude it and its setext underline from match candidates when another nonblank line exists in the window. When the body has no leading heading, an optional frontmatter `title` counts as one mention of its words, so heading-less notes (including new writer output, which no longer repeats the title as an H1) discount title words as a title H1 did. Title-only windows/notes retain the fallback; do not search unrelated windows. The title can still appear as necessary ancestor context. Markdown link labels contribute to matching; original targets remain unchanged in the structured excerpt (CLI plain-display abbreviation is a separate concern). Normalize punctuation for matching only. This is excerpt selection, not a document relevance score or a generated claim.

Prefer the enclosing small heading section or a whole paragraph/list item/fenced block; retain nested list qualifications and bounded adjacent context. Heading names are never special-cased. Preserve ancestor scope when its contiguous span fits, otherwise explicitly label omitted ancestor context. Large units use a match-centered, explicitly partial excerpt. Returned ranges address the displayed canonical lines, not the whole retrieval window. Whitespace is compacted, so this is not a lossless Markdown rendering.

For an oversized plain single-line paragraph, prefer complete sentences containing the already-selected term occurrence, then whole following and preceding sentences that fit. Keep one contiguous slice of the whitespace-compacted source; never reconstruct or summarize sentences, skip an intervening sentence, or substitute a later duplicate match. This deterministic heuristic requires defensible `.`, `!`, or `?` endings and uppercase subsequent starts; periods require a lowercase word of at least three letters and exclude a small set of common abbreviations. Uncertain punctuation, known abbreviations, initials, decimals, ellipses, quotes around terminators, inline Markdown/code/links, indented code, and an oversized selected sentence retain the existing match-centered fallback. Wrapped paragraphs and other structural units keep existing line-based handling: within-line partial slices remain single-line citations compatible with `compact.ts` source verification. Sentence boundaries are readability hints, not semantic completeness or a promise to include distant qualifications.

The initial per-passage bound is 1,000 characters, including omission markers. This is not a tokenizer contract or universally optimal size. Different sections can still contain relevant reasoning; absence of a partial marker never proves a complete answer. The adapter owns bounded source reads and backend-window fallback. Tests cover arbitrary headings, heading-free prose, long lines, sentence preference/fallback, repeated and Unicode matches, nested lists, fences, scope, link identities, source verification, and malformed bracket input.

## Dream preference

- `isDreamDocument` is the shared strict classifier: only parsed `frontmatter.dream === true`, in any directory. Quoted scalars and `[[dream]]` links do not qualify.
- `normal` depth (the default) applies no type/bucket boost: the [2026-12-04 simplification ablation](../../../tasks/done/2026-12-04_tasks-retrieval-simplification-tests.md) gained four complete cases and lost none with neutral weighting. `shallow` (pages/decisions first) and `deep` (raw sessions) keep their explicit shaping.
- `dreamBoostFor` targets a total depth preference of `0.55` in normal and `1.0` in shallow retrieval, subtracting the existing bucket boost before applying relevance. Normal has no bucket boost, so a fully relevant dream receives `0.55` there; a fully relevant page receives `0.2` in shallow. This is not another full page bonus.
- The adapter supplies relevance in `[0,1]`. Deep retrieval and explicit source/detail/date queries receive no dream boost. `isSourceFocusedQuery` conservatively recognizes source/raw/journal/session terms, exact quotes, Markdown paths, and explicit years; it is a heuristic, not intent understanding.
- Classification is neither a truth guarantee nor independent corroboration. Canonical metadata, including historical evidence dates, remains attached to results.


## Temporal evidence policy

`temporal.ts` owns pure strict evidence-date selection and query validation, not discovery. `resolveTemporalQuery` accepts explicit lower/upper days or timezone-explicit timestamps (at most millisecond precision), rejects impossible/reversed/empty bounds and malformed types/unknown keys, and normalizes to a UTC half-open interval. Day upper bounds include that day. Relative `t-Nd` requires a supplied real `referenceDate`; there is no moving clock or inferred natural-language filter. `order: chronological` can stand alone without bounds.

`evidenceDate` returns `declared` from valid `date`, otherwise recognized journal `filename`, otherwise `unknown` with missing/invalid/synthesis reason. An invalid explicit date blocks fallbacks. Strict dream/process-owned syntheses without `date` never use filename/creation/modification dates. Unknowns do not satisfy date bounds but may participate in order-only retrieval. No date is asserted to verify events or fact validity; a multi-period synthesis's declared date cannot date every claim. Strict ISO-calendar validation is shared with canonical written dates and dream-window validation, while their fallback policies deliberately differ.

## Compact recall packets

`compact.ts` owns version-1 `kind: "recall"` evidence shapes and pure whole-passage packing. `packCompactRecall` consumes the existing search order: primary then additional passages for each result. It skips units that cannot fit and continues in order; it never slices their text or qualifications. `omitted.results` counts search rows with no represented passage, while `omitted.passages` includes budget omissions plus search's reported candidate-passage omissions. Neither counts unknown matches beyond search's limit/candidate pools.

The complete `serializeCompactRecall(packet)` output is compact JSON plus one LF. `core/serialized-budget.ts` owns UTF-8 accounting and integer budgets (1024–65536, default 8192); query, readiness, retrieval outcome, omission markers and opt-in diagnostics all count. An oversized minimum envelope throws `budget_too_small`. Transports must not wrap, pretty-print, or add fields after packing. Huge diagnostic metadata can exclude a whole passage, not bypass the cap. No token estimate or tokenizer guarantee.

Packet scope is `selected_passages`; passage scope is `excerpt`. Both explicitly have `partial: true`: bounded recall never asserts complete document/answer context. Existing excerpt omission markers remain unchanged. Dates use strictly validated `created_at`, otherwise `createdAt`, matching human recall's written-date precedence; absent/invalid dates have `basis: "unknown"`. They never infer an event date from `date`, modification times, or filenames.

The app verifies expansion identity and current source bytes; this policy module only compares supplied excerpt coordinates/text against supplied source, allowing existing whitespace compaction and explicit partial/ancestor/read-bound markers. Unmarked excerpts require the entire cited range to match; within-line partial slices must match the cited single line. Arbitrary frontmatter and QMD score/hit IDs are diagnostics-only.

### Compact temporal additions

Only an explicit temporal request adds the optional packet `temporal` interval/coverage and passage `evidenceDate`/`relationships`. Written `date` remains separate. Relationships contain only source-declared `conflicts_with`/`supersedes` strings or string arrays, never inferred resolution. All additions count toward the same whole-passage UTF-8 budget; oversized declarations omit the passage, not the qualifications. Without a temporal envelope the pure packer strips temporal passage additions, preserving legacy V1 output.

## Zero-hit keyword guidance

`zero-hit.ts` owns one static advisory code, `no_matches_try_fewer_keywords`, and the pure decision for it. `fewerKeywordsHintApplies` is true only when a requested search returned no rows, the query had at least two keywords, discovery was lexical-only (no semantic mode, strict read-only, or `query_constraints_lexical_only`), and every other recorded warning is one of `query_constraints_lexical_only`, `keyword_query_relaxed`, `read_only_index` or `read_only_lexical_fallback`. Any other warning (stale index, failed branch, temporal scope, changed source, incomplete embeddings, a future code) suppresses it, because that outcome already has its own explanation.

The code is appended to `retrieval.warnings` and never changes `retrieval.status`: an empty lexical search that completed stays `complete`. It is guidance about the query, not evidence that the memory lacks the topic. The policy sees counts and codes only; it never reads the query text, runs or reshapes a query, or adds per-result metadata. The adapter supplies the keyword count and the app supplies the remaining facts.

## Semantic connection policy

`semantic-links.ts` normalizes and averages supplied complete document chunks, rejects invalid/oversized vectors and selects unique undirected pairs with cosine >= 0.70 and mutual top-three agreement. Stable path ties and fixed work limits keep selection deterministic and prevent hubs from gaining unbounded inferred degree. Similarity means related subject matter, not agreement, factual support or canonical reference. The adapter supplies complete vectors; the app owns source validity and explicit-link precedence. This initial threshold has fixture evidence for the provisioned EmbeddingGemma model, not universal calibration across custom models or corpora.
