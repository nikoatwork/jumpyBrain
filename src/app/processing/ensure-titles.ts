import { readFile } from "node:fs/promises";
import path from "node:path";
import { hashMemoryDocumentContent, listCanonicalMemoryMarkdownFiles, normalizeRelative } from "../../core/canonical/markdown-store.js";
import { deriveDocumentTitle, distinctDocumentTitle, isUsableDocumentTitle, normalizedDocumentTitle, titleFromSlug, writerFileNameSlug } from "../../core/document-title.js";
import { exactMarkdownBody, markdownFrontmatterPrefix, parseFrontmatter } from "../../core/frontmatter.js";
import { slug } from "../../core/writing/markdown-file.js";
import { isValidMemoryDocumentId } from "../../core/writing/metadata.js";
import type { ProcessMemoryResult, ProcessingTitleRepair } from "../../types.js";
import { updateMemoryDocument } from "../local-memory/index.js";

/**
 * Give canonical documents that have frontmatter but no title a title. Preview
 * by default; `apply` writes each through the hash-checked document update, so a
 * file changed since the scan is refused, never overwritten.
 *
 * Title choice: a jumpyBrain writer file name (`YYYY-MM-DD-<slug>.md`) still
 * encodes the title the file was created with, which an update may have dropped.
 * When the body's own derived title has that slug it wins (exact case and
 * punctuation); otherwise the file name gives a sentence-case title. Other
 * files use the normal derivation: opening heading, first words, dated fallback.
 * Every proposed title is distinct from every other title in the brain.
 */
export async function ensureMemoryTitles(root: string, options: { apply: boolean }): Promise<ProcessMemoryResult> {
  const files = await listCanonicalMemoryMarkdownFiles(root);
  const taken = new Set<string>();
  const missing: { file: string; content: string; id: unknown; type: unknown; createdAt: unknown }[] = [];
  for (const absolute of files) {
    const content = await readFile(absolute, "utf8");
    const { frontmatter } = parseFrontmatter(content);
    const key = normalizedDocumentTitle(frontmatter.title);
    if (key) taken.add(key);
    // Files without frontmatter are plain Markdown (imports, hand-made files): not managed metadata.
    if (isUsableDocumentTitle(frontmatter.title) || !markdownFrontmatterPrefix(content)) continue;
    missing.push({ file: normalizeRelative(root, absolute), content, id: frontmatter.id, type: frontmatter.type, createdAt: frontmatter.created_at });
  }

  const titles: ProcessingTitleRepair[] = [];
  const skipped: string[] = [];
  for (const entry of missing.sort((a, b) => a.file.localeCompare(b.file))) {
    if (!isValidMemoryDocumentId(entry.id)) { skipped.push(`${entry.file}: skipped, no valid id (run process --mode ensure-ids --apply first)`); continue; }
    // A document update re-renders frontmatter one key per line; never reshape
    // hand-written YAML (block lists, comments) to add a title.
    if (!oneLineFrontmatter(entry.content)) { skipped.push(`${entry.file}: skipped, its frontmatter has multi-line YAML; add a title by hand`); continue; }
    const proposal = proposeTitle(entry.file, exactMarkdownBody(entry.content), typeof entry.type === "string" ? entry.type : "note", typeof entry.createdAt === "string" ? entry.createdAt : undefined);
    const title = distinctDocumentTitle(proposal.title, taken);
    taken.add(normalizedDocumentTitle(title));
    titles.push({ file: entry.file, id: entry.id, title, source: proposal.source, contentHash: hashMemoryDocumentContent(entry.content) });
  }

  const modified: string[] = [];
  if (options.apply) {
    for (const repair of titles) {
      const entry = missing.find(item => item.file === repair.file)!;
      await updateMemoryDocument(root, repair.id, withTitle(entry.content, repair.title), { ifMatch: repair.contentHash, actor: { kind: "agent", name: "jumpyBrain processing" } });
      modified.push(repair.file);
    }
  }

  return {
    root,
    mode: "ensure-titles",
    applied: options.apply,
    files: options.apply ? modified : titles.map(item => item.file),
    modifiedCount: modified.length,
    titles,
    summary: [
      ...titles.map(item => `${item.file}: "${item.title}" (from ${item.source === "file-name" ? "file name" : item.source})`),
      ...skipped,
      titles.length === 0 ? "Every document with frontmatter has a title." : options.apply
        ? `Titled ${modified.length} document(s). Rename any of them in the app or with show and update.`
        : `Preview only: ${titles.length} document(s) would get a title. Re-run with --apply to write them.`,
    ],
  };
}

function proposeTitle(file: string, body: string, type: string, createdAt: string | undefined): { title: string; source: ProcessingTitleRepair["source"] } {
  const derived = deriveDocumentTitle(body, { type, date: createdAt });
  const fileSlug = writerFileNameSlug(path.posix.basename(file));
  if (!fileSlug || (derived.source !== "fallback" && slug(derived.title, "") === fileSlug)) return derived;
  return { title: titleFromSlug(fileSlug), source: "file-name" };
}

function oneLineFrontmatter(content: string): boolean {
  const lines = markdownFrontmatterPrefix(content).split(/\r?\n/).slice(1).filter(line => line.trim() !== "");
  return lines.slice(0, -1).every(line => /^[A-Za-z0-9_-]+:\s*\S/.test(line));
}

/** The same frontmatter with `title` added after `type` (or last); the body is untouched. */
function withTitle(content: string, title: string): string {
  const prefix = markdownFrontmatterPrefix(content);
  const eol = prefix.includes("\r\n") ? "\r\n" : "\n";
  const lines = (prefix.endsWith(eol) ? prefix.slice(0, -eol.length) : prefix).split(eol);
  const closing = lines.length - 1;
  const typeLine = lines.findIndex((line, index) => index > 0 && index < closing && /^type:/.test(line));
  lines.splice(typeLine === -1 ? closing : typeLine + 1, 0, `title: ${JSON.stringify(title)}`);
  return lines.join(eol) + eol + content.slice(prefix.length);
}
