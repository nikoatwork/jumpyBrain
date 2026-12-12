import type { CANONICAL_MEMORY_BUCKETS } from "../canonical/markdown-store.js";
import type { DreamLimits, Frontmatter, MemoryNoteType } from "../../types.js";

export const DEFAULT_DREAM_LIMITS: DreamLimits = { maxFiles: 10, bytesPerFile: 16 * 1024, maxTotalBytes: 128 * 1024 };
export const HARD_DREAM_CAPS: DreamLimits = { maxFiles: 30, bytesPerFile: 64 * 1024, maxTotalBytes: 512 * 1024 };

export class DreamPolicyError extends Error {
  constructor(readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = "DreamPolicyError";
  }
}

const VALID_BUCKET_TYPES = {
  notes: "note",
  sessions: "session",
  findings: "finding",
  decisions: "decision",
  preferences: "preference",
  pages: "page",
} as const satisfies Record<(typeof CANONICAL_MEMORY_BUCKETS)[number], MemoryNoteType>;

const VALID_TYPES = new Set<MemoryNoteType>(["note", "session", "finding", "decision", "preference", "page"]);

export function memoryTypeForDreamPath(relativePath: string, frontmatter: Frontmatter): MemoryNoteType {
  if (typeof frontmatter.type === "string" && VALID_TYPES.has(frontmatter.type as MemoryNoteType)) return frontmatter.type as MemoryNoteType;
  const bucket = relativePath.split("/")[0] as keyof typeof VALID_BUCKET_TYPES | undefined;
  return bucket && Object.hasOwn(VALID_BUCKET_TYPES, bucket) ? VALID_BUCKET_TYPES[bucket] : "note";
}

export * from "./window.js";
