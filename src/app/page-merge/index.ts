import { readFile } from "node:fs/promises";
import {
  buildCanonicalLinkTargetLookup, discoverCanonicalMemoryDocumentsById, listCanonicalMemoryMarkdownFiles, normalizedDocumentTitle,
  readCanonicalMemoryDocumentById, readMarkdownDocument, replaceCanonicalMemoryDocumentById, resolveMemoryRoot,
  resolveCanonicalMemoryDocumentByTitle, retireCanonicalMemoryDocumentById, MemoryDocumentLookupError,
} from "../../core/canonical/index.js";
import { exactMarkdownBody, parseFrontmatter } from "../../core/frontmatter.js";
import { isValidMemoryDocumentId } from "../../core/document-id.js";
import { assertCompatibleMemoryRoot } from "../../core/memory-root/index.js";
import { listBoardFiles, saveBoardFile } from "../../core/boards/store.js";
import { bodyWithoutTitleHeading, planPageMerge, redirectMergedPageReferences, orderPageMergeMembers, type PageMergeResult, type SameTitleGroup } from "../../core/writing/index.js";
export type { PageMergeResult, SameTitleGroup } from "../../core/writing/index.js";
import type { MarkdownDocument, MemoryActor } from "../../types.js";

/** Host seam: settle a live editing session before its document is rewritten or retired. */
export type BeforeDocumentWrite = (id: string, ifMatch?: string) => Promise<void>;

export interface PageMergeOptions {
  /** Pages whose normalized title equals this one are merged. */
  title: string;
  /** Extra page IDs joining the group, e.g. a page being renamed to `title`. */
  include?: string[];
  /** Without `apply: true` nothing is written. */
  apply?: boolean;
  actor?: MemoryActor;
  beforeDocumentWrite?: BeforeDocumentWrite;
  /** Clock for the `.trash` folder name; tests pin it. */
  now?: () => Date;
}

async function scan(root: string) {
  const documents: MarkdownDocument[] = [];
  for (const file of await listCanonicalMemoryMarkdownFiles(root)) documents.push(await readMarkdownDocument(root, file));
  return documents;
}

/** Every normalized title held by more than one canonical file, survivor first. Read-only. */
export async function listSameTitlePageGroups(rootArg: string): Promise<{ groups: SameTitleGroup[] }> {
  const root = await resolveMemoryRoot(rootArg);
  await assertCompatibleMemoryRoot(root);
  const byTitle = new Map<string, MarkdownDocument[]>();
  for (const document of await scan(root)) {
    const key = normalizedDocumentTitle(document.frontmatter.title);
    if (key) byTitle.set(key, [...(byTitle.get(key) ?? []), document]);
  }
  const groups: SameTitleGroup[] = [];
  for (const documents of byTitle.values()) {
    if (documents.length < 2) continue;
    const members = documents.map(document => ({ document, file: document.relativePath, content: headerOf(document) }));
    const ordered = orderPageMergeMembers(members);
    groups.push({
      title: String(ordered[0]!.document.frontmatter.title).trim(),
      pages: ordered.map(({ document }) => ({ id: isValidMemoryDocumentId(document.frontmatter.id) ? document.frontmatter.id : null, file: document.relativePath, title: String(document.frontmatter.title) })),
    });
  }
  return { groups: groups.sort((a, b) => a.title.localeCompare(b.title)) };
}

// Survivor ordering only needs creation metadata.
function headerOf(document: MarkdownDocument): string {
  const lines = Object.entries(document.frontmatter).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `---\n${lines.join("\n")}\n---\n`;
}

/**
 * Merge every canonical page whose normalized title equals `title` (plus `include`)
 * into one survivor (see `planPageMerge`). Apply order keeps content safe: the
 * survivor is written first, then links elsewhere are redirected, and only then
 * are the other files retired into `.trash/merged-pages/<time>/`. Every write is
 * hash-guarded, so a concurrent change fails the step instead of being overwritten.
 * The host serializes the whole operation with its other canonical writes.
 */
export async function mergeSameTitlePages(rootArg: string, options: PageMergeOptions): Promise<PageMergeResult> {
  const key = normalizedDocumentTitle(options.title);
  if (!key) throw new MemoryDocumentLookupError("validation_failed", "Merging pages needs a title.");
  const include = [...new Set(options.include ?? [])];
  if (include.some(id => !isValidMemoryDocumentId(id))) throw new MemoryDocumentLookupError("invalid_id", "Included pages need valid memory IDs.");
  const root = await resolveMemoryRoot(rootArg);
  await assertCompatibleMemoryRoot(root);
  const documents = await scan(root);
  const group = documents.filter(document => normalizedDocumentTitle(document.frontmatter.title) === key
    || (typeof document.frontmatter.id === "string" && include.includes(document.frontmatter.id)));
  const literal = options.title.trim();
  const missing = include.filter(id => !group.some(document => document.frontmatter.id === id));
  if (missing.length) throw new MemoryDocumentLookupError("missing_id", `No canonical memory document found for id '${missing[0]}'.`, { id: missing[0] });
  if (!group.length) return { status: "missing", title: literal };
  const ids = group.map(document => document.frontmatter.id);
  if (ids.some(id => !isValidMemoryDocumentId(id))) {
    return { status: "unmergeable", title: literal, reason: "missing_id", files: group.filter(document => !isValidMemoryDocumentId(document.frontmatter.id)).map(document => document.relativePath) };
  }
  const located = await discoverCanonicalMemoryDocumentsById(root, ids as string[]);
  try { for (const id of ids as string[]) located.find(id); }
  catch (error) {
    if (error instanceof MemoryDocumentLookupError && error.code === "duplicate_id") return { status: "unmergeable", title: literal, reason: "duplicate_id", files: group.map(document => document.relativePath) };
    throw error;
  }
  if (group.length === 1) return { status: "single", title: literal, id: ids[0] as string, file: group[0]!.relativePath };

  // Settle open live sessions first, so the bytes read below include their published edits.
  if (options.apply) for (const id of ids as string[]) await options.beforeDocumentWrite?.(id);
  const members = [];
  for (const id of ids as string[]) {
    const document = await readCanonicalMemoryDocumentById(root, id, { guarded: true });
    members.push({ id, file: document.file, content: document.content, contentHash: document.contentHash });
  }
  const plan = planPageMerge(members, key);
  const lookup = buildCanonicalLinkTargetLookup(documents);
  const survivorContent = redirectMergedPageReferences(plan.content, plan.survivor.file, documents, plan, lookup);
  const removedFiles = new Set(plan.removed.map(item => item.file));

  // Other pages whose links or relationship fields reach a removed page.
  const redirects: { id: string; file: string }[] = [];
  for (const document of documents) {
    if (document.relativePath === plan.survivor.file || removedFiles.has(document.relativePath)) continue;
    const content = await readFile(document.absolutePath, "utf8");
    if (redirectMergedPageReferences(content, document.relativePath, documents, plan, lookup) === content) continue;
    if (!isValidMemoryDocumentId(document.frontmatter.id)) continue; // ID-less files cannot be rewritten through the guarded path.
    redirects.push({ id: document.frontmatter.id, file: document.relativePath });
  }
  const base = { title: plan.title, id: plan.survivor.id, file: plan.survivor.file };
  if (!options.apply) {
    return { status: "preview", ...base, removed: plan.removed, redirected: redirects.map(item => item.file) };
  }

  const survivor = members.find(member => member.id === plan.survivor.id)!;
  const written = await replaceCanonicalMemoryDocumentById(root, plan.survivor.id, survivorContent, {
    ifMatch: survivor.contentHash, actor: options.actor, titleConflictsRetiring: plan.removed.map(item => item.file),
  });
  const redirected: string[] = [];
  for (const item of redirects) {
    await options.beforeDocumentWrite?.(item.id);
    const current = await readCanonicalMemoryDocumentById(root, item.id, { guarded: true });
    const next = redirectMergedPageReferences(current.content, current.file, documents, plan, lookup);
    if (next === current.content) continue;
    await replaceCanonicalMemoryDocumentById(root, item.id, next, { ifMatch: current.contentHash, actor: options.actor });
    redirected.push(current.file);
  }
  // Boards list pages by ID: a retired ID becomes the survivor (once per board).
  const boards: string[] = [];
  const removedIds = new Set(plan.removed.map(item => item.id));
  const listed = await listBoardFiles(root);
  for (const board of listed.boards) {
    if (!board.columns.some(column => column.pages.some(page => removedIds.has(page)))) continue;
    const seen = new Set<string>();
    const columns = board.columns.map(column => ({ ...column, pages: column.pages.map(page => removedIds.has(page) ? plan.survivor.id : page).filter(page => !seen.has(page) && Boolean(seen.add(page))) }));
    await saveBoardFile(root, { ...board, columns }, listed.hashes[board.id]);
    boards.push(board.name);
  }
  const stamp = (typeof options.now === "function" ? options.now() : new Date()).toISOString().replace(/[:.]/g, "-");
  const removed = [];
  for (const item of plan.removed) {
    const member = members.find(entry => entry.id === item.id)!;
    const retired = await retireCanonicalMemoryDocumentById(root, item.id, { ifMatch: member.contentHash, retainAs: `.trash/merged-pages/${stamp}/${item.file}` });
    removed.push({ ...item, retainedAs: retired.retainedAs });
  }
  return { status: "merged", ...base, contentHash: written.newContentHash, removed, redirected, ...(boards.length ? { boards } : {}), indexing: { status: "pending" } };
}

/**
 * Creation side of "one title, one page": a new `type: page` draft whose title an
 * existing page already holds is added to that page instead of creating a second
 * file. Several same-title pages are merged first. Returns `undefined` when the
 * caller should create a page (no match, or matches that cannot be merged safely,
 * which keeps the legacy behavior rather than failing an agent's write). The host
 * serializes this with its other canonical writes.
 */
export async function addToSameTitlePage(rootArg: string, draft: { title: string; body: string; tags?: string[]; actor?: MemoryActor },
  options: { beforeDocumentWrite?: BeforeDocumentWrite } = {}): Promise<{ id: string; file: string; addedToExisting: true; mergedPages?: number } | undefined> {
  const title = draft.title.trim();
  if (!normalizedDocumentTitle(title)) return undefined;
  const root = await resolveMemoryRoot(rootArg);
  let mergedPages: number | undefined;
  let resolved = await resolveCanonicalMemoryDocumentByTitle(root, title);
  if (resolved.status === "ambiguous") {
    const merged = await mergeSameTitlePages(root, { title, apply: true, actor: draft.actor, beforeDocumentWrite: options.beforeDocumentWrite });
    if (merged.status !== "merged") return undefined;
    mergedPages = merged.removed.length + 1;
    resolved = { status: "found", id: merged.id };
  }
  if (resolved.status !== "found") return undefined;
  await options.beforeDocumentWrite?.(resolved.id);
  const current = await readCanonicalMemoryDocumentById(root, resolved.id, { guarded: true });
  const parsed = parseFrontmatter(current.content);
  const addition = bodyWithoutTitleHeading(String(parsed.frontmatter.title ?? title), draft.body).trim();
  const body = exactMarkdownBody(current.content).replace(/^(?:[ \t]*\r?\n)+/, "").replace(/\s+$/, "");
  const tags = [...new Set([...(Array.isArray(parsed.frontmatter.tags) ? parsed.frontmatter.tags : typeof parsed.frontmatter.tags === "string" && parsed.frontmatter.tags ? [parsed.frontmatter.tags] : []), ...(draft.tags ?? [])])];
  const nextBody = !addition || body.includes(addition) ? body : body.trim() ? `${body}\n\n---\n\n${addition}` : addition;
  const frontmatter = { ...parsed.frontmatter, ...(tags.length ? { tags } : {}) };
  const content = `${["---", ...Object.entries(frontmatter).map(([key, value]) => `${key}: ${JSON.stringify(value)}`), "---"].join("\n")}\n${nextBody ? `\n${nextBody}\n` : ""}`;
  await replaceCanonicalMemoryDocumentById(root, resolved.id, content, { ifMatch: current.contentHash, actor: draft.actor });
  return { id: resolved.id, file: current.file, addedToExisting: true, ...(mergedPages ? { mergedPages } : {}) };
}
