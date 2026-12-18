import { canonicalDocumentTitleKeys } from "../../core/canonical/markdown-store.js";
import { deriveDocumentTitle, distinctDocumentTitle, isUsableDocumentTitle } from "../../core/document-title.js";

/**
 * The title a new document is written with. A given title is kept as is. Without
 * one, the title is derived from the body and made distinct from every title in
 * the brain, so a derived title never joins (or same-title merges into) another page.
 */
export async function resolveDraftTitle(root: string, given: unknown, body: string, type: string, now: string): Promise<{ title: string; derived: boolean }> {
  if (isUsableDocumentTitle(given)) return { title: given.trim(), derived: false };
  const { title } = deriveDocumentTitle(body, { type, date: now });
  return { title: distinctDocumentTitle(title, await canonicalDocumentTitleKeys(root)), derived: true };
}
