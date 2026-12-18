import { listSameTitlePageGroups, mergeSameTitlePages, type PageMergeOptions, type PageMergeResult } from "../page-merge/index.js";
import { markRemoteIndexStale } from "./state.js";

/**
 * Same-title merge against the editor root (never retrieval `indexRoot`). The host
 * serializes it with its other canonical writes and supplies the live-session hook.
 * Packets carry only root-relative paths. A confirmed merge survives a failed
 * index-state update: the canonical result is returned with `indexing.status: failed`.
 */
export async function mergeServerMemoryPages(options: { root: string } & PageMergeOptions): Promise<PageMergeResult> {
  const { root, ...merge } = options;
  const result = await mergeSameTitlePages(root, merge);
  if (result.status !== "merged") return result;
  try { await markRemoteIndexStale(root); return result; }
  catch { return { ...result, indexing: { status: "failed" } }; }
}

export function listServerMemorySameTitleGroups(options: { root: string }) {
  return listSameTitlePageGroups(options.root);
}
