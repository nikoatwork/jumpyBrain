import { ATTRIBUTION_KEYS, stampMemoryActor } from "./contribution.js";
import { exactMarkdownBody, parseFrontmatter } from "./frontmatter.js";
import type { Frontmatter, FrontmatterValue, MemoryActor } from "../types.js";

export const PROTECTED_MEMORY_DOCUMENT_FRONTMATTER_KEYS = [
  "creator_kind", "creator_id", "creator_name",
  "id",
  "type",
  "created_at",
  "source",
  "confidence",
  "review",
  "session_id",
  "sessionId",
  "recall_topic",
  "topic",
] as const;

export interface MergeMemoryDocumentUpdateOptions {
  updatedAt?: string;
  actor?: MemoryActor;
}

export interface MergeMemoryDocumentUpdateResult {
  content: string;
  updatedAt: string;
  frontmatter: Frontmatter;
}

export function mergeMemoryDocumentUpdate(
  existingContent: string,
  submittedContent: string,
  options: MergeMemoryDocumentUpdateOptions = {},
): MergeMemoryDocumentUpdateResult {
  const updatedAt = options.updatedAt ?? new Date().toISOString();
  const existing = parseFrontmatter(existingContent);
  const submitted = parseFrontmatter(submittedContent);

  // A submission without a frontmatter block is a body edit (for example
  // `show --json | jq .body`): it keeps every editable metadata key.
  const bodyOnly = exactMarkdownBody(submittedContent) === submittedContent;
  const merged = new Map<string, FrontmatterValue>();
  for (const [key, value] of Object.entries(bodyOnly ? existing.frontmatter : submitted.frontmatter)) {
    if (!(ATTRIBUTION_KEYS as readonly string[]).includes(key)) merged.set(key, value);
  }
  // A title is never dropped by an update: an omitted, blank or non-text title
  // keeps the existing one. Renaming needs an explicit non-blank title.
  if (!usableTitle(merged.get("title")) && usableTitle(existing.frontmatter.title)) {
    merged.set("title", existing.frontmatter.title!);
  }

  for (const key of PROTECTED_MEMORY_DOCUMENT_FRONTMATTER_KEYS) {
    if (Object.hasOwn(existing.frontmatter, key)) {
      merged.set(key, existing.frontmatter[key]!);
    }
  }
  // Body-only edits retain evidence dates and existing dream markers. These are
  // editable metadata: an explicitly submitted value still replaces the old one.
  for (const key of ["dream", "date", "attention_at", "attention_settled_hash"]) {
    if (!merged.has(key) && Object.hasOwn(existing.frontmatter, key)) {
      merged.set(key, existing.frontmatter[key]!);
    }
  }
  // A saved content change asks for attention again. A deliberately submitted
  // snooze still wins; unchanged saves/metadata-only settlement do not wake notes.
  if (existing.frontmatter.attention_at === null && merged.get("attention_at") === null
    && (existing.body !== submitted.body || existing.frontmatter.title !== merged.get("title"))) {
    merged.delete("attention_at");
    merged.delete("attention_settled_hash");
  }
  merged.set("updated_at", updatedAt);

  const content = stampMemoryActor(renderMergedMarkdownDocument([...merged.entries()], submitted.body, submitted.lineEnding), options.actor);
  const frontmatter = parseFrontmatter(content).frontmatter;
  return {
    content,
    updatedAt,
    frontmatter,
  };
}

function usableTitle(value: FrontmatterValue | undefined): boolean {
  return typeof value === "string" && value.trim() !== "";
}

function renderMergedMarkdownDocument(frontmatter: [string, FrontmatterValue][], body: string, lineEnding: string): string {
  const lines = [
    "---",
    ...frontmatter.map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
    "---",
  ];
  return `${lines.join(lineEnding)}${lineEnding}${body}`;
}
