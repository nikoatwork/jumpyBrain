// Browser-safe persistence and Markdown codec. Transport, clocks and selection belong to the host.
import type { SearchRecognitionMetadata } from "../../types.js";
export interface DocumentPayload { id?: string; content?: string; contentHash?: string; title?: string; file?: string; recognition?: SearchRecognitionMetadata }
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
