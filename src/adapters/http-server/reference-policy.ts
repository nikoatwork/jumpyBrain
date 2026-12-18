// Shared exact-title eligibility. A title several pages share is still a valid
// reference: opening it offers to merge those pages (see page-merge-dialog.ts).
import { isValidMemoryDocumentId } from "../../core/document-id-format.js";
export interface ReferenceCandidate { documentId?: string | null; referenceTitle?: string | null }
export type ReferenceProblem = "unsafe_title" | "missing_id";
export function safeReferenceTitle(title: unknown): title is string {
  return typeof title === "string" && Boolean(title) && title === title.trim() && !/[\[\]\x00-\x1f\x7f|#\\/]/.test(title);
}
export function referenceEligibility(result: ReferenceCandidate, _visible: readonly ReferenceCandidate[] = []): ReferenceProblem | null {
  const title = result.referenceTitle;
  if (!safeReferenceTitle(title)) return "unsafe_title";
  if (!isValidMemoryDocumentId(result.documentId)) return "missing_id";
  return null;
}
