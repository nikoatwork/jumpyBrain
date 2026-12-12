import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { isDreamDocument } from "../../core/retrieval-policy/index.js";
import { assertCompatibleMemoryRoot } from "../../core/memory-root/index.js";
import { hashMemoryDocumentContent, listCanonicalMemoryMarkdownFiles, normalizeRelative, parseFrontmatter, resolveMemoryRoot } from "../../core/canonical/markdown-store.js";
import {
  boundedDreamFrontmatter,
  boundDreamWindowWarnings,
  dreamWindowDateConfidence,
  compareDreamWindowFiles,
  DREAM_WINDOW_INSTRUCTIONS,
  DREAM_WINDOW_WARNINGS,
  resolveDreamWindow,
  selectDreamEvidenceDate,
  truncateDreamWindowContent,
  memoryTypeForDreamPath,
} from "../../core/dream/index.js";
import type {
  DreamWindow,
  DreamWindowDiagnostics,
  DreamWindowFileContext,
  DreamWindowRequest,
  MemoryDocumentTargetKind,
  MemoryDocumentTargetMetadata,
} from "../../types.js";

export interface DreamWorkflowConfig {
  target: MemoryDocumentTargetKind;
  rootLabel: string | ((root: string) => string);
  memory?: "all";
}

const LOCAL_DREAM_WORKFLOW: DreamWorkflowConfig = {
  target: "local",
  rootLabel: (root) => root,
};

export const REMOTE_DREAM_WORKFLOW: DreamWorkflowConfig = {
  target: "remote",
  rootLabel: "remote:all",
  memory: "all",
};

/** Read-only, stateless source context. Deliberately never reads legacy dream state. */
export async function getDreamWindow(options: {
  root: string;
  request?: DreamWindowRequest;
  config?: DreamWorkflowConfig;
  now?: Date;
}): Promise<DreamWindow> {
  const config = options.config ?? LOCAL_DREAM_WORKFLOW;
  const resolved = resolveDreamWindow(options.request, options.now);
  const { window, offset, limits } = resolved;
  const root = await compatibleRoot(options.root);
  const target = targetMetadata(config, root);
  const warnings: string[] = [];
  const diagnostics: DreamWindowDiagnostics = {
    scannedFiles: 0, unreadableFiles: 0, fallbackFiles: 0, outsideWindowFallbackFiles: 0,
    dateDiagnosticFiles: 0, outsideWindowDateDiagnosticFiles: 0, omittedFiles: 0,
    truncatedFiles: 0, metadataOmittedFiles: 0, omittedWarnings: 0, truncatedWarnings: 0,
  };
  const candidates: Array<Omit<DreamWindowFileContext, "content" | "returnedBytes" | "truncated"> & { absolutePath: string; dateWarnings: string[] }> = [];
  for (const absolutePath of (await listCanonicalMemoryMarkdownFiles(root)).sort()) {
    const file = normalizeRelative(root, absolutePath);
    let bytes: Buffer;
    let mtimeMs: number;
    try {
      mtimeMs = (await stat(absolutePath)).mtimeMs;
      bytes = await readFile(absolutePath);
    } catch {
      diagnostics.unreadableFiles += 1;
      continue;
    }
    const { frontmatter } = parseFrontmatter(bytes.toString("utf8"));
    if (isDreamDocument({ frontmatter })) continue;
    diagnostics.scannedFiles += 1;
    const evidence = selectDreamEvidenceDate({ file, frontmatter, mtimeMs, dateBasis: window.dateBasis });
    const dateConfidence = dreamWindowDateConfidence(evidence.dateBasis);
    const outsideWindow = evidence.date < window.from || evidence.date > window.to;
    if (dateConfidence === "fallback") {
      diagnostics.fallbackFiles += 1;
      if (outsideWindow) diagnostics.outsideWindowFallbackFiles += 1;
    }
    if (evidence.warnings.length) {
      diagnostics.dateDiagnosticFiles += 1;
      if (outsideWindow) diagnostics.outsideWindowDateDiagnosticFiles += 1;
    }
    if (outsideWindow) continue;
    candidates.push({
      absolutePath,
      root: target.root,
      ...(typeof frontmatter.id === "string" && frontmatter.id.trim() ? { id: frontmatter.id } : {}),
      file,
      type: memoryTypeForDreamPath(file, frontmatter),
      title: typeof frontmatter.title === "string" ? frontmatter.title : "",
      frontmatter,
      contentHash: hashMemoryDocumentContent(bytes),
      byteLength: bytes.byteLength,
      date: evidence.date,
      dateBasis: evidence.dateBasis,
      dateConfidence,
      dateWarnings: evidence.warnings,
      mtime: new Date(mtimeMs).toISOString(),
    });
  }
  candidates.sort(compareDreamWindowFiles);
  const files: DreamWindowFileContext[] = [];
  let remainingBytes = limits.maxTotalBytes;
  let nextOffset = offset;
  for (const candidate of candidates.slice(offset, offset + limits.maxFiles)) {
    if (remainingBytes <= 0) break;
    nextOffset += 1;
    const { absolutePath, dateWarnings, ...metadata } = candidate;
    let bytes: Buffer;
    try {
      bytes = await readFile(absolutePath);
    } catch {
      diagnostics.omittedFiles += 1;
      continue;
    }
    if (hashMemoryDocumentContent(bytes) !== metadata.contentHash) {
      diagnostics.omittedFiles += 1;
      continue;
    }
    const totalBudgetIsLimiting = remainingBytes <= limits.bytesPerFile;
    const prefix = truncateDreamWindowContent(bytes, Math.min(limits.bytesPerFile, remainingBytes));
    remainingBytes -= prefix.byteLength;
    const truncated = prefix.byteLength < bytes.byteLength;
    if (truncated) {
      diagnostics.truncatedFiles += 1;
      warnings.push(`${metadata.file}: content truncated to ${prefix.byteLength} of ${bytes.byteLength} bytes; read the full source before editing or claiming review.`);
    }
    warnings.push(...dateWarnings);
    if (!metadata.id) warnings.push(`${metadata.file}: missing document ID; returned with path provenance only. No ID was assigned.`);
    const bounded = boundedDreamFrontmatter(metadata.frontmatter);
    const id = metadata.id && Buffer.byteLength(metadata.id, "utf8") <= 512 ? metadata.id : undefined;
    const title = Buffer.byteLength(metadata.title, "utf8") <= 1024 ? metadata.title : "";
    if (bounded.omitted || id !== metadata.id || title !== metadata.title) {
      diagnostics.metadataOmittedFiles += 1;
      warnings.push(`${metadata.file}: oversized packet metadata omitted; read full canonical content for complete frontmatter.`);
    }
    files.push({ ...metadata, id, title, frontmatter: bounded.frontmatter, content: prefix.toString("utf8"), returnedBytes: prefix.byteLength, truncated });
    // A UTF-8 boundary can leave 1–3 unusable bytes; do not spend those on an almost-empty next context.
    if (truncated && totalBudgetIsLimiting) break;
  }
  const hasMore = nextOffset < candidates.length;
  // Reserve priority for packet omissions, then selected-file issues. Never publish paths for unreturned files.
  const packetWarnings: string[] = [];
  if (diagnostics.truncatedFiles) packetWarnings.push(`${diagnostics.truncatedFiles} returned file(s) have truncated content; pagination does not retrieve their omitted bytes. Read full sources before claiming review.`);
  if (diagnostics.metadataOmittedFiles) packetWarnings.push(`${diagnostics.metadataOmittedFiles} returned file(s) have omitted packet metadata.`);
  if (diagnostics.omittedFiles) packetWarnings.push(`${diagnostics.omittedFiles} matching file(s) changed or became unreadable during hydration and were omitted; repeat this window. Pagination has already passed them.`);
  if (hasMore) packetWarnings.push(`Packet limits left ${candidates.length - nextOffset} matching file(s) unread after this page; continue with offset ${nextOffset} and resolved anchor ${window.to}.`);
  if (offset > candidates.length) packetWarnings.push(`offset ${offset} is beyond the ${candidates.length} matching file(s); returning an empty packet.`);
  const scanWarnings: string[] = [];
  if (diagnostics.unreadableFiles) scanWarnings.push(`${diagnostics.unreadableFiles} canonical file(s) could not be read; scan counts exclude them and may be incomplete.`);
  if (diagnostics.dateDiagnosticFiles) scanWarnings.push(`Root scan: ${diagnostics.dateDiagnosticFiles} primary file(s) have date diagnostics, ${diagnostics.outsideWindowDateDiagnosticFiles} outside this window. Creation/mtime fallback: ${diagnostics.fallbackFiles} file(s), ${diagnostics.outsideWindowFallbackFiles} outside this window. Counts are not proof of review or historical dates; unselected paths are withheld.`);
  const boundedWarnings = boundDreamWindowWarnings([
    ...packetWarnings, ...DREAM_WINDOW_WARNINGS, ...resolved.warnings, ...warnings, ...scanWarnings,
  ]);
  diagnostics.omittedWarnings = boundedWarnings.omittedWarnings;
  diagnostics.truncatedWarnings = boundedWarnings.truncatedWarnings;
  return {
    ...target, window, files, hasMore,
    ...(hasMore ? { nextOffset } : {}),
    offset, totalFiles: candidates.length, limits, diagnostics, warnings: boundedWarnings.warnings,
    instructions: [...DREAM_WINDOW_INSTRUCTIONS],
  };
}

function targetMetadata(config: DreamWorkflowConfig, root: string): MemoryDocumentTargetMetadata {
  return {
    root: rootLabel(config, root),
    target: config.target,
    ...(config.memory ? { memory: config.memory } : {}),
  };
}

function rootLabel(config: DreamWorkflowConfig, root: string): string {
  return typeof config.rootLabel === "function" ? config.rootLabel(root) : config.rootLabel;
}

async function compatibleRoot(rootArg: string): Promise<string> {
  const root = await resolveMemoryRoot(rootArg);
  await assertCompatibleMemoryRoot(root);
  return root;
}
