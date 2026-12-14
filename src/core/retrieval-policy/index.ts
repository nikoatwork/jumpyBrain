import type { IndexedDocument, RetrievalDepth } from "../../types.js";

export { namedSubjectFor, matchesNamedSubject } from "./named-subject.js";

export const RETRIEVAL_DEPTHS = ["shallow", "normal", "deep"] as const satisfies readonly RetrievalDepth[];

export interface DepthPolicyDecision {
  depth: RetrievalDepth;
  bucket: string;
  boost: number;
}

export function normalizeRetrievalDepth(value: string | undefined): RetrievalDepth {
  if (!value) return "normal";
  if (isRetrievalDepth(value)) return value;
  throw new Error(`Invalid --depth '${value}'. Use one of: ${RETRIEVAL_DEPTHS.join(", ")}.`);
}

export function isRetrievalDepth(value: string): value is RetrievalDepth {
  return (RETRIEVAL_DEPTHS as readonly string[]).includes(value);
}

export function depthPolicyFor(document: IndexedDocument, depth: RetrievalDepth): DepthPolicyDecision {
  const bucket = documentBucket(document);
  return { depth, bucket, boost: depthBoost(bucket, depth) };
}

function depthBoost(bucket: string, depth: RetrievalDepth): number {
  if (depth === "shallow") {
    if (bucket === "page") return 0.8;
    if (bucket === "decision") return 0.45;
    if (bucket === "preference") return 0.25;
    if (bucket === "finding") return 0.22;
    if (bucket === "session") return -0.35;
    return -0.08;
  }

  if (depth === "deep") {
    if (bucket === "session") return 0.04;
    if (bucket === "page") return 0.02;
    return 0;
  }

  // The default depth is type-neutral: weighting buckets at `normal` cost
  // evidence in the 2026-12-04 simplification ablation (+4/-0 complete cases).
  return 0;
}

function documentBucket(document: IndexedDocument): string {
  const type = String(document.frontmatter.type ?? "").toLowerCase();
  if (type) return type;

  const path = document.relativePath.toLowerCase();
  const firstSegment = path.split("/")[0] ?? "";
  if (firstSegment === "pages") return "page";
  if (firstSegment === "decisions") return "decision";
  if (firstSegment === "preferences") return "preference";
  if (firstSegment === "findings") return "finding";
  if (firstSegment === "sessions") return "session";
  if (firstSegment === "notes") return "note";
  return firstSegment || "unknown";
}

/** Explicit evidence/detail requests (sources, dates, quotes, file names). */
export function isSourceFocusedQuery(query: string): boolean {
  return /\b(?:source|sources|raw|original|verbatim|exact|quote|quoted|historical|history|journal|journals|session|sessions)\b|\b(?:19|20)\d{2}\b|["“][^"”]+["”]|\b[\w./-]+\.md\b/i.test(query);
}
