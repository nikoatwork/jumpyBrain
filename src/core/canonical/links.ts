import path from "node:path";
import { normalizedDocumentTitle } from "../document-title.js";
import type { MemoryConnectionEdgeKind } from "../../types.js";
import { isValidMemoryDocumentId } from "../document-id.js";

export interface CanonicalLinkReference {
  kind: MemoryConnectionEdgeKind;
  target: string;
}

export function extractCanonicalLinks(content: string, definitionContext = content): CanonicalLinkReference[] {
  const links: CanonicalLinkReference[] = [];

  const definitions = new Map<string, string>();
  // Definitions are destinations, not link occurrences. First definition wins,
  // even if it points outside canonical memory.
  const definitionPattern = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(<[^>\n]*>|[^\s\n]+)[^\n]*$/gm;
  for (const match of definitionContext.matchAll(definitionPattern)) {
    const key = normalizeReferenceLabel(match[1]!);
    if (!definitions.has(key)) definitions.set(key, normalizeMarkdownTarget(match[2]!));
  }
  let text = content.replace(definitionPattern, definition => " ".repeat(definition.length));

  const wikiPattern = /(!?)\[\[([^\]\n]+)\]\]/g;
  text = text.replace(wikiPattern, (link, image: string, destination: string) => {
    const target = normalizeWikiTarget(destination);
    if (!image && target && isLocalTarget(target)) links.push({ kind: "wiki-link", target });
    // Do not reinterpret wiki links or embeds as Markdown shortcuts.
    return " ".repeat(link.length);
  });

  const markdownPattern = /(!?)\[([^\]\n]*)\](?:\((<[^>\n]*>(?:[ \t]+[^)\n]*)?|[^)\n]*)\)|\[([^\]\n]*)\])?/g;
  for (const match of text.matchAll(markdownPattern)) {
    if (match[1] === "!") continue;
    const target = match[3] !== undefined
      ? normalizeMarkdownTarget(match[3])
      : definitions.get(normalizeReferenceLabel(match[4] || match[2] || ""));
    if (target) links.push({ kind: "markdown-link", target });
  }

  return links;
}

export function buildCanonicalLinkTargetLookup(documents: { relativePath: string; frontmatter?: { id?: unknown; title?: unknown } }[]): Map<string, string | undefined> {
  const values = new Map<string, Set<string>>();
  for (const document of documents) {
    const keys = canonicalDocumentLinkKeys(document.relativePath);
    if (isValidMemoryDocumentId(document.frontmatter?.id)) keys.push(document.frontmatter.id);
    for (const key of keys) {
      const normalized = normalizeCanonicalLinkLookupKey(key);
      const set = values.get(normalized) ?? new Set<string>();
      set.add(document.relativePath);
      values.set(normalized, set);
    }
  }

  // Exact metadata titles take precedence for literal page references. Keep a
  // separate namespace so legacy filename/ID keys retain their existing rules.
  const titles = new Map<string, typeof documents>();
  for (const document of documents) {
    const title = normalizedDocumentTitle(document.frontmatter?.title);
    if (title) titles.set(title, [...(titles.get(title) ?? []), document]);
  }
  const lookup = new Map<string, string | undefined>();
  for (const [title, matches] of titles) {
    const match = matches[0]!;
    const id = match.frontmatter?.id;
    const uniqueId = isValidMemoryDocumentId(id) && values.get(normalizeCanonicalLinkLookupKey(id))?.size === 1;
    // An ID-less legacy filename reference remains a filename reference.
    if (matches.length === 1 && !uniqueId && normalizedDocumentTitle(path.posix.basename(match.relativePath, ".md")) === title) continue;
    lookup.set(titleKey(title), matches.length === 1 && uniqueId ? match.relativePath : undefined);
  }
  for (const [key, matches] of values.entries()) {
    lookup.set(key, matches.size === 1 ? [...matches][0] : undefined);
  }
  return lookup;
}

export function resolveCanonicalLinkTarget(sourceFile: string, rawTarget: string, kind: MemoryConnectionEdgeKind, lookup: Map<string, string | undefined>): string | undefined {
  if (kind === "wiki-link" && !/[\[\]\x00-\x1f\x7f|#\\/]/.test(rawTarget)) {
    const title = titleKey(normalizedDocumentTitle(rawTarget));
    // An ambiguous/unopenable title must not fall through to another filename.
    if (lookup.has(title)) return lookup.get(title);
  }
  const localTarget = rawTarget.trim().replace(/\\/g, "/");
  if (!isLocalTarget(localTarget)) return undefined;
  const rooted = localTarget.startsWith("/");
  const target = localTarget.replace(/^\/+/, "");
  const sourceDir = posixDirname(sourceFile);
  // Wiki paths are root-based; Markdown may traverse up from the source, but
  // never out of memory. Validate before basename fallback or normalization.
  const rootTarget = kind === "wiki-link" || rooted || sourceDir === "." ? target : `${sourceDir}/${target}`;
  if (!staysWithinRoot(rootTarget)) return undefined;
  // An ambiguous ID must not fall through to a coincidentally named local file.
  const key = normalizeCanonicalLinkLookupKey(target);
  if (isValidMemoryDocumentId(key) && lookup.has(key)) return lookup.get(key);
  const candidates = kind === "wiki-link"
    ? wikiCandidates(target)
    : markdownCandidates(target, rooted ? "." : sourceDir);

  for (const candidate of candidates) {
    const found = lookup.get(normalizeCanonicalLinkLookupKey(candidate));
    if (found) return found;
  }
  return undefined;
}

export function normalizeCanonicalLinkLookupKey(value: string): string {
  return normalizePosix(value).replace(/\.md$/i, "").toLowerCase();
}

export function canonicalDocumentLinkKeys(relativePath: string): string[] {
  const withoutExtension = relativePath.replace(/\.md$/i, "");
  const basename = path.posix.basename(withoutExtension);
  return [relativePath, withoutExtension, basename, `${withoutExtension}.md`];
}

function normalizeWikiTarget(raw: string): string {
  const withoutAlias = raw.split("|")[0] ?? "";
  const withoutHeading = withoutAlias.split("#")[0] ?? "";
  return withoutHeading.trim().replace(/\\/g, "/");
}

function normalizeMarkdownTarget(raw: string): string {
  const value = raw.trim();
  let target = value.startsWith("<") ? value.match(/^<([^>\n]*)>(?:\s|$)/)?.[1] ?? "" : value.split(/\s+/)[0] ?? "";
  if (!isLocalTarget(target)) return "";
  target = target.split("#")[0]?.split("?")[0] ?? "";
  try {
    target = decodeURIComponent(target);
  } catch {
    // Retain literal malformed percent escapes, as for existing inline links.
  }
  target = target.replace(/\\/g, "/");
  return isLocalTarget(target) ? target : "";
}

function normalizeReferenceLabel(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function isLocalTarget(value: string): boolean {
  return Boolean(value) && !value.startsWith("#") && !value.startsWith("//") &&
    !/^[a-z][a-z0-9+.-]*:/i.test(value) && !/[\u0000-\u001f]/.test(value);
}

function staysWithinRoot(value: string): boolean {
  let depth = 0;
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (--depth < 0) return false;
    } else depth++;
  }
  return true;
}

function wikiCandidates(target: string): string[] {
  const normalized = normalizePosix(target);
  const withoutExtension = normalized.replace(/\.md$/i, "");
  return [normalized, withoutExtension, `${withoutExtension}.md`, path.posix.basename(withoutExtension)];
}

function markdownCandidates(target: string, sourceDir: string): string[] {
  const normalized = normalizePosix(target);
  const relative = path.posix.normalize(`${sourceDir === "." ? "" : `${sourceDir}/`}${normalized}`);
  const values = [normalized, relative].filter(staysWithinRoot);
  for (const value of [...values]) {
    if (!/\.md$/i.test(value)) values.push(`${value}.md`);
  }
  return values;
}

function normalizePosix(value: string): string {
  return path.posix.normalize(value.replace(/\\/g, "/")).replace(/^\.\//, "");
}

function posixDirname(value: string): string {
  return path.posix.dirname(value);
}

function titleKey(title: string): string { return "\0title:" + title; }

export interface CanonicalLinkDestination {
  kind: MemoryConnectionEdgeKind;
  /** Normalized target, as `extractCanonicalLinks` would report it. */
  target: string;
  /** Image or `![[embed]]`; never a graph link, but its path can still need rebasing. */
  embed: boolean;
  /** Only for Markdown destinations: the exact destination token, including any fragment. */
  raw?: string;
}

/**
 * Rewrite link destinations in a Markdown body, outside fenced code. The callback
 * returns a replacement destination (wiki: the target before `#`/`|`; Markdown:
 * the destination token) or `undefined` to keep the original bytes. Labels,
 * aliases, headings and titles are preserved. Lightweight like the extractor.
 */
export function rewriteCanonicalLinkDestinations(body: string, rewrite: (link: CanonicalLinkDestination) => string | undefined): string {
  const lines = body.split(/(?<=\n)/);
  let fence: string | null = null;
  let segment = "";
  let output = "";
  const flush = () => { if (segment) output += rewriteSegment(segment, rewrite); segment = ""; };
  for (const line of lines) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      output += line;
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && !line.trim().slice(marker.length).trim()) fence = null;
      continue;
    }
    if (marker) { flush(); fence = marker; output += line; continue; }
    segment += line;
  }
  flush();
  return output;
}

function rewriteSegment(text: string, rewrite: (link: CanonicalLinkDestination) => string | undefined): string {
  // Reference definitions first; their lines contain no other link syntax worth rewriting.
  text = text.replace(/^( {0,3}\[[^\]\n]+\]:[ \t]*)(<[^>\n]*>|[^\s\n]+)/gm, (whole, prefix: string, token: string) => {
    const replaced = rewriteMarkdownToken(token, false, rewrite);
    return replaced === undefined ? whole : prefix + replaced;
  });
  text = text.replace(/(!?)\[\[([^\]\n]+)\]\]/g, (whole, bang: string, destination: string) => {
    const end = [destination.indexOf("|"), destination.indexOf("#")].filter(index => index >= 0).reduce((a, b) => Math.min(a, b), destination.length);
    const target = normalizeWikiTarget(destination);
    if (!target || !isLocalTarget(target)) return whole;
    const replaced = rewrite({ kind: "wiki-link", target, embed: bang === "!" });
    return replaced === undefined ? whole : `${bang}[[${replaced}${destination.slice(end)}]]`;
  });
  return text.replace(/(!?)\[([^\]\n]*)\]\((<[^>\n]*>|[^)\s\n]*)([^)\n]*)\)/g, (whole, bang: string, label: string, token: string, rest: string) => {
    const replaced = rewriteMarkdownToken(token, bang === "!", rewrite);
    return replaced === undefined ? whole : `${bang}[${label}](${replaced}${rest})`;
  });
}

function rewriteMarkdownToken(token: string, embed: boolean, rewrite: (link: CanonicalLinkDestination) => string | undefined): string | undefined {
  const target = normalizeMarkdownTarget(token);
  if (!target) return undefined;
  return rewrite({ kind: "markdown-link", target, embed, raw: token });
}

/** A Markdown destination token for a root-relative or relative path, keeping a fragment. */
export function markdownDestinationToken(pathValue: string, previousRaw?: string): string {
  const unwrapped = previousRaw?.startsWith("<") ? previousRaw.slice(1, -1) : previousRaw ?? "";
  const fragment = /#[^#]*$/.exec(unwrapped.split("?")[0] ?? "")?.[0] ?? "";
  const encoded = /%[0-9a-f]{2}/i.test(unwrapped) ? encodeURI(pathValue) : pathValue;
  const value = encoded + fragment;
  return /[\s()<>]/.test(value) ? `<${value}>` : value;
}
