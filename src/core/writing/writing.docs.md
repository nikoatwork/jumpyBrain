# Core writing policy docs

## Responsibilities

- `normalizeEvidenceDate` reuses canonical `metadataDate` for optional creation dates, preserving valid ISO strings/offsets and rejecting malformed/untyped inputs. It does not resolve temporal intervals. Body-only edits preserve an omitted evidence `date`; explicit metadata can replace it. Writing IDs/timestamps remain protected.

- Keep pure Markdown rendering, frontmatter metadata constants, `mem_<uuid>` document ID helpers/stamping, slug/path naming policy, protected document-update merge policy, and wrapup body validation reusable without backend dependencies.
- `bodyWithoutTitleHeading` is the single new-note title rule for local/remote notes, wrapups and new synthesis pages: no `# <title>` H1 is ever added. If the trimmed body opens with an ATX H1 whose text equals the title (exact-title normalization plus collapsed whitespace, optional closing `#`s), that line and the blank lines after it are dropped; the rest stays verbatim. A different H1, `##`, `#Title` without a space, setext heading or prose stays exactly as authored. `opensWithTitleHeading` exposes the same match. Creation-only; existing files are never rewritten. `renderMarkdownDocument` renders a blank body as frontmatter only.
- Preserve canonical memory type, confidence, review, protected identity/provenance fields, and required wrapup section policy for local and remote write workflows.
- Full-document edits from `show` preserve submitted metadata, and app-level hash preconditions remain required.
- `page-merge.ts` holds the pure merge policy for pages that share a title: `orderPageMergeMembers` (survivor = oldest `created_at`/`createdAt`, undated pages last, ties by root-relative path), `planPageMerge` (survivor frontmatter wins, missing keys are copied from the others, array values are unioned, protected/attribution/timestamp keys stay the survivor's; bodies are appended in order under `---` separators with relative Markdown links rebased, a same-title H1 dropped and text already present skipped) and `redirectMergedPageReferences` (wiki references, Markdown links and frontmatter ID/path values that resolved to a retired page are pointed at the survivor). No file access; the app module applies it. See [page merge](../../app/page-merge/page-merge.docs.md).

## Non-responsibilities

- Do not create files or choose host filesystem behavior.
- Do not orchestrate local/server/remote write workflows or idempotency.
- Do not import CLI, HTTP, logging, package metadata, retrieval, or QMD modules.
