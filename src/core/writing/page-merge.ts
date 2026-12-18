import path from "node:path";
import { ATTRIBUTION_KEYS } from "../contribution.js";
import { PROTECTED_MEMORY_DOCUMENT_FRONTMATTER_KEYS } from "../document-update.js";
import { normalizedDocumentTitle } from "../document-title.js";
import { exactMarkdownBody, parseFrontmatter } from "../frontmatter.js";
import type { Frontmatter, FrontmatterValue } from "../../types.js";
import { metadataDate } from "../canonical/metadata-date.js";
import { bodyWithoutTitleHeading } from "./markdown-file.js";
import {
  buildCanonicalLinkTargetLookup, markdownDestinationToken, resolveCanonicalLinkTarget,
  rewriteCanonicalLinkDestinations, type CanonicalLinkDestination,
} from "../canonical/links.js";

/** Outcome of a same-title merge request; packets carry only root-relative paths. */
export type PageMergeResult =
  | { status: "single"; title: string; id: string; file: string }
  | { status: "missing"; title: string }
  | { status: "unmergeable"; title: string; reason: "missing_id" | "duplicate_id"; files: string[] }
  | {
    status: "preview" | "merged"; title: string;
    id: string; file: string; contentHash?: string;
    removed: { id: string; file: string; title: string; retainedAs?: string }[];
    /** Other pages whose links or relationship fields were (or would be) pointed at the survivor. */
    redirected: string[];
    /** Names of boards whose cards were pointed at the survivor. */
    boards?: string[];
    indexing?: { status: "pending" | "failed" };
  };

/** A normalized title held by more than one canonical file, survivor first. */
export interface SameTitleGroup { title: string; pages: { id: string | null; file: string; title: string }[] }

/** One page taking part in a same-title merge: exact current bytes and identity. */
export interface PageMergeMember { id: string; file: string; content: string }

export interface PageMergePlan {
  /** Literal title of the merged page. */
  title: string;
  survivor: { id: string; file: string };
  removed: { id: string; file: string; title: string }[];
  /** Submitted survivor content (core replacement still merges protected metadata). */
  content: string;
}

// Values that belong to one file's own identity, timestamps or attribution are never copied.
const OWN_KEYS = new Set<string>([
  ...PROTECTED_MEMORY_DOCUMENT_FRONTMATTER_KEYS, ...ATTRIBUTION_KEYS,
  "title", "updated_at", "updatedAt", "createdAt", "attention_at", "attention_settled_hash",
]);

/**
 * Deterministic survivor: the oldest page by declared creation time (`created_at`,
 * then `createdAt`); pages without a valid date sort last; ties by file path. The
 * oldest page is the one existing path links and outside references most likely
 * name, and a later duplicate can never displace it.
 */
export function orderPageMergeMembers<T extends { file: string; content: string }>(members: readonly T[]): T[] {
  const created = (member: T) => {
    const frontmatter = parseFrontmatter(member.content).frontmatter;
    const value = metadataDate(frontmatter.created_at) ?? metadataDate(frontmatter.createdAt);
    return value ? Date.parse(value) : Number.POSITIVE_INFINITY;
  };
  return [...members].map(member => ({ member, at: created(member) }))
    .sort((a, b) => a.at - b.at || (a.member.file < b.member.file ? -1 : a.member.file > b.member.file ? 1 : 0))
    .map(entry => entry.member);
}

/**
 * Combine same-title pages into the survivor. Nothing is dropped: the survivor's
 * body comes first, then every other non-empty body that is not already contained,
 * separated by a thematic break. Frontmatter lists are unioned; keys only another
 * page has are copied; the survivor's own scalars win. `titleKey` is the shared
 * normalized title; a member whose title differs (a rename joining the group)
 * takes the oldest matching page's literal title.
 */
export function planPageMerge(members: readonly PageMergeMember[], titleKey: string): PageMergePlan {
  if (members.length < 2) throw new Error("A merge needs at least two pages.");
  const ordered = orderPageMergeMembers(members);
  const survivor = ordered[0]!;
  const parsed = new Map(ordered.map(member => [member.id, parseFrontmatter(member.content)]));
  const titleOf = (member: PageMergeMember) => { const title = parsed.get(member.id)!.frontmatter.title; return typeof title === "string" ? title.trim() : ""; };
  const title = ordered.map(titleOf).find(value => normalizedDocumentTitle(value) === titleKey) ?? titleOf(survivor);

  const frontmatter: Frontmatter = { ...parsed.get(survivor.id)!.frontmatter, title };
  for (const member of ordered.slice(1)) {
    for (const [key, value] of Object.entries(parsed.get(member.id)!.frontmatter)) {
      if (OWN_KEYS.has(key) || value === null || value === "") continue;
      const current = frontmatter[key];
      if (current === undefined || current === null || current === "") frontmatter[key] = value;
      else if (Array.isArray(current) || Array.isArray(value)) frontmatter[key] = unionValues(current, value);
    }
  }

  let body = exactMarkdownBody(survivor.content).replace(/^(?:[ \t]*\r?\n)+/, "").replace(/\s+$/, "");
  for (const member of ordered.slice(1)) {
    const own = bodyWithoutTitleHeading(title, rebaseMovedBody(exactMarkdownBody(member.content), member.file, survivor.file)).trim();
    if (!own || body.includes(own)) continue;
    body = body.trim() ? `${body}\n\n---\n\n${own}` : own;
  }
  const lines = ["---", ...Object.entries(frontmatter).map(([key, value]) => `${key}: ${JSON.stringify(value)}`), "---"];
  return {
    title,
    survivor: { id: survivor.id, file: survivor.file },
    removed: ordered.slice(1).map(member => ({ id: member.id, file: member.file, title: titleOf(member) })),
    content: `${lines.join("\n")}\n${body ? `\n${body}\n` : ""}`,
  };
}

function unionValues(a: FrontmatterValue, b: FrontmatterValue): string[] {
  const values = [...(Array.isArray(a) ? a : [a]), ...(Array.isArray(b) ? b : [b])]
    .filter(value => value !== null && value !== "").map(String);
  return [...new Set(values)];
}

/** Relative Markdown destinations and images keep pointing at the same file after a body moves folders. */
function rebaseMovedBody(body: string, from: string, to: string): string {
  const fromDir = path.posix.dirname(from), toDir = path.posix.dirname(to);
  if (fromDir === toDir) return body;
  return rewriteCanonicalLinkDestinations(body, link => {
    if (link.kind !== "markdown-link" || link.target.startsWith("/")) return undefined;
    const rooted = path.posix.normalize(path.posix.join(fromDir, link.target));
    if (rooted.startsWith("../") || rooted === "..") return undefined;
    return markdownDestinationToken(relativePosix(toDir, rooted), link.raw);
  });
}

function relativePosix(fromDir: string, file: string): string {
  const value = path.posix.relative(fromDir === "." ? "" : fromDir, file);
  return value || path.posix.basename(file);
}

/**
 * Point links and frontmatter references that reach a removed page at the survivor.
 * `documents` describes the corpus before the merge (for link resolution). Wiki
 * references become the merged title when it is a safe literal, otherwise the
 * survivor's root path; Markdown destinations become a path relative to the source.
 */
export function redirectMergedPageReferences(
  content: string, sourceFile: string,
  documents: { relativePath: string; frontmatter?: { id?: unknown; title?: unknown } }[],
  merge: { title: string; survivor: { id: string; file: string }; removed: { id: string; file: string }[] },
  lookup = buildCanonicalLinkTargetLookup(documents),
): string {
  const removedFiles = new Set(merge.removed.map(item => item.file));
  const removedIds = new Set(merge.removed.map(item => item.id));
  const safeTitle = Boolean(merge.title) && !/[\[\]\x00-\x1f\x7f|#\\/]/.test(merge.title) && merge.title === merge.title.trim();
  const parsed = parseFrontmatter(content);
  const body = exactMarkdownBody(content);
  const header = content.slice(0, content.length - body.length);
  const rewritten = rewriteCanonicalLinkDestinations(body, (link: CanonicalLinkDestination) => {
    const resolved = resolveCanonicalLinkTarget(sourceFile, link.target, link.kind, lookup);
    if (!resolved || !removedFiles.has(resolved)) return undefined;
    if (link.kind === "wiki-link") return safeTitle && !link.embed ? merge.title : merge.survivor.file.replace(/\.md$/i, "");
    return markdownDestinationToken(link.target.startsWith("/") ? `/${merge.survivor.file}` : relativePosix(path.posix.dirname(sourceFile), merge.survivor.file), link.raw);
  });
  // Relationship fields (supersedes, related, …) name IDs or root-relative files.
  let changedHeader = header;
  if (header && Object.keys(parsed.frontmatter).length) {
    const lineEnding = parsed.lineEnding;
    changedHeader = header.split(/\r?\n/).map(line => {
      const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
      if (!match || OWN_KEYS.has(match[1]!)) return line;
      const value = parsed.frontmatter[match[1]!];
      const swap = (item: string) => removedIds.has(item) ? merge.survivor.id : removedFiles.has(item) ? merge.survivor.file : item;
      if (typeof value === "string" && swap(value) !== value) return `${match[1]}: ${JSON.stringify(swap(value))}`;
      if (Array.isArray(value) && value.some(item => swap(item) !== item)) return `${match[1]}: ${JSON.stringify([...new Set(value.map(swap))])}`;
      return line;
    }).join(lineEnding);
  }
  return changedHeader + rewritten;
}
