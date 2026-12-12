const MEMORY_PREFIX = "/memories/all";

export const HTTP_MEMORY_ROUTES = {
  health: "/health",
  status: `${MEMORY_PREFIX}/status`,
  index: `${MEMORY_PREFIX}/index`,
  overview: `${MEMORY_PREFIX}/overview`,
  tree: `${MEMORY_PREFIX}/tree`,
  files: `${MEMORY_PREFIX}/files`,
  fileOperations: `${MEMORY_PREFIX}/files/operations`,
  graphJson: `${MEMORY_PREFIX}/graph.json`,
  search: `${MEMORY_PREFIX}/search`,
  recall: `${MEMORY_PREFIX}/recall`,
  compactRecall: `${MEMORY_PREFIX}/recall/compact`,
  expand: `${MEMORY_PREFIX}/expand`,
  notes: `${MEMORY_PREFIX}/notes`,
  boards: `${MEMORY_PREFIX}/boards`,
  boardsPrefix: `${MEMORY_PREFIX}/boards/`,
  drawings: `${MEMORY_PREFIX}/drawings`,
  drawingsPrefix: `${MEMORY_PREFIX}/drawings/`,
  attention: `${MEMORY_PREFIX}/attention`,
  recent: `${MEMORY_PREFIX}/recent`,
  resolveTitle: `${MEMORY_PREFIX}/resolve-title`,
  ensureTitle: `${MEMORY_PREFIX}/ensure-title`,
  wrapups: `${MEMORY_PREFIX}/wrapups`,
  dreamSources: `${MEMORY_PREFIX}/dream/sources/check`,
  dreamWindow: `${MEMORY_PREFIX}/dream/window`,
  documentsPrefix: `${MEMORY_PREFIX}/documents/`,
} as const;

export function memoryDocumentPath(id: string): string {
  return `${HTTP_MEMORY_ROUTES.documentsPrefix}${encodeURIComponent(id)}`;
}

export function decodeMemoryDocumentPath(pathname: string): string | Error {
  if (!pathname.startsWith(HTTP_MEMORY_ROUTES.documentsPrefix)) return new Error("Invalid memory document route. Use /memories/all/documents/:id.");
  const raw = pathname.slice(HTTP_MEMORY_ROUTES.documentsPrefix.length);
  if (!raw || raw.includes("/")) return new Error("Invalid memory document route. Use /memories/all/documents/:id.");
  try {
    return decodeURIComponent(raw);
  } catch {
    return new Error("Invalid memory document id encoding.");
  }
}

export function memoryDrawingPath(name: string): string {
  return `${HTTP_MEMORY_ROUTES.drawingsPrefix}${encodeURIComponent(name)}`;
}

export function isMemoryRoute(pathname: string): boolean {
  return pathname.startsWith(MEMORY_PREFIX);
}
