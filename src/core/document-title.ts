/** Shared exact-title policy for canonical renames, references and graph lookup. */
export function normalizedDocumentTitle(value: unknown): string {
  return typeof value === "string" ? value.normalize("NFKC").trim().toLowerCase().normalize("NFC") : "";
}

/** True for a frontmatter title that names the document (non-blank text). */
export function isUsableDocumentTitle(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Longest derived title, in characters; cut at a word boundary. */
export const DERIVED_TITLE_MAX_LENGTH = 60;
const DERIVED_TITLE_MAX_WORDS = 8;
const SCANNED_LINES = 40;

export type DerivedTitleSource = "heading" | "text" | "fallback";

/**
 * A title for a document written without one. The body's opening heading,
 * else the first words of its opening text, else `Untitled <type> <date>`.
 * Output is a safe literal reference title: no `[ ] | # \ /` or control
 * characters, collapsed spaces, at most 60 characters, no trailing punctuation.
 */
export function deriveDocumentTitle(body: string, options: { type?: string; date?: string } = {}): { title: string; source: DerivedTitleSource } {
  let fenced = false;
  let scanned = 0;
  for (const raw of body.split(/\r?\n/)) {
    if (scanned++ >= SCANNED_LINES) break;
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced || !line || /^([-*_])(\s*\1){2,}$/.test(line) || /^<!--/.test(line) || /^\|/.test(line)) continue;
    const heading = /^#{1,6}\s+(.*?)(\s+#+)?$/.exec(line);
    const text = cleanInline(heading ? heading[1]! : line.replace(/^>\s*/, "").replace(/^([-*+]|\d+[.)])\s+/, "").replace(/^\[[ xX]\]\s+/, ""));
    const title = heading ? boundedTitle(text) : boundedTitle(firstWords(text));
    if (title) return { title, source: heading ? "heading" : "text" };
  }
  const date = /^\d{4}-\d{2}-\d{2}/.exec(options.date ?? "")?.[0] ?? new Date().toISOString().slice(0, 10);
  return { title: `Untitled ${options.type?.trim() || "note"} ${date}`, source: "fallback" };
}

/** `title`, else `title (2)`, `title (3)`… whichever no other document holds (normalized). */
export function distinctDocumentTitle(title: string, taken: ReadonlySet<string>): string {
  if (!taken.has(normalizedDocumentTitle(title))) return title;
  for (let n = 2; ; n += 1) {
    const candidate = `${title} (${n})`;
    if (!taken.has(normalizedDocumentTitle(candidate))) return candidate;
  }
}

/**
 * The title slug a jumpyBrain writer encoded in a file name: `YYYY-MM-DD-<slug>.md`,
 * optionally with the hosted `-<8 hex>` or a collision `-<ms>-<n>` suffix.
 * Undefined for other names and generic slugs.
 */
export function writerFileNameSlug(fileName: string): string | undefined {
  const match = /^\d{4}-\d{2}-\d{2}-([a-z0-9._]+(?:-[a-z0-9._]+)*?)(?:-[0-9a-f]{8}|-\d{13}-\d+)?\.md$/.exec(fileName);
  const slug = match?.[1];
  return !slug || /^(untitled|untitled-memory|session-wrapup)$/.test(slug) ? undefined : slug;
}

/**
 * A readable sentence-case title from a writer slug (`habit-log` → `Habit log`);
 * lossy. Dashes between digits stay, so dates and ranges survive (`2026-09-30`).
 */
export function titleFromSlug(slug: string): string {
  const text = slug.replace(/_+/g, " ").replace(/(?<!\d)-+|-+(?!\d)/g, " ").trim();
  return boundedTitle(text.charAt(0).toUpperCase() + text.slice(1));
}

function cleanInline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/\[\[([^\]]*)\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|\s)[*_]+|[*_]+(?=\s|$|[.,;:!?])/g, "$1");
}

function firstWords(text: string): string {
  // Stop at the end of the first sentence when it comes early.
  const sentence = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
  return sentence.split(/\s+/).filter(Boolean).slice(0, DERIVED_TITLE_MAX_WORDS).join(" ");
}

function boundedTitle(text: string): string {
  let title = text.normalize("NFC").replace(/[\[\]|#\\/\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
  if (title.length > DERIVED_TITLE_MAX_LENGTH) {
    const cut = title.slice(0, DERIVED_TITLE_MAX_LENGTH + 1);
    const space = cut.lastIndexOf(" ");
    title = space > DERIVED_TITLE_MAX_LENGTH / 2 ? cut.slice(0, space) : cut.slice(0, DERIVED_TITLE_MAX_LENGTH);
  }
  return title.replace(/^[\s.,;:!?…\-–—]+/, "").replace(/[\s.,;:!?…\-–—(]+$/, "").trim();
}
