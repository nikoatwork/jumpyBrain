// Browser-safe persistence and Markdown codec. Transport, clocks and selection belong to the host.
import type { SearchRecognitionMetadata } from "../../types.js";
export interface DocumentPayload { id?: string; content?: string; contentHash?: string; title?: string; file?: string; recognition?: SearchRecognitionMetadata }
// Title metadata is separate from the raw Markdown body; renaming never rewrites links or headings.
export function withEditableTitle(prefix: string, title: string, newline: string) {
  if (!title.trim() || /[\x00-\x1f\x7f]/.test(title)) {
    const error = new Error("Enter a non-empty page name without control characters.");
    Object.assign(error, { code: "invalid_title" });
    throw error;
  }
  const lines = prefix.replace(/\r\n/g, "\n").split("\n");
  if (!prefix) return ["---", "title: " + JSON.stringify(title), "---", ""].join(newline);
  // Canonical frontmatter uses one value per line. Remove all title entries, then add one.
  const filtered = lines.filter((line) => !/^title\s*:/.test(line));
  filtered.splice(1, 0, "title: " + JSON.stringify(title));
  return filtered.join(newline);
}

export function splitEditableDocument(content: string) {
  const exact = String(content || "");
  const newline = exact.includes("\r\n") ? "\r\n" : "\n";
  const frontmatter = exact.match(/^---(?:\r\n|\n)[\s\S]*?(?:\r\n|\n)---(?:(?:\r\n|\n)|$)/);
  const frontmatterPrefix = frontmatter ? frontmatter[0] : "";
  const rawBody = exact.slice(frontmatterPrefix.length);
  return {
    frontmatterPrefix,
    body: rawBody.replace(/\r\n/g, "\n"),
    newline,
    trailingNewline: /(?:\r\n|\n)$/.test(rawBody),
  };
}

export function composeEditableDocument(frontmatterPrefix: string, body: string, newline: string) {
  const normalizedBody = String(body || "").replace(/\r\n/g, "\n");
  return String(frontmatterPrefix || "") + (newline === "\r\n" ? normalizedBody.replace(/\n/g, "\r\n") : normalizedBody);
}
