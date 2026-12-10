# Retrieval simplification: does the agent loop make our heuristics redundant?

Status: research note. Tests A–C ran on 2026-12-04 and shipped one change: the default depth no longer weights note types ([results, panel verdicts and verification](../done/2026-12-04_tasks-retrieval-simplification-tests.md)). The scope was settled on 2026-12-04. The follow-ups closed on 2026-12-10: the extra topic-page search, its separate index collection and two ranking boosts were removed ([results, decisions and verification](../done/2026-12-10_tasks-retrieval-simplification-follow-ups.md)).

## Goal

Remove retrieval code where a capable agent that searches again on its own does as well. Keep only mechanisms that earn their place. One-shot search by people without an agent remains a separate quality gate.

## Sources (read 2026-12-03)

- [Hatchery: The bitter lesson for agent memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory) (2 Dec 2026). Argues for thin, lossless memory: an append-only log with agent-driven FTS5/SQL/read tools.
  - Reports 85.7% on DolphinBench with raw logs, against 70.7% for Mem0.
  - Topic pages written by a dreaming step helped weaker models by +0.13 to +0.23 and did nothing for the strongest models.
  - Caveats: the authors sell the winning system, embeddings were never benchmarked, and every benchmark measures recall of past conversations rather than knowledge work.
- [Letta: Is a filesystem all you need?](https://www.letta.com/blog/benchmarking-ai-agent-memory/) (Aug 2025). File tools with GPT-4o-mini scored 74% on LoCoMo, but every file was embedded and a semantic search ran first. It is not evidence that grep beats embeddings.
- X thread (arjunkmrm, dcolascione, spyced, 2026-12-02/03). Simple text search goes far. The open problem is how the agent knows when to search; the proposed answer is layered views: cached facts in context plus pointers that cut hops.

## What the 2026-12-04 tests showed

- Strong agents answered equally well with grep, plain search or full recall (30–31 of 33).
- A cheap agent did not benefit from the current stack. With one run of 33 cases this is directional only.
- Topic pages helped neither agent. Their dedicated boost and extra search changed no one-shot result. No test case needed a topic page as evidence, so the tests cannot show harm from removing them.
- In one-shot search, named-subject handling, query expansion and exact-title navigation clearly earn their place. With every heuristic off, only 26 of 152 cases were fully answered, against 95.
- Usage scan of local Claude Code and Codex transcripts: agents almost always pass only a query, a limit and a target. `--depth` appeared 4 times in about 172 calls. The default ranking path is what matters for agents.

## Decisions (2026-12-04)

| Item | Decision | Reason |
|---|---|---|
| Topic-page retrieval | **Narrowed, done 2026-12-10** ([results](../done/2026-12-10_tasks-retrieval-simplification-follow-ups.md)) | The extra topic-page search and its separate index collection are removed: 12 fresh cases where a topic page is the only efficient route lost nothing. The score boost, relevance gate and shallow source-focused cap stay. |
| Boost family | **Split, done 2026-12-10** ([results](../done/2026-12-10_tasks-retrieval-simplification-follow-ups.md)) | One arm per boost. The frontmatter-keyword and provenance-confidence boosts lost no case and were removed. Exact-phrase and memory-strength boosts lost cases and stay. The temporal boost also met the tolerance but stays, confirmed by the owner on 2026-12-10. |
| Embeddings and semantic search | **Kept** | People search by meaning, not exact words. The product principle "Semantic and exact" stands. Embeddings also drive the inferred graph, Related pages and the [Mac smart-search setting](../todo/tasks-mac-smart-search-setting.md). |
| Fallback that retries a zero-hit query with single terms | Kept, closed | About 30 lines of cheap protection against typos in human search. A dedicated test would cost more than the code. |
| Repeated closed-loop confirmation (60+ cases, 3 runs) | Parked | Worth running only before changing what agents receive, such as a plain search mode for agents. Nothing is planned that needs it. |

## Constraints for any removal

- Navigation to exact titles and named pages must stay acceptable for people searching without an agent.
- Local and hosted CLI, scope, provenance, temporal and guarded-read contracts must survive. The browser and explicit date questions still need temporal filters, even though agents rarely pass them.
- Seen cases only prove regressions. Any adoption claim needs fresh cases.
- No backend replacement, no internal LLM planner, and no published efficiency claims.

## Direction for agents (ideas, not scheduled)

Strong agents answered equally well with any search tool, so more ranking heuristics are unlikely to help them. Better investments:

- Connected-notes navigation: links and backlinks the agent can follow.
- An L1 "describe the brain" map: counts by type, date span, main topic titles and IDs, recent activity. It is a cheap, deterministic way to tell the agent when and where to search.
- An L0 hot page of facts, each citing a source ID and hash and invalidated through `--check-sources`. AGENTS.md lists an "optional generated hot cache", but nothing implements it.
- Opt-in, local-only indexing of host transcripts where they already live. It is privacy-sensitive; build it only if curated notes are shown to miss answers the transcripts contain.
