// Element-level merge for live drawings. Mirrors Excalidraw 0.18's
// `reconcileElements` rule without importing the browser package: the higher
// `version` wins; on a tie the lower `versionNonce` wins. Deletions are
// `isDeleted: true` tombstones with a bumped version. Order is the fractional
// `index`, then `id`. `test/drawings-live.test.js` pins parity with the package.
import { createHash, randomInt } from 'node:crypto';

export type DrawingElement = { id: string; version: number; versionNonce: number; isDeleted?: boolean; index?: string | null; [key: string]: unknown };
/** Per-element content fingerprints of one written scene: the base of a three-way merge. */
export type DrawingBase = Map<string, string>;

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const KEY = /^[a-zA-Z][0-9A-Za-z]*$/;
const integerLength = (head: string) => head >= 'a' && head <= 'z' ? head.charCodeAt(0) - 96 + 1 : head >= 'A' && head <= 'Z' ? 'Z'.charCodeAt(0) - head.charCodeAt(0) + 2 : 0;

/** A fractional-indexing order key as Excalidraw accepts it: valid integer part, no trailing 0 in the fraction. */
export function isOrderKey(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 128 || !KEY.test(value)) return false;
  const length = integerLength(value[0]!);
  if (value.length < length) return false;
  const fraction = value.slice(length);
  return !fraction.endsWith('0') && value !== 'A' + '0'.repeat(26);
}
/** The smallest integer key above `key` ("a0" → "a1", "az" → "b00"). */
export function nextOrderKey(key: string | undefined): string {
  if (!key || !isOrderKey(key) || key[0]! < 'a') return 'a0';
  const length = integerLength(key[0]!);
  const digits = key.slice(1, length).split('');
  for (let position = digits.length - 1; position >= 0; position--) {
    const next = DIGITS.indexOf(digits[position]!) + 1;
    if (next < DIGITS.length) { digits[position] = DIGITS[next]!; return key[0] + digits.join(''); }
    digits[position] = '0';
  }
  if (key[0] === 'z') throw new Error('Drawing order keys exhausted.');
  return String.fromCharCode(key.charCodeAt(0) + 1) + '0'.repeat(length);
}

/** FNV-1a: a stable nonce for legacy elements, so every load agrees without a write. */
function stableNonce(id: string): number {
  let value = 0x811c9dc5;
  for (let position = 0; position < id.length; position++) { value ^= id.charCodeAt(position); value = Math.imul(value, 0x01000193) >>> 0; }
  return value & 0x7fffffff;
}
export const newVersionNonce = () => randomInt(0, 2 ** 31 - 1);
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const versionNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1;

/** Accepts an element sent by a live client; refuses anything the merge rule cannot order. */
export function isDrawingElement(value: unknown): value is DrawingElement {
  return object(value) && typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 200
    && versionNumber(value.version) && Number.isSafeInteger(value.versionNonce)
    && (value.isDeleted === undefined || typeof value.isDeleted === 'boolean')
    && (value.index === undefined || value.index === null || isOrderKey(value.index));
}

/**
 * Restore semantics for stored elements: fill a missing `version`/`versionNonce`,
 * drop non-objects and duplicate ids (last wins, as Excalidraw does), and assign
 * integer order keys in file order when any key is missing or out of order.
 */
export function normalizeDrawingElements(input: unknown[], options: { reorder?: boolean } = {}): { elements: DrawingElement[]; changed: boolean } {
  let changed = false;
  const byId = new Map<string, DrawingElement>();
  input.forEach((raw, position) => {
    if (!object(raw)) { changed = true; return; }
    const element = { ...raw } as DrawingElement;
    if (typeof element.id !== 'string' || !element.id || element.id.length > 200) { element.id = 'jumpybrain-' + position; changed = true; }
    if (!versionNumber(element.version)) { element.version = 1; changed = true; }
    if (!Number.isSafeInteger(element.versionNonce)) { element.versionNonce = stableNonce(element.id); changed = true; }
    if (byId.has(element.id)) { byId.delete(element.id); changed = true; }
    byId.set(element.id, element);
  });
  const elements = [...byId.values()];
  if (options.reorder === false) return { elements, changed };
  let previous = '';
  const ordered = elements.every(element => { const ok = isOrderKey(element.index) && element.index > previous; if (ok) previous = element.index as string; return ok; });
  if (!ordered) {
    let key: string | undefined;
    for (const element of elements) { key = nextOrderKey(key); element.index = key; }
    changed = true;
  }
  return { elements, changed };
}

/** Excalidraw's `shouldDiscardRemoteElement`, from the side of the stored element. */
export function incomingWins(stored: DrawingElement | undefined, incoming: DrawingElement): boolean {
  if (!stored) return true;
  if (stored.version !== incoming.version) return incoming.version > stored.version;
  return incoming.versionNonce < stored.versionNonce;
}

/**
 * A deleted element keeps only what merging and Excalidraw's restore need, so
 * deletions never grow a room or its snapshot. A later edit with a higher
 * version brings the whole element back.
 */
export function tombstone(element: DrawingElement): DrawingElement {
  const { id, type, version, versionNonce, index, updated } = element;
  return { id, type, version, versionNonce, isDeleted: true, ...(index !== undefined ? { index } : {}), ...(updated !== undefined ? { updated } : {}) };
}

/** Applies incoming elements to the stored map; returns only those that changed it. */
export function mergeDrawingElements(stored: Map<string, DrawingElement>, incoming: readonly DrawingElement[]): DrawingElement[] {
  const accepted = new Map<string, DrawingElement>();
  for (const raw of incoming) {
    if (!incomingWins(stored.get(raw.id), raw)) continue;
    const element = raw.isDeleted ? tombstone(raw) : raw;
    stored.set(element.id, element);
    accepted.set(element.id, element);
  }
  return [...accepted.values()];
}

/** Excalidraw's `orderByFractionalIndex`: index, then id; unordered elements last. */
export function orderDrawingElements<T extends DrawingElement>(elements: Iterable<T>): T[] {
  return [...elements].sort((a, b) => {
    const left = isOrderKey(a.index) ? a.index : null, right = isOrderKey(b.index) ? b.index : null;
    if (left === null || right === null) return left === right ? (a.id < b.id ? -1 : 1) : left === null ? 1 : -1;
    return left < right ? -1 : left > right ? 1 : a.id < b.id ? -1 : 1;
  });
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (object(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value) ?? 'null';
}
/** What an element looks like, ignoring the bookkeeping a merge or an editor bumps. */
export function elementFingerprint(element: DrawingElement): string {
  const { version: _version, versionNonce: _nonce, updated: _updated, ...content } = element;
  return createHash('sha256').update(canonical(content)).digest('base64url');
}
/** The base of later three-way merges: fingerprints of the non-deleted elements of a written scene. */
export function drawingBase(elements: Iterable<DrawingElement>): DrawingBase {
  const base: DrawingBase = new Map();
  for (const element of elements) if (!element.isDeleted) base.set(element.id, elementFingerprint(element));
  return base;
}

/**
 * Turns a whole-scene write (an agent's `drawings update`, an HTTP PUT, an
 * external file edit) into element changes against the live map. `base` is the
 * scene the writer started from: elements it changed or added win with a
 * bumped version, elements it removed become tombstones, and elements it
 * carried unchanged leave newer live edits alone.
 */
export function diffDrawingScene(stored: Map<string, DrawingElement>, base: DrawingBase, scene: unknown[]): DrawingElement[] {
  const { elements } = normalizeDrawingElements(scene, { reorder: false });
  const present = elements.filter(element => !element.isDeleted);
  const changes: DrawingElement[] = [];
  const keys = new Set([...stored.values()].map(element => element.index).filter(isOrderKey));
  let top = [...keys].sort().at(-1);
  for (const element of present) {
    const fingerprint = elementFingerprint(element);
    if (base.get(element.id) === fingerprint) continue;
    const current = stored.get(element.id);
    if (current && !current.isDeleted && elementFingerprint(current) === fingerprint) continue;
    const next: DrawingElement = { ...element, isDeleted: false, version: Math.max(current?.version ?? 0, element.version) + 1, versionNonce: newVersionNonce() };
    // New elements keep a key only if it still sorts; otherwise they go on top.
    if (!current && !base.has(element.id)) {
      if (!isOrderKey(next.index) || keys.has(next.index)) { top = nextOrderKey(top); next.index = top; }
      keys.add(next.index as string);
    } else if (current) next.index = isOrderKey(element.index) ? element.index : current.index;
    changes.push(next);
  }
  const kept = new Set(present.map(element => element.id));
  for (const id of base.keys()) {
    const current = stored.get(id);
    if (kept.has(id) || !current || current.isDeleted) continue;
    changes.push({ ...current, isDeleted: true, version: current.version + 1, versionNonce: newVersionNonce() });
  }
  return changes;
}
