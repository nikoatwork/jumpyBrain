// Live drawing rooms: one server-authoritative element map per open drawing.
// Clients send changed elements; the room merges them with the Excalidraw rule,
// rebroadcasts what changed, and writes the canonical file back on a debounce.
// Whole-scene writers (HTTP PUT, CLI, external edits) merge through the same map.
import { randomUUID } from 'node:crypto';
import { drawingFileName, drawingFileStamp, readDrawingFile, saveDrawingFile } from '../../core/drawings/store.js';
import { DRAWING_MAX_BYTES, DrawingError, isDrawingName, validateDrawingScene, type DrawingRecord, type DrawingScene } from '../../core/drawings/model.js';
import { diffDrawingScene, drawingBase, incomingWins, isDrawingElement, mergeDrawingElements, normalizeDrawingElements, orderDrawingElements, tombstone,
  type DrawingBase, type DrawingElement } from '../../core/drawings/merge.js';

export type DrawingPrincipal = { id: string; name?: string; role: 'reader' | 'writer' | 'admin' };
export type DrawingFile = { id: string; mimeType: string; dataURL: string; created?: number; [key: string]: unknown };
/** `displayName` because every drawing event's `name` is the drawing. */
export type DrawingCollaborator = { clientId: string; principalId: string; displayName: string; role: DrawingPrincipal['role'] };
export type DrawingSnapshot = { name: string; epoch: string; seq: number; savedSeq: number; contentHash: string; elements: DrawingElement[];
  fileIds: string[]; appState: Record<string, unknown>; collaborators: DrawingCollaborator[] };
export type DrawingEvent = Record<string, unknown> & { event: string; name: string };
export interface DrawingHubOptions {
  root: string;
  /** The host's canonical write queue; every file write of a room goes through it. Callers must not hold it while calling the hub. */
  enqueueWrite?: <T>(operation: () => Promise<T>) => Promise<T>;
  flushQuietMs?: number;
  flushMaxMs?: number;
  /** How often an open room looks for external edits of its file; 0 disables. */
  observeIntervalMs?: number;
  /** A failed write back to the file, also when nobody has the drawing open any more: static code only. */
  onSaveFailure?: (code: string, durationMs: number) => void;
}
/** A stamp no file has: after our own write, the next check reads the file once (null would mean missing). */
const UNOBSERVED = 'unobserved';
/** Budgets checked before a change is accepted, so a room never holds what it cannot write or send. */
const ROOM_MAX_BYTES = DRAWING_MAX_BYTES - 64 * 1024;
/** A snapshot (every element, tombstones included) must fit one 3 MiB live frame. */
const WIRE_MAX_BYTES = 2.75 * 1024 * 1024;
/** Images kept for undo after their element is deleted. */
const FILE_CACHE_MAX_BYTES = 2 * DRAWING_MAX_BYTES;
/** An element's bytes as the canonical file writes it: pretty-printed, two levels deep. */
function elementBytes(element: DrawingElement): number {
  if (element.isDeleted) return 0;
  const text = JSON.stringify(element, null, 2);
  let lines = 1;
  for (let position = text.indexOf('\n'); position !== -1; position = text.indexOf('\n', position + 1)) lines++;
  return Buffer.byteLength(text) + 4 * lines + 2;
}
const wireBytes = (element: DrawingElement) => Buffer.byteLength(JSON.stringify(element)) + 1;
const fileBytes = (file: DrawingFile) => Buffer.byteLength(file.dataURL);
const shownFile = (element: DrawingElement) => !element.isDeleted && typeof element.fileId === 'string' ? element.fileId : undefined;
export const DRAWING_LIVE_LIMITS = { elementsPerUpdate: 5000, elementsPerRoom: 50_000, membersPerRoom: 32, filesPerRequest: 20, fileBytes: 2_500_000,
  filesResponseBytes: 2_500_000, pointerIntervalMs: 40, bases: 16 } as const;

type Member = DrawingCollaborator & { send: (event: DrawingEvent) => void; lastPointerAt: number };
/** A written scene a whole-scene writer may start from: element fingerprints and its background. */
type Base = { elements: DrawingBase; background?: string };
type Room = {
  name: string; epoch: string; seq: number; savedSeq: number; elements: Map<string, DrawingElement>; files: Map<string, DrawingFile>;
  envelope: Record<string, unknown>; writtenHash: string; stamp: string | null; bases: Map<string, Base>;
  /** UTF-8 bytes: live elements as the file writes them, every element as a snapshot sends it, and cached images. */
  elementBytes: number; wireBytes: number; fileBytes: number;
  members: Map<string, Member>; dirty: boolean; quiet?: ReturnType<typeof setTimeout>; max?: ReturnType<typeof setTimeout>;
  observe?: ReturnType<typeof setInterval>; chain: Promise<unknown>; gone: boolean; failure?: Error;
};

const fail = (code: string, message: string): never => { throw Object.assign(new DrawingError('invalid_drawing', message), { code }); };
const writable = (principal: DrawingPrincipal) => principal.role === 'writer' || principal.role === 'admin';
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
function validFile(value: unknown): value is DrawingFile {
  return object(value) && typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 200
    && typeof value.mimeType === 'string' && value.mimeType.length <= 100 && typeof value.dataURL === 'string' && value.dataURL.startsWith('data:');
}

export function createDrawingHub(options: DrawingHubOptions) {
  const { root } = options;
  const enqueueWrite = options.enqueueWrite ?? (<T>(operation: () => Promise<T>) => operation());
  const quietMs = options.flushQuietMs ?? 2000, maxMs = options.flushMaxMs ?? 10_000, observeMs = options.observeIntervalMs ?? 2000;
  const rooms = new Map<string, Room>();
  const loading = new Map<string, Promise<Room>>();
  /** Destination names of renames in progress; opening one waits until the room has moved there. */
  const renaming = new Map<string, Promise<unknown>>();
  let closing = false;

  /** Room work that awaits files runs in order; merges between awaits stay synchronous. */
  function serial<T>(room: Room, operation: () => Promise<T>): Promise<T> {
    const result = room.chain.then(operation, operation);
    room.chain = result.catch(() => {});
    return result;
  }
  function broadcast(room: Room, event: Record<string, unknown> & { event: string }, except?: string) {
    for (const member of room.members.values()) if (member.clientId !== except) member.send({ ...event, name: room.name });
  }
  function remember(room: Room, hash: string, elements: Iterable<DrawingElement>, appState: unknown) {
    room.bases.delete(hash); room.bases.set(hash, { elements: drawingBase(elements), background: background(appState) });
    while (room.bases.size > DRAWING_LIVE_LIMITS.bases) room.bases.delete(room.bases.keys().next().value!);
  }
  function stopTimers(room: Room) {
    clearTimeout(room.quiet); clearTimeout(room.max); clearInterval(room.observe);
    room.quiet = room.max = room.observe = undefined;
  }
  /** The one scene setting people share: the canvas background. */
  function background(appState: unknown): string | undefined {
    const color = object(appState) ? appState.viewBackgroundColor : undefined;
    return typeof color === 'string' && color.length <= 100 ? color : undefined;
  }
  function setBackground(room: Room, color: string | undefined): boolean {
    if (color === undefined || color === background(room.envelope.appState)) return false;
    room.envelope = { ...room.envelope, appState: { ...(object(room.envelope.appState) ? room.envelope.appState : {}), viewBackgroundColor: color } };
    return true;
  }
  /** A whole-scene writer's background wins only if it changed it from the scene it started from. */
  function mergeBackground(room: Room, base: Base, appState: unknown): boolean {
    const color = background(appState);
    return color !== base.background && setBackground(room, color);
  }
  function absorbFiles(room: Room, files: unknown) {
    if (!object(files)) return;
    for (const [id, file] of Object.entries(files)) if (validFile(file) && file.id === id && !room.files.has(id)) room.files.set(id, file);
  }

  async function load(name: string): Promise<Room> {
    // The stamp comes first: a write after it is seen as a change and merged.
    const stamp = await drawingFileStamp(root, name);
    const record = await readDrawingFile(root, name);
    // Legacy files gain versions and order keys in memory; the next real edit writes them.
    const { elements } = normalizeDrawingElements(record.scene.elements);
    const { elements: _elements, files, ...envelope } = record.scene;
    const room: Room = { name, epoch: randomUUID(), seq: 0, savedSeq: 0, elements: new Map(elements.map(element => [element.id, element])), files: new Map(),
      envelope, writtenHash: record.contentHash, stamp, bases: new Map(), elementBytes: 0, wireBytes: 0, fileBytes: 0, members: new Map(), dirty: false,
      chain: Promise.resolve(), gone: false };
    absorbFiles(room, files);
    recount(room);
    // The base is the file as written, so an unchanged whole-scene write matches it.
    remember(room, record.contentHash, normalizeDrawingElements(record.scene.elements, { reorder: false }).elements, record.scene.appState);
    if (observeMs > 0) { room.observe = setInterval(() => { void observe(room); }, observeMs); room.observe.unref?.(); }
    return room;
  }
  async function roomFor(requested: string): Promise<Room> {
    if (!isDrawingName(requested)) fail('invalid_drawing', 'Use a drawing name of 1–100 characters without slashes, brackets, colons, # or |.');
    await renaming.get(requested.toLowerCase())?.catch(() => {});
    const name = rooms.has(requested) ? requested : await drawingFileName(root, requested);
    const open = rooms.get(name);
    if (open) return open;
    let pending = loading.get(name);
    if (!pending) {
      pending = load(name).then(room => { if (!closing) rooms.set(name, room); return room; }).finally(() => loading.delete(name));
      loading.set(name, pending);
    }
    return pending;
  }

  function schedule(room: Room) {
    room.dirty = true;
    if (room.gone || closing) return;
    clearTimeout(room.quiet);
    room.quiet = setTimeout(() => { void flush(room); }, quietMs); room.quiet.unref?.();
    if (!room.max) { room.max = setTimeout(() => { void flush(room); }, maxMs); room.max.unref?.(); }
  }
  function scene(room: Room): DrawingScene {
    const elements = orderDrawingElements(room.elements.values()).filter(element => !element.isDeleted);
    const used = new Set(elements.map(element => element.fileId).filter((id): id is string => typeof id === 'string'));
    const files = Object.fromEntries([...room.files].filter(([id]) => used.has(id)));
    return { ...room.envelope, type: 'excalidraw', elements, files } as DrawingScene;
  }
  /** Writes the merged scene back; an external edit found on the way is merged first. */
  function flush(room: Room): Promise<DrawingRecord | null> {
    return serial(room, async () => {
      clearTimeout(room.quiet); clearTimeout(room.max); room.quiet = room.max = undefined;
      if (room.gone || !room.dirty) return null;
      const started = performance.now();
      for (let attempt = 0; ; attempt++) {
        const next = scene(room), seq = room.seq;
        room.dirty = false;
        try {
          const record = await enqueueWrite(() => saveDrawingFile(root, room.name, next, room.writtenHash));
          // No stamp here: an edit between the write and a stamp would look observed. The next check reads the file once.
          room.writtenHash = record.contentHash; room.stamp = UNOBSERVED;
          remember(room, record.contentHash, next.elements as DrawingElement[], next.appState);
          room.savedSeq = Math.max(room.savedSeq, seq); room.failure = undefined;
          broadcast(room, { event: 'drawing.saved', epoch: room.epoch, seq: room.savedSeq, contentHash: record.contentHash });
          return record;
        } catch (error) {
          room.dirty = true; room.failure = error as Error;
          const code = (error as DrawingError).code;
          if (code === 'drawing_conflict' && attempt === 0 && await absorb(room)) continue;
          if (!room.gone) options.onSaveFailure?.(code ?? 'drawing_failed', performance.now() - started);
          if (code === 'drawing_missing') { vanish(room); return null; }
          broadcast(room, { event: 'drawing.saved', epoch: room.epoch, seq: room.savedSeq, error: {
            code: code === 'invalid_drawing' ? 'drawing_too_large' : code ?? 'drawing_failed',
            message: code === 'invalid_drawing' || code === 'drawing_busy' || code === 'drawing_conflict' ? (error as Error).message : 'The drawing could not be saved on the server.' } });
          // A busy lock clears on its own; other failures wait for the next change.
          if (code === 'drawing_busy' && !room.gone) schedule(room);
          return null;
        }
      }
    });
  }
  /** Merges a file that changed outside the room (editor, CLI without server, checkout). False if it vanished. */
  async function absorb(room: Room): Promise<boolean> {
    let record: DrawingRecord;
    const stamp = await drawingFileStamp(root, room.name).catch(() => null);
    try { record = await readDrawingFile(root, room.name); }
    catch (error) {
      if ((error as DrawingError).code !== 'drawing_missing') throw error;
      if (room.dirty && !room.gone) options.onSaveFailure?.('drawing_missing', 0); // Deleted elsewhere before our changes were written.
      vanish(room); return false;
    }
    room.stamp = stamp;
    if (record.contentHash === room.writtenHash || room.gone) return true;
    const base = room.bases.get(room.writtenHash) ?? { elements: new Map() };
    const accepted = mergeDrawingElements(room.elements, diffDrawingScene(room.elements, base.elements, record.scene.elements));
    const painted = mergeBackground(room, base, record.scene.appState);
    absorbFiles(room, record.scene.files);
    recount(room);
    room.writtenHash = record.contentHash;
    remember(room, record.contentHash, normalizeDrawingElements(record.scene.elements, { reorder: false }).elements, record.scene.appState);
    if (accepted.length || painted) {
      room.seq++;
      broadcast(room, { event: 'drawing', epoch: room.epoch, seq: room.seq, elements: accepted, ...sceneState(room, painted), actor: { kind: 'external', name: 'Another editor' }, fileIds: [...room.files.keys()] });
      // Bumped versions differ from the file; the next write records them.
      schedule(room);
    }
    return true;
  }
  async function observe(room: Room) {
    if (room.gone) return;
    const stamp = await drawingFileStamp(root, room.name).catch(() => room.stamp);
    if (stamp === room.stamp || room.gone) return;
    await serial(room, () => absorb(room)).catch(() => {});
  }
  function vanish(room: Room) {
    if (room.gone) return;
    broadcast(room, { event: 'drawing.deleted' });
    retire(room);
  }
  function retire(room: Room) {
    room.gone = true; stopTimers(room); room.members.clear();
    if (rooms.get(room.name) === room) rooms.delete(room.name);
  }
  function memberOf(room: Room, clientId: unknown): Member {
    const member = typeof clientId === 'string' ? room.members.get(clientId) : undefined;
    return member ?? fail('drawing_not_open', 'Open the drawing before changing it.');
  }
  function openRoom(name: unknown): Room {
    const room = typeof name === 'string' ? rooms.get(name) : undefined;
    return room ?? fail('drawing_not_open', 'Open the drawing before changing it.');
  }
  function snapshot(room: Room): DrawingSnapshot {
    return { name: room.name, epoch: room.epoch, seq: room.seq, savedSeq: room.savedSeq, contentHash: room.writtenHash,
      elements: orderDrawingElements(room.elements.values()), fileIds: [...room.files.keys()],
      appState: object(room.envelope.appState) ? room.envelope.appState : {}, collaborators: [...room.members.values()].map(collaborator) };
  }
  const sceneState = (room: Room, painted: boolean) => painted ? { appState: { viewBackgroundColor: background(room.envelope.appState) } } : {};
  const collaborator = ({ clientId, principalId, displayName, role }: Member): DrawingCollaborator => ({ clientId, principalId, displayName, role });
  function recount(room: Room) {
    room.elementBytes = room.wireBytes = room.fileBytes = 0;
    for (const element of room.elements.values()) { room.elementBytes += elementBytes(element); room.wireBytes += wireBytes(element); }
    for (const file of room.files.values()) room.fileBytes += fileBytes(file);
  }
  /** Snapshot bytes besides elements: the shared appState, image ids, and room for presence and reply fields. */
  function overhead(room: Room, files: readonly DrawingFile[]) {
    let total = 16 * 1024 + Buffer.byteLength(JSON.stringify(room.envelope.appState ?? {}));
    for (const id of room.files.keys()) total += Buffer.byteLength(id) + 3;
    for (const file of files) total += Buffer.byteLength(file.id) + 3;
    return total;
  }
  /**
   * Checks the budgets for changes about to merge and returns the commit.
   * Only growth is refused, so deleting always works.
   */
  function admit(room: Room, incoming: readonly DrawingElement[], files: readonly DrawingFile[] = []) {
    let pretty = 0, wire = 0, references = false;
    const winners = new Map<string, DrawingElement>();
    for (const element of incoming) {
      const stored = winners.get(element.id) ?? room.elements.get(element.id);
      if (!incomingWins(stored, element)) continue;
      const next = element.isDeleted ? tombstone(element) : element;
      pretty += elementBytes(next) - (stored ? elementBytes(stored) : 0);
      wire += wireBytes(next) - (stored ? wireBytes(stored) : 0);
      if (shownFile(next) && shownFile(next) !== (stored && shownFile(stored))) references = true;
      winners.set(element.id, next);
    }
    const added = files.reduce((sum, file) => sum + fileBytes(file), 0);
    const tooLarge = () => fail('drawing_too_large', 'Drawing exceeds 4 MiB. Remove some elements or images.');
    if ((wire > 0 || files.length) && room.wireBytes + wire + overhead(room, files) > WIRE_MAX_BYTES) tooLarge();
    if (added > 0 && room.fileBytes + added > FILE_CACHE_MAX_BYTES) tooLarge();
    if ((pretty > 0 || references || files.length) && room.elementBytes + pretty + room.fileBytes + added > ROOM_MAX_BYTES) {
      // Only images the resulting scene shows reach the file.
      const used = new Set<string>();
      for (const element of room.elements.values()) { const id = shownFile(winners.get(element.id) ?? element); if (id) used.add(id); }
      for (const element of winners.values()) { const id = shownFile(element); if (id) used.add(id); }
      let referenced = 0;
      for (const [id, file] of room.files) if (used.has(id)) referenced += fileBytes(file);
      for (const file of files) if (used.has(file.id)) referenced += fileBytes(file);
      if (room.elementBytes + pretty + referenced > ROOM_MAX_BYTES) tooLarge();
    }
    return () => { room.elementBytes += pretty; room.wireBytes += wire; room.fileBytes += added; };
  }
  function leave(room: Room, member: Member) {
    if (room.members.get(member.clientId) !== member) return;
    room.members.delete(member.clientId);
    broadcast(room, { event: 'drawing.presence', state: 'left', ...collaborator(member) });
    if (room.members.size) return;
    // The last person out writes pending edits; an unwritable room stays loaded until shutdown.
    void flush(room).catch(() => {}).finally(() => { if (!room.members.size && !room.dirty) retire(room); });
  }
  /** Runs a canonical file operation against the room's current file once pending edits are written. */
  /** The open room for a name in any spelling the disk resolves to the same file. */
  async function liveRoom(name: string): Promise<Room | undefined> {
    return rooms.get(name) ?? (isDrawingName(name) ? rooms.get(await drawingFileName(root, name).catch(() => name)) : undefined);
  }
  async function settled<T>(name: string, ifMatch: string, run: (ifMatch: string) => Promise<T>, after: (room: Room, result: T) => void, keepEdits: boolean): Promise<T> {
    const room = await liveRoom(name);
    if (!room) return run(ifMatch);
    await flush(room);
    return serial(room, async () => {
      if (room.gone) return run(ifMatch);
      // A rename must not leave accepted edits behind in an unwritten room.
      if (keepEdits && room.dirty && room.failure) throw room.failure;
      // Any version the room wrote recently is a fair base: the person saw a live state.
      if (!room.bases.has(ifMatch)) fail('drawing_conflict', 'Drawing changed. Read it again before saving.');
      const result = await run(room.writtenHash);
      after(room, result);
      return result;
    });
  }

  return {
    /** Joins a live drawing; the snapshot includes tombstones so a reconnecting client can tell deletes from adds. */
    async open(name: unknown, principal: DrawingPrincipal, clientId: unknown, send: (event: DrawingEvent) => void) {
      if (closing) fail('unavailable', 'The server is shutting down.');
      if (typeof clientId !== 'string' || !clientId || clientId.length > 128) fail('invalid_request', 'Use a client ID.');
      let room = await roomFor(name as string);
      // An idle room may retire while this open waited; load it again.
      if (room.gone) room = await roomFor(name as string);
      if (room.gone) fail('drawing_missing', 'Drawing not found.');
      // A client ID belongs to one person; another cannot take over its events.
      const existing = room.members.get(clientId as string);
      if (existing && existing.principalId !== principal.id) fail('invalid_request', 'This client ID is in use.');
      if (!existing && room.members.size >= DRAWING_LIVE_LIMITS.membersPerRoom) fail('room_full', 'Too many people are in this drawing.');
      const member: Member = { clientId: clientId as string, principalId: principal.id, displayName: principal.name || principal.id, role: principal.role, send, lastPointerAt: 0 };
      room.members.set(member.clientId, member);
      broadcast(room, { event: 'drawing.presence', state: 'joined', ...collaborator(member) }, member.clientId);
      return { snapshot: snapshot(room), dispose: () => leave(room, member) };
    },
    update(params: Record<string, unknown>, principal: DrawingPrincipal) {
      const room = openRoom(params.name), member = memberOf(room, params.clientId);
      if (!writable(principal)) fail('read_only', 'This connection can view drawings but not change them.');
      if (params.epoch !== room.epoch) fail('drawing_epoch', 'The drawing was reloaded on the server. Open it again.');
      const elements = params.elements;
      if (!Array.isArray(elements) || elements.length > DRAWING_LIVE_LIMITS.elementsPerUpdate || !elements.every(isDrawingElement))
        fail('invalid_drawing', 'Send changed Excalidraw elements with id, version and versionNonce.');
      const incoming = elements as DrawingElement[];
      const color = object(params.appState) ? background(params.appState) : undefined;
      const added = incoming.filter(element => !room.elements.has(element.id)).length;
      if (added && room.elements.size + added > DRAWING_LIVE_LIMITS.elementsPerRoom) fail('drawing_too_large', 'This drawing has too many elements.');
      const commit = admit(room, incoming);
      const accepted = mergeDrawingElements(room.elements, incoming);
      commit();
      const painted = setBackground(room, color);
      if (accepted.length || painted) {
        room.seq++;
        broadcast(room, { event: 'drawing', epoch: room.epoch, seq: room.seq, elements: accepted, ...sceneState(room, painted), actor: { kind: 'human', clientId: member.clientId, principalId: member.principalId, name: member.displayName } }, member.clientId);
        schedule(room);
      }
      // The sender converges on elements the room already holds in a newer version.
      const stale = new Map<string, DrawingElement>();
      for (const element of incoming) {
        const stored = room.elements.get(element.id)!;
        if (stored !== element && (stored.version !== element.version || stored.versionNonce !== element.versionNonce)) stale.set(stored.id, stored);
      }
      // The sender of a background learns the winner, which may be someone else's.
      return { epoch: room.epoch, seq: room.seq, accepted: accepted.length, stale: [...stale.values()], ...(color !== undefined ? sceneState(room, true) : {}) };
    },
    putFiles(params: Record<string, unknown>, principal: DrawingPrincipal) {
      const room = openRoom(params.name), member = memberOf(room, params.clientId);
      if (!writable(principal)) fail('read_only', 'This connection can view drawings but not change them.');
      const files = params.files;
      if (!Array.isArray(files) || files.length > DRAWING_LIVE_LIMITS.filesPerRequest || !files.every(validFile)) fail('invalid_drawing', 'Send image files with id, mimeType and a data URL.');
      const fresh = (files as DrawingFile[]).filter(file => !room.files.has(file.id));
      if (fresh.some(file => file.dataURL.length > DRAWING_LIVE_LIMITS.fileBytes)) fail('drawing_too_large', 'This image is too large for a shared drawing. Use an image under 2 MB.');
      admit(room, [], fresh)();
      for (const file of fresh) room.files.set(file.id, { id: file.id, mimeType: file.mimeType, dataURL: file.dataURL, ...(Number.isFinite(file.created) ? { created: file.created } : {}) });
      if (fresh.length) { broadcast(room, { event: 'drawing.files', epoch: room.epoch, fileIds: fresh.map(file => file.id) }, member.clientId); schedule(room); }
      return { stored: fresh.length };
    },
    getFiles(params: Record<string, unknown>) {
      const room = openRoom(params.name); memberOf(room, params.clientId);
      const ids = params.ids;
      if (!Array.isArray(ids) || ids.length > 100 || !ids.every(id => typeof id === 'string')) fail('invalid_request', 'Ask for at most 100 file IDs.');
      const files: DrawingFile[] = [], missing: string[] = [], deferred: string[] = [];
      let total = 0;
      for (const id of ids as string[]) {
        const file = room.files.get(id);
        if (!file) { missing.push(id); continue; }
        // Always one file per reply, so a large image still arrives.
        if (files.length && total + file.dataURL.length > DRAWING_LIVE_LIMITS.filesResponseBytes) { deferred.push(id); continue; }
        total += file.dataURL.length; files.push(file);
      }
      return { files, missing, deferred };
    },
    /** Volatile cursor and selection; never stored or logged. */
    pointer(params: Record<string, unknown>) {
      const room = openRoom(params.name), member = memberOf(room, params.clientId);
      const now = Date.now();
      if (now - member.lastPointerAt < DRAWING_LIVE_LIMITS.pointerIntervalMs) return { dropped: true };
      member.lastPointerAt = now;
      const pointer = object(params.pointer) && Number.isFinite(params.pointer.x) && Number.isFinite(params.pointer.y)
        ? { x: params.pointer.x as number, y: params.pointer.y as number, tool: params.pointer.tool === 'laser' ? 'laser' : 'pointer' } : null;
      const selected = Array.isArray(params.selectedElementIds) ? params.selectedElementIds.filter(id => typeof id === 'string' && id.length <= 200).slice(0, 200) : [];
      broadcast(room, { event: 'drawing.presence', state: 'pointer', ...collaborator(member), pointer, button: params.button === 'down' ? 'down' : 'up',
        selectedElementIds: selected, idle: params.idle === true }, member.clientId);
      return { dropped: false };
    },
    /** A whole-scene save (HTTP PUT, CLI). With a live room it merges instead of replacing; If-Match names the scene the writer started from. */
    async save(name: string, value: unknown, ifMatch: string, actor = 'An agent'): Promise<DrawingRecord> {
      const room = await liveRoom(name);
      if (!room) return enqueueWrite(() => saveDrawingFile(root, name, value, ifMatch));
      const incoming = validateDrawingScene(value);
      if (!/^sha256:[0-9a-f]{64}$/.test(ifMatch)) fail('invalid_drawing', 'Use the prior drawing content hash.');
      await serial(room, async () => {
        if (room.gone) return;
        const base = room.bases.get(ifMatch);
        if (!base) fail('drawing_conflict', 'Drawing changed. Read it again before saving.');
        const changes = diffDrawingScene(room.elements, base!.elements, incoming.elements);
        const files = object(incoming.files) ? Object.entries(incoming.files).filter(([id, file]) => validFile(file) && file.id === id && !room.files.has(id)).map(([, file]) => file as DrawingFile) : [];
        const commit = admit(room, changes, files);
        const accepted = mergeDrawingElements(room.elements, changes);
        commit();
        const painted = mergeBackground(room, base!, incoming.appState);
        const before = room.files.size;
        absorbFiles(room, incoming.files);
        if (accepted.length || painted || room.files.size !== before) {
          room.seq++;
          broadcast(room, { event: 'drawing', epoch: room.epoch, seq: room.seq, elements: accepted, ...sceneState(room, painted), actor: { kind: 'agent', name: actor }, fileIds: [...room.files.keys()] });
          room.dirty = true;
        }
      });
      if (room.gone) return enqueueWrite(() => saveDrawingFile(root, name, value, ifMatch));
      await flush(room);
      if (room.dirty && room.failure) throw room.failure;
      return readDrawingFile(root, room.name);
    },
    rename<T extends { name: string; contentHash: string }>(name: string, nextName: string, ifMatch: string, run: (ifMatch: string) => Promise<T>) {
      const done = settled(name, ifMatch, run, (room, result) => {
        rooms.delete(room.name);
        const previous = room.name;
        room.name = result.name; room.writtenHash = result.contentHash;
        rooms.set(room.name, room);
        for (const member of room.members.values()) member.send({ event: 'drawing.renamed', name: previous, nextName: room.name });
      }, true);
      // The file appears under the new name before mentions are rewritten; hold opens of it until the room is there.
      const key = nextName.toLowerCase();
      renaming.set(key, done);
      return done.finally(() => { if (renaming.get(key) === done) renaming.delete(key); });
    },
    remove<T>(name: string, ifMatch: string, run: (ifMatch: string) => Promise<T>) {
      return settled(name, ifMatch, run, room => vanish(room), false);
    },
    isOpen: async (name: string) => Boolean(await liveRoom(name)),
    /** Test and shutdown seam: write every dirty room now. */
    async flushAll() { await Promise.all([...rooms.values()].map(room => flush(room).catch(() => null))); },
    async close() {
      closing = true;
      await Promise.allSettled([...loading.values()]);
      await Promise.all([...rooms.values()].map(room => flush(room).catch(() => null)));
      for (const room of [...rooms.values()]) retire(room);
    },
  };
}
export type DrawingHub = ReturnType<typeof createDrawingHub>;
