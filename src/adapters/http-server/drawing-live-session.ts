// One open drawing over the shared /ws connection. The shell owns this session;
// the isolated Excalidraw frame owns elements and reconciliation. Changed
// elements are coalesced by id and sent one batch at a time; nothing is stored
// locally, so a hosted drawing is online-only.
import { createCollaborationClient, reportLiveOutcome, CollaborationError, type CollaborationConnectionState } from "./collaboration-client.js";

export type DrawingElementWire = { id: string; version: number; versionNonce: number; isDeleted?: boolean; [key: string]: unknown };
export type DrawingFileWire = { id: string; mimeType: string; dataURL: string; created?: number };
export type DrawingCollaboratorWire = { clientId: string; principalId: string; displayName: string; role: string };
export type DrawingSnapshotWire = { name: string; epoch: string; seq: number; savedSeq: number; contentHash: string; elements: DrawingElementWire[];
  fileIds: string[]; appState: Record<string, unknown>; collaborators: DrawingCollaboratorWire[] };
export type DrawingPresenceWire = DrawingCollaboratorWire & { state: "joined" | "left" | "pointer"; pointer?: { x: number; y: number; tool: string } | null;
  button?: string; selectedElementIds?: string[]; idle?: boolean };
export type DrawingLiveStatus = { connection: CollaborationConnectionState; opened: boolean; pending: boolean; synced: boolean; saved: boolean;
  error?: { code: string; message: string } };
type Connection = { url: string; token?: string; scope: string; expectedBrainId?: string; connectionContext?: () => { tabId?: string; generation?: number } };
export interface DrawingLiveOptions {
  name: string;
  connection: () => Promise<Connection>;
  onStatus: (status: DrawingLiveStatus) => void;
  /** First open and every reopen after a reconnect or server reload. */
  onSnapshot: (snapshot: DrawingSnapshotWire, reopened: boolean) => void;
  onRemote: (elements: DrawingElementWire[], appState?: Record<string, unknown>) => void;
  onAcknowledged: (elements: DrawingElementWire[]) => void;
  onFiles: (files: DrawingFileWire[]) => void;
  /** The server refused these images; the frame removes the elements that show them. */
  onFilesRefused?: (ids: string[]) => void;
  onPresence: (event: DrawingPresenceWire) => void;
  onSaved?: (contentHash: string) => void;
  onRenamed: (nextName: string) => void;
  onDeleted: () => void;
  onError: (error: { code: string; message: string }) => void;
}

const BATCH_ELEMENTS = 2000, BATCH_BYTES = 1_500_000, FILE_BATCH_BYTES = 2_000_000;
const element = (value: unknown): value is DrawingElementWire => Boolean(value) && typeof value === "object" && typeof (value as DrawingElementWire).id === "string"
  && Number.isSafeInteger((value as DrawingElementWire).version) && Number.isSafeInteger((value as DrawingElementWire).versionNonce);
const elements = (value: unknown): value is DrawingElementWire[] => Array.isArray(value) && value.every(element);
export function validDrawingSnapshot(value: unknown): value is DrawingSnapshotWire {
  const snapshot = value as DrawingSnapshotWire;
  return Boolean(snapshot) && typeof snapshot === "object" && typeof snapshot.name === "string" && typeof snapshot.epoch === "string"
    && Number.isSafeInteger(snapshot.seq) && Number.isSafeInteger(snapshot.savedSeq) && typeof snapshot.contentHash === "string" && elements(snapshot.elements)
    && Array.isArray(snapshot.fileIds) && snapshot.fileIds.every(id => typeof id === "string") && Boolean(snapshot.appState) && typeof snapshot.appState === "object"
    && Array.isArray(snapshot.collaborators) && snapshot.collaborators.every(item => item && typeof item.clientId === "string" && typeof item.displayName === "string");
}

// Servers before live drawings (0.3.35) refuse `drawing.open` without saying why:
// a bare `invalid_request`, or `unknown_method`. Current servers always explain a refused open.
const outdatedServer = (code: string, message: string) => code === "unknown_method" || (code === "invalid_request" && message === code);

export function createDrawingLiveSession(options: DrawingLiveOptions) {
  const clientId = crypto.randomUUID();
  let name = options.name, client: ReturnType<typeof createCollaborationClient> | undefined, closed = false;
  let connection: CollaborationConnectionState = "connecting", opened = false, epoch = "", openSerial = 0;
  let ackedSeq = 0, savedSeq = 0, error: DrawingLiveStatus["error"];
  const outbox = new Map<string, DrawingElementWire>(), knownFiles = new Set<string>(), uploading = new Map<string, DrawingFileWire>();
  // Shared scene settings (the canvas background) waiting to be sent; the newest wins.
  // The last background sent and not yet confirmed: replayed after a reopen.
  let sceneState: Record<string, unknown> | undefined, unconfirmedState: Record<string, unknown> | undefined;
  let inFlight: Promise<void> | undefined, pointerTimer: ReturnType<typeof setTimeout> | undefined, pointerNext: Record<string, unknown> | undefined, pointerAt = 0;
  const waiters = new Set<() => void>();

  const pending = () => outbox.size > 0 || Boolean(sceneState) || Boolean(unconfirmedState) || Boolean(inFlight) || uploading.size > 0;
  function status() {
    if (closed) return;
    options.onStatus({ connection, opened, pending: pending(), synced: opened && !pending(), saved: opened && !pending() && savedSeq >= ackedSeq, error });
    if (!pending()) for (const wake of [...waiters]) wake();
  }
  function request(method: string, params: Record<string, unknown>) {
    if (!client) return Promise.reject(new CollaborationError("offline", "The backend is disconnected."));
    return client.request(method, { name, clientId, ...params });
  }
  async function open() {
    const serial = ++openSerial, reopened = Boolean(epoch);
    // The frame resends whatever is still unacknowledged after it applies the snapshot.
    // A background sent but never confirmed goes again after the snapshot.
    outbox.clear(); sceneState = sceneState ?? unconfirmedState; error = undefined;
    try {
      const snapshot = await request("drawing.open", {});
      if (closed || serial !== openSerial) return;
      if (!validDrawingSnapshot(snapshot)) reportLiveOutcome({ method: "drawing.open", code: "protocol" });
      if (!validDrawingSnapshot(snapshot)) throw new CollaborationError("protocol", "The server sent an unreadable drawing.");
      epoch = snapshot.epoch; ackedSeq = snapshot.seq; savedSeq = snapshot.savedSeq; opened = true;
      // The server may name the drawing as its file does (case).
      name = snapshot.name;
      knownFiles.clear();
      options.onSnapshot(snapshot, reopened);
      // Sends a replayed background even if the frame has nothing else to report.
      pump();
      void fetchFiles(snapshot.fileIds);
      for (const file of uploading.values()) void putFiles([file]);
    } catch (failure) {
      if (closed || serial !== openSerial) return;
      const code = failure instanceof CollaborationError ? failure.code : "open_failed";
      if (code === "drawing_missing") { options.onDeleted(); return; }
      if (["offline", "unconfirmed", "closed"].includes(code)) return;
      const message = failure instanceof Error ? failure.message : "The drawing could not be opened.";
      error = outdatedServer(code, message)
        ? { code: "server_outdated", message: "This brain's server runs an older jumpyBrain version. Update the server, then try again." }
        : { code, message };
      options.onError(error); status();
    }
  }
  async function fetchFiles(ids: string[]) {
    let wanted = ids.filter(id => !knownFiles.has(id));
    for (const id of wanted) knownFiles.add(id);
    while (wanted.length && opened && !closed) {
      const serial = openSerial;
      let result: { files?: unknown; deferred?: unknown };
      try { result = await request("drawing.files.get", { ids: wanted.slice(0, 100) }); }
      catch (failure) {
        for (const id of wanted) knownFiles.delete(id);
        const code = failure instanceof CollaborationError ? failure.code : "files_failed";
        if (!closed && !["offline", "unconfirmed", "closed", "backpressure"].includes(code)) {
          error = { code, message: "An image in this drawing could not be loaded." };
          options.onError(error); status();
        }
        return;
      }
      if (serial !== openSerial || closed) return;
      const files = Array.isArray(result.files) ? result.files.filter((file): file is DrawingFileWire => file && typeof file.id === "string" && typeof file.dataURL === "string") : [];
      if (files.length) options.onFiles(files);
      const deferred = Array.isArray(result.deferred) ? result.deferred.filter((id): id is string => typeof id === "string") : [];
      wanted = [...deferred, ...wanted.slice(100)];
    }
  }
  async function putFiles(files: DrawingFileWire[]) {
    for (const file of files) uploading.set(file.id, file);
    status();
    if (!opened) return;
    let batch: DrawingFileWire[] = [], bytes = 0;
    const flush = async (items: DrawingFileWire[]) => {
      try {
        await request("drawing.files.put", { files: items });
        for (const file of items) { uploading.delete(file.id); knownFiles.add(file.id); }
      } catch (failure) {
        const code = failure instanceof CollaborationError ? failure.code : "upload_failed";
        // A refused image stays local; the connection layer resends the rest after a reopen.
        if (!["offline", "unconfirmed", "closed", "backpressure"].includes(code)) {
          for (const file of items) uploading.delete(file.id);
          error = { code, message: failure instanceof Error ? failure.message : "The image could not be shared." };
          options.onError(error);
          options.onFilesRefused?.(items.map(file => file.id));
        }
      }
      status();
    };
    for (const file of files) {
      if (batch.length && bytes + file.dataURL.length > FILE_BATCH_BYTES) { await flush(batch); batch = []; bytes = 0; }
      batch.push(file); bytes += file.dataURL.length;
    }
    if (batch.length) await flush(batch);
  }
  function pump() {
    if (inFlight || !opened || closed || (!outbox.size && !sceneState)) { status(); return; }
    const batch: DrawingElementWire[] = [];
    let bytes = 0;
    for (const [id, item] of outbox) {
      const size = JSON.stringify(item).length;
      if (batch.length && (batch.length >= BATCH_ELEMENTS || bytes + size > BATCH_BYTES)) break;
      batch.push(item); bytes += size; outbox.delete(id);
    }
    const state = sceneState, serial = openSerial;
    sceneState = undefined;
    if (state) unconfirmedState = state;
    inFlight = (async () => {
      try {
        const result = await request("drawing.update", { epoch, elements: batch, ...(state ? { appState: state } : {}) });
        if (serial !== openSerial || closed) return;
        if (Number.isSafeInteger(result?.seq)) ackedSeq = Math.max(ackedSeq, result.seq);
        options.onAcknowledged(batch);
        if (state && unconfirmedState === state) unconfirmedState = undefined;
        // A background reply carries the winner; a newer local choice still queued wins later.
        const winner = result?.appState && typeof result.appState === "object" && !sceneState ? result.appState as Record<string, unknown> : undefined;
        if ((elements(result?.stale) && result.stale.length) || winner) options.onRemote(elements(result?.stale) ? result.stale : [], winner);
        error = undefined;
      } catch (failure) {
        if (serial !== openSerial || closed) return;
        const code = failure instanceof CollaborationError ? failure.code : "update_failed";
        // The reopen bumps the serial; clear this flight so the replay after the snapshot can go.
        if (code === "drawing_epoch") { inFlight = undefined; opened = false; void open(); return; }
        if (["offline", "unconfirmed", "closed", "backpressure"].includes(code)) {
          // Newer local copies supersede this batch; the rest goes again.
          for (const item of batch) if (!outbox.has(item.id)) outbox.set(item.id, item);
          if (state && !sceneState) sceneState = state;
          if (code === "backpressure") await new Promise(resolve => setTimeout(resolve, 250));
          return;
        }
        if (state && unconfirmedState === state) unconfirmedState = undefined;
        error = { code, message: failure instanceof Error ? failure.message : "The change was not accepted." };
        options.onError(error);
      } finally {
        if (serial === openSerial) inFlight = undefined;
        if (!closed) { if (connection === "ready" && opened) pump(); else status(); }
      }
    })();
    status();
  }
  function onDrawing(event: { event: string; name: string; [key: string]: unknown }) {
    if (closed || !opened || event.name !== name) return;
    if (event.event === "drawing") {
      if (event.epoch !== epoch || !elements(event.elements)) return;
      const appState = event.appState && typeof event.appState === "object" ? event.appState as Record<string, unknown> : undefined;
      if (event.elements.length || appState) options.onRemote(event.elements, appState);
      if (Array.isArray(event.fileIds)) void fetchFiles(event.fileIds.filter((id): id is string => typeof id === "string"));
    } else if (event.event === "drawing.files") {
      if (event.epoch === epoch && Array.isArray(event.fileIds)) void fetchFiles(event.fileIds.filter((id): id is string => typeof id === "string"));
    } else if (event.event === "drawing.presence") {
      if (typeof event.clientId === "string" && event.clientId !== clientId && typeof event.displayName === "string") options.onPresence(event as unknown as DrawingPresenceWire);
    } else if (event.event === "drawing.saved") {
      if (event.epoch !== epoch) return;
      if (event.error && typeof event.error === "object") {
        const failure = event.error as { code?: unknown; message?: unknown };
        error = { code: String(failure.code ?? "drawing_failed"), message: String(failure.message ?? "The drawing could not be saved on the server.") };
        reportLiveOutcome({ method: "drawing.saved", code: error.code });
        options.onError(error);
      } else if (Number.isSafeInteger(event.seq)) {
        savedSeq = Math.max(savedSeq, event.seq as number);
        if (typeof event.contentHash === "string") options.onSaved?.(event.contentHash);
        if (error?.code === "drawing_too_large" || error?.code === "drawing_busy") error = undefined;
      }
      status();
    } else if (event.event === "drawing.renamed" && typeof event.nextName === "string") {
      name = event.nextName; options.onRenamed(name);
    } else if (event.event === "drawing.deleted") {
      opened = false; options.onDeleted();
    }
  }
  void (async () => {
    let target: Connection;
    try { target = await options.connection(); }
    catch (failure) {
      if (closed) return;
      connection = "blocked"; error = { code: "connection", message: failure instanceof Error ? failure.message : "Live editing is unavailable." };
      options.onError(error); status(); return;
    }
    if (closed) return;
    client = createCollaborationClient({ ...target,
      onState(next, _principal, failure) {
        if (closed) return;
        connection = next;
        if (failure) error = { code: failure.code, message: failure.message };
        if (next === "ready") void open();
        else { opened = false; openSerial++; inFlight = undefined; }
        status();
      },
      onDrawing,
    });
    client.connect();
  })();

  return {
    clientId,
    get name() { return name; },
    get opened() { return opened; },
    /** The shell's own rename succeeded; later requests use the new name even before the event arrives. */
    renamed(next: string) { name = next; },
    /** Queues changed elements; the newest copy of each id is sent. */
    send(changed: DrawingElementWire[], appState?: Record<string, unknown>) {
      for (const item of changed) outbox.set(item.id, item);
      if (appState) sceneState = appState;
      pump();
    },
    sendFiles(files: DrawingFileWire[]) { void putFiles(files.filter(file => !knownFiles.has(file.id) && !uploading.has(file.id))); },
    /** Volatile and throttled; the newest position wins. */
    pointer(payload: Record<string, unknown>) {
      pointerNext = payload;
      if (pointerTimer || !opened) return;
      const run = () => {
        pointerTimer = undefined;
        if (!pointerNext || !opened || closed) return;
        const next = pointerNext; pointerNext = undefined; pointerAt = Date.now();
        void request("drawing.pointer", next).catch(() => {});
      };
      pointerTimer = setTimeout(run, Math.max(0, 50 - (Date.now() - pointerAt)));
    },
    pending,
    /** True once every local change is acknowledged, or false after the wait. */
    settled(timeoutMs = 5000): Promise<boolean> {
      if (!pending()) return Promise.resolve(true);
      return new Promise(resolve => {
        const done = (value: boolean) => { clearTimeout(timer); waiters.delete(wake); resolve(value); };
        const wake = () => done(!pending());
        const timer = setTimeout(() => done(!pending()), timeoutMs);
        waiters.add(wake);
      });
    },
    close() {
      if (closed) return;
      if (opened) void request("drawing.close", {}).catch(() => {});
      closed = true; opened = false; clearTimeout(pointerTimer);
      for (const wake of [...waiters]) wake();
      // Let the close request leave before the shared socket may shut.
      setTimeout(() => client?.dispose(), 0);
    },
  };
}
