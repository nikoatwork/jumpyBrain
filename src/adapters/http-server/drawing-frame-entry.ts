// Browser-only entry for the isolated drawing frame. The parent shell owns
// authentication, the live connection and navigation; this frame edits one
// scene, reports changed elements and applies remote ones without remounting.
import { createElement, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { CaptureUpdateAction, Excalidraw, MainMenu, newElementWith, reconcileElements, restoreElements } from "@excalidraw/excalidraw";

type Theme = "light" | "dark";
type Element = { id: string; version: number; versionNonce: number; isDeleted?: boolean; type?: string; fileId?: string | null; [key: string]: unknown };
type BinaryFile = { id: string; mimeType: string; dataURL: string; created?: number };
type Scene = { elements?: Element[]; appState?: Record<string, unknown> | null; files?: Record<string, BinaryFile> };
type Peer = { clientId: string; name: string; pointer?: { x: number; y: number; tool: string } | null; button?: string; selectedElementIds?: string[]; idle?: boolean };
type Session = {
  scene: Scene; theme: Theme; readOnly: boolean;
  /** Elements whose version rose since they were last reported, tombstones included. */
  onElements: (elements: Element[], appState?: { viewBackgroundColor: string }) => void;
  /** Images added locally that the server has not seen. */
  onFiles?: (files: BinaryFile[]) => void;
  onPointer?: (payload: { pointer: { x: number; y: number; tool: string }; button: string; selectedElementIds: string[] }) => void;
};
type Api = {
  getSceneElementsIncludingDeleted(): readonly Element[]; getSceneElements(): readonly Element[]; getAppState(): Record<string, unknown>; getFiles(): Record<string, BinaryFile>;
  updateScene(scene: Record<string, unknown>): void; addFiles(files: BinaryFile[]): void;
};
type View = { session: Session | null; generation: number; theme: Theme; readOnly: boolean; collaborating: boolean; initialData?: Record<string, unknown> };

let view: View = { session: null, generation: 0, theme: "light", readOnly: false, collaborating: false };
let publish: (next: View) => void = (next) => { view = next; };
let api: Api | null = null;
let timer: number | null = null;
// Per element id: the version last reported to the shell, and the version the server holds.
let sent = new Map<string, number>(), acked = new Map<string, number>();
// Remote winners Excalidraw kept out while the local copy was being edited; applied when the gesture ends.
const skipped = new Map<string, Element>();
// The canvas background last sent or received; the one scene setting people share.
let background = "#ffffff";
// A background this frame asked Excalidraw to show and has not seen applied yet: not a local edit.
let paintPending: string | undefined;
const localColor = (api: Api) => {
  const color = api.getAppState().viewBackgroundColor as string | undefined;
  if (color === paintPending) paintPending = undefined;
  return color;
};
/** True when the person picked a color here that has not been reported. */
const unreported = (api: Api) => { const color = localColor(api); return paintPending === undefined && color !== background; };
const sharedFiles = new Set<string>();
let queued: Array<(api: Api) => void> = [];

const versions = (elements: readonly Element[]) => new Map(elements.map((element) => [element.id, element.version]));
function raise(map: Map<string, number>, id: string, version: number) { if ((map.get(id) ?? 0) < version) map.set(id, version); }
function report(): void {
  if (timer !== null) { window.clearTimeout(timer); timer = null; }
  if (!api || !view.session) return;
  if (skipped.size) {
    const state = api.getAppState();
    const editing = new Set(["editingTextElement", "resizingElement", "newElement"].map((key) => (state[key] as { id?: string } | null)?.id));
    const ready = [...skipped.values()].filter((element) => !editing.has(element.id));
    for (const element of ready) skipped.delete(element.id);
    if (ready.length) merge(api, api.getSceneElementsIncludingDeleted(), ready);
  }
  if (view.readOnly) return;
  const changed = api.getSceneElementsIncludingDeleted().filter((element) => element.version > (sent.get(element.id) ?? 0));
  const color = localColor(api);
  const appState = paintPending === undefined && typeof color === "string" && color !== background ? { viewBackgroundColor: color } : undefined;
  if (appState) background = appState.viewBackgroundColor;
  if (changed.length || appState) {
    for (const element of changed) sent.set(element.id, element.version);
    view.session.onElements(changed.map((element) => ({ ...element })), appState);
  }
  shareFiles();
}
/** Image data arrives separately from its element; share each file once it exists locally. */
function shareFiles(): void {
  if (!api || !view.session?.onFiles) return;
  const files = api.getFiles(), fresh: BinaryFile[] = [];
  for (const element of api.getSceneElementsIncludingDeleted()) {
    const id = element.type === "image" && !element.isDeleted ? element.fileId : null;
    if (typeof id !== "string" || sharedFiles.has(id) || !files[id]) continue;
    sharedFiles.add(id);
    const { mimeType, dataURL, created } = files[id];
    fresh.push({ id, mimeType, dataURL, ...(created ? { created } : {}) });
  }
  if (fresh.length) view.session.onFiles(fresh);
}
function changed(): void {
  // Pointer movement and selection also fire; a short throttle keeps strokes live without a frame per event.
  if (timer === null) timer = window.setTimeout(report, 60);
}
function whenReady(run: (api: Api) => void) { if (api) run(api); else queued.push(run); }
/** Merges remote elements with Excalidraw's rule; local undo, selection and viewport stay. */
function merge(api: Api, local: readonly Element[], incoming: Element[]): void {
  // The server keeps deletions slim. Excalidraw restores whole elements, so a deletion takes the
  // local copy's shape, and one for an element never seen here is skipped.
  const own = new Map(local.map((element) => [element.id, element]));
  const remote = incoming.flatMap((element) => {
    if (!element.isDeleted) return [element];
    const mine = own.get(element.id);
    return mine ? [{ ...mine, id: element.id, version: element.version, versionNonce: element.versionNonce, isDeleted: true, index: element.index ?? mine.index }] : [];
  });
  const restored = restoreElements(remote as never, null) as unknown as Element[];
  const next = reconcileElements(local as never, restored as never, api.getAppState() as never) as unknown as Element[];
  api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
  // A remote copy that won must not be reported back as a local change.
  const result = new Map(api.getSceneElementsIncludingDeleted().map((element) => [element.id, element]));
  for (const element of restored) {
    const shown = result.get(element.id);
    if (shown && shown.versionNonce === element.versionNonce) { raise(sent, element.id, shown.version); skipped.delete(element.id); }
    else if (shown && (element.version > shown.version || (element.version === shown.version && element.versionNonce < shown.versionNonce))) skipped.set(element.id, element);
  }
}

function paint(api: Api, appState: Record<string, unknown> | null | undefined): void {
  const color = appState?.viewBackgroundColor;
  if (typeof color !== "string" || (paintPending === undefined && color === api.getAppState().viewBackgroundColor)) return;
  paintPending = color;
  api.updateScene({ appState: { viewBackgroundColor: color }, captureUpdate: CaptureUpdateAction.NEVER });
}

function pointerUpdate(payload: { pointer: { x: number; y: number; tool: string }; button: string }) {
  if (!api || !view.session?.onPointer) return;
  view.session.onPointer({ pointer: payload.pointer, button: payload.button,
    selectedElementIds: Object.keys((api.getAppState().selectedElementIds as Record<string, boolean>) ?? {}) });
}
const uiOptions = { canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: false, export: { saveFileToDisk: true } } };
const noEmbeds = () => false;
function Frame() {
  const [current, setCurrent] = useState(view);
  useEffect(() => { publish = (next) => { view = next; setCurrent(next); }; return () => { publish = (next) => { view = next; }; }; }, []);
  if (!current.session) return null;
  return createElement(Excalidraw as never, {
    key: current.generation,
    initialData: current.initialData,
    excalidrawAPI: (value: Api) => {
      api = value;
      const ready = queued; queued = [];
      window.setTimeout(() => { if (api === value) for (const run of ready) run(value); }, 0);
    },
    onChange: changed,
    onPointerUpdate: pointerUpdate,
    isCollaborating: current.collaborating,
    theme: current.theme,
    viewModeEnabled: current.readOnly,
    langCode: "en",
    autoFocus: true,
    validateEmbeddable: noEmbeds,
    UIOptions: uiOptions,
  } as never, createElement(MainMenu, null,
    createElement(MainMenu.DefaultItems.SaveAsImage),
    createElement(MainMenu.DefaultItems.Export),
    createElement(MainMenu.DefaultItems.ClearCanvas),
    createElement(MainMenu.DefaultItems.ChangeCanvasBackground),
    createElement(MainMenu.DefaultItems.Help)));
}

const root = document.getElementById("root")!;
for (const element of [document.documentElement, document.body, root]) Object.assign(element.style, { height: "100%", margin: "0" });
createRoot(root).render(createElement(Frame));

const drawingHost = {
  /** Mounts a scene; the snapshot's versions, tombstones included, count as already on the server. */
  open(session: Session) {
    api = null; queued = []; sharedFiles.clear(); skipped.clear(); paintPending = undefined;
    if (timer !== null) { window.clearTimeout(timer); timer = null; }
    acked = versions(session.scene.elements ?? []); sent = new Map(acked);
    for (const id of Object.keys(session.scene.files ?? {})) sharedFiles.add(id);
    const scene = session.scene;
    background = typeof scene.appState?.viewBackgroundColor === "string" ? scene.appState.viewBackgroundColor : "#ffffff";
    // Built once per mount: a new object on every render would re-render the editor.
    const initialData = { elements: (scene.elements ?? []).filter((element) => !element.isDeleted), appState: { ...(scene.appState ?? {}), collaborators: new Map() },
      files: scene.files ?? {}, scrollToContent: true };
    publish({ session, generation: view.generation + 1, theme: session.theme, readOnly: session.readOnly, collaborating: false, initialData });
  },
  /** Elements from other people or the server; never a remount. */
  applyRemote(elements: Element[], appState?: Record<string, unknown>) {
    whenReady((api) => {
      if (typeof appState?.viewBackgroundColor === "string") {
        // A color picked here and not yet reported stays, and is sent next.
        const mine = unreported(api);
        background = appState.viewBackgroundColor;
        if (!mine) paint(api, appState);
      }
      if (elements.length) merge(api, api.getSceneElementsIncludingDeleted(), elements);
      for (const element of elements) raise(acked, element.id, element.version);
    });
  },
  /**
   * After a reconnect or server reload: adopt the snapshot, keep local edits the
   * server never acknowledged and report them again, and drop acknowledged
   * elements the server no longer has, so a delete is not resurrected.
   */
  applySnapshot(elements: Element[], appState?: Record<string, unknown>) {
    whenReady((api) => {
      // Winners deferred under the old snapshot may no longer exist.
      skipped.clear();
      // A background changed here and never sent is kept and sent again by report().
      const unsent = unreported(api);
      background = typeof appState?.viewBackgroundColor === "string" ? appState.viewBackgroundColor : "#ffffff";
      if (!unsent) paint(api, { viewBackgroundColor: background });
      const known = new Set(elements.map((element) => element.id));
      const kept = api.getSceneElementsIncludingDeleted().filter((element) => known.has(element.id) || element.version > (acked.get(element.id) ?? 0));
      merge(api, kept, elements);
      acked = versions(elements); sent = new Map(acked);
      report();
    });
  },
  /** Images the server refused: remove the elements showing them, so no file refers to a missing image. */
  dropFiles(ids: string[]) {
    const refused = new Set(ids);
    // Inserting the image again later tries the upload again.
    for (const id of ids) sharedFiles.delete(id);
    whenReady((api) => {
      const elements = api.getSceneElementsIncludingDeleted();
      if (!elements.some((element) => !element.isDeleted && typeof element.fileId === "string" && refused.has(element.fileId))) return;
      api.updateScene({ elements: elements.map((element) => !element.isDeleted && typeof element.fileId === "string" && refused.has(element.fileId)
        ? newElementWith(element as never, { isDeleted: true } as never) as unknown as Element : element), captureUpdate: CaptureUpdateAction.NEVER });
      report();
    });
  },
  acknowledge(elements: Array<{ id: string; version: number }>) { for (const element of elements) raise(acked, element.id, element.version); },
  addFiles(files: BinaryFile[]) {
    for (const file of files) sharedFiles.add(file.id);
    whenReady((api) => api.addFiles(files));
  },
  /** Other people's cursors and selections. */
  setCollaborators(peers: Peer[]) {
    if (view.collaborating !== peers.length > 0) publish({ ...view, collaborating: peers.length > 0 });
    whenReady((api) => api.updateScene({ collaborators: new Map(peers.map((peer) => [peer.clientId, {
      id: peer.clientId, socketId: peer.clientId, username: peer.name, button: peer.button === "down" ? "down" : "up",
      userState: peer.idle ? "idle" : "active", selectedElementIds: Object.fromEntries((peer.selectedElementIds ?? []).map((id) => [id, true])),
      ...(peer.pointer ? { pointer: { x: peer.pointer.x, y: peer.pointer.y, tool: peer.pointer.tool === "laser" ? "laser" : "pointer" } } : {}),
    }])) }));
  },
  // Re-rendering the editor mid-stroke drops the stroke: publish only real changes.
  setTheme(theme: Theme) { if (view.theme !== theme) publish({ ...view, theme }); },
  setReadOnly(readOnly: boolean) { if (view.readOnly === readOnly) return; publish({ ...view, readOnly }); if (!readOnly) changed(); },
  /** Reports pending changes now; returns false while the scene is not ready. */
  flush() { if (!api) return false; report(); return true; },
  /** True while some local element is newer than what the server acknowledged. */
  dirty() { return Boolean(api) && api!.getSceneElementsIncludingDeleted().some((element) => element.version > (acked.get(element.id) ?? 0)); },
  close() { api = null; queued = []; publish({ ...view, session: null, collaborating: false }); },
  /** Read-only view of the visible scene, for diagnostics and browser checks. */
  scene() {
    if (!api) return null;
    const state = api.getAppState();
    return { elements: api.getSceneElements().map(({ id, type, version, x, y }) => ({ id, type, version, x, y })),
      scrollX: state.scrollX, scrollY: state.scrollY, background: state.viewBackgroundColor, tool: (state.activeTool as { type?: string } | undefined)?.type, viewMode: state.viewModeEnabled, collaborators: (state.collaborators as Map<string, unknown> | undefined)?.size ?? 0 };
  },
};
export type DrawingFrameHost = typeof drawingHost;
(window as unknown as { jumpyBrainDrawing: DrawingFrameHost }).jumpyBrainDrawing = drawingHost;
