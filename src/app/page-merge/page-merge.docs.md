# Same-title page merge

One title, one page. Pages whose frontmatter titles are equal under the shared `normalizedDocumentTitle` rule (NFKC, trim, lowercase, NFC; across every canonical bucket, filenames never count) are combined into one page. Pure policy lives in [`core/writing/page-merge.ts`](../../core/writing/page-merge.ts); this module scans, reads, writes and retires through core canonical operations. Decision record: [task](../../../tasks/done/2026-12-18_tasks-same-title-page-merge.md).

## Responsibilities

- `listSameTitlePageGroups(root)`: read-only list of every title held by more than one file, survivor first, ID-less files marked (`id: null`).
- `mergeSameTitlePages(root, { title, include?, apply?, actor?, beforeDocumentWrite? })`: preview by default; `apply: true` merges. `include` adds pages that join the group, e.g. a page being renamed to `title`. Outcomes: `preview`, `merged`, `single`, `missing`, `unmergeable` (a match without a valid or with a duplicate memory ID; nothing is written).
- Survivor: the oldest declared `created_at`/`createdAt`; undated pages last; ties by path. Stable, and the page existing path links most likely name. The title keeps the spelling of the oldest page that already holds it.
- Content: survivor body first, then each other non-empty body not already contained, after a `---` break; a body's repeated `# Title` H1 is dropped and its relative Markdown links/images are rebased to the survivor's folder. Frontmatter: survivor values win, lists are unioned, keys only another page has are copied; identity, attribution, protected and timestamp keys are never copied.
- Links: title references need nothing (the title becomes unique). Wiki path/basename/ID references, Markdown links and definitions, and relationship frontmatter values (`supersedes`, `related`, …) that resolve to a retired file are pointed at the survivor in every other page; wiki references become the merged title when it is a safe literal. Fenced code is left alone. ID-less files cannot be rewritten through the guarded path and are skipped.
- Boards list pages by ID: cards for a retired ID become the survivor (once per board), saved with the board hash, before files are retired.
- Retirement, not deletion: each other file's exact bytes are hard-linked to `.trash/merged-pages/<UTC time>/<original path>` (hidden; canonical scanners skip `.trash`) and unlinked from canonical memory. Recover by moving the file back.
- Apply order is survivor write, link redirects, retirements; every step is `ifMatch`-guarded. A page changed meanwhile fails its step (`precondition_failed`) without losing text; a rerun completes, and bodies already contained are not repeated.
- `addToSameTitlePage(root, draft)`: creation side. A `type: page` draft whose title an existing page holds is appended to it (tags unioned); several same-title pages are merged first. Returns `undefined` when the caller should create a page (no match, or matches that cannot be merged), keeping the legacy behavior rather than failing a write. Local `rememberMemory` and hosted notes POST use it; reference pages (`ensure-title`), daily notes and other types are unchanged.
- `beforeDocumentWrite(id)` is the host seam for live editing: it runs before any page is read for a merge plan, rewritten or retired. HTTP hosts pass `collaboration.beforeLegacyWrite` and call `notifyCanonicalWrite()` after; the root backend injects it for `mergeSameTitlePages` and `rememberMemory` through the protocol's `documentHooksAt` slot.

## Non-responsibilities

- No automatic whole-brain merge: callers decide (CLI `merge-pages`, the browser's confirmation dialog, page creation). Nothing runs at startup.
- No HTTP parsing, status codes, queueing or index bookkeeping; hosts serialize the operation with their other canonical writes and mark derived state stale.
- No in-app restore from `.trash`, no merge of ID-less files, no rewriting of links in files outside canonical buckets (drawings, attachments).
- Not atomic across files and not locked against non-cooperating external writers; every write is hash-guarded instead.

## Tests

`test/page-merge.test.js` (planner, link rewriter, full merge with trash/redirects/frontmatter, rename include, ID-less refusal, concurrent edit then rerun, page creation into an existing title, HTTP route with live hooks).
