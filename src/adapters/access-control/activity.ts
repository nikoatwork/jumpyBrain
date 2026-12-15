import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { AccessError, privateMode, privateStateDirectory, publishPrivateState, withPrivateStateLock } from "./state-files.js";

// Coarse last use per credential, observed on successful authorization from any client
// (browser, Mac app, CLI). Operational state in private `.jumpybrain/activity.json`, separate
// from access.json so that recording use never looks like an access change to watchers.

/** Last use is written at most this often per credential. */
export const ACTIVITY_INTERVAL_MS = 60 * 60 * 1000;
const MAX_ENTRIES = 2048, MAX_STATE_BYTES = 512 * 1024;
const KEY_ID = /^(?:[0-9a-f-]{36}|bootstrap:[0-9a-f]{16}|local-owner:[A-Za-z0-9_.:-]{1,160})$/;
const PERSON_KEY_ID = /^[0-9a-f-]{36}$/;
interface ActivityState { version: 1; lastUsed: Record<string, string>; }

export class ActivityStore {
  private rootPromise?: Promise<string>;
  private readonly rootArgument: string;
  private readonly now: () => number;
  /** What this process last wrote or read per credential, so most requests touch no file. */
  private known?: Map<string, number>;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  constructor(root: string, options: { now?: () => number } = {}) {
    this.rootArgument = path.resolve(root);
    this.now = options.now ?? Date.now;
  }
  private async paths() {
    const root = await (this.rootPromise ??= realpath(this.rootArgument)), directory = await privateStateDirectory(root);
    return { directory, file: path.join(directory, "activity.json") };
  }
  private async load(): Promise<ActivityState> {
    const { file } = await this.paths();
    let bytes: Buffer;
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !privateMode(stat.mode) || stat.size > MAX_STATE_BYTES)
        throw new AccessError("activity_state_unsafe", "Activity state must be a private regular file.");
      bytes = await readFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, lastUsed: {} };
      throw error;
    }
    try {
      const state = JSON.parse(bytes.toString("utf8")) as ActivityState;
      if (!state || state.version !== 1 || typeof state.lastUsed !== "object" || state.lastUsed === null || Array.isArray(state.lastUsed)) throw new Error();
      const entries = Object.entries(state.lastUsed);
      if (entries.length > MAX_ENTRIES || entries.some(([id, time]) => !KEY_ID.test(id) || typeof time !== "string" || !Number.isFinite(Date.parse(time)))) throw new Error();
      return state;
    } catch { throw new AccessError("activity_state_invalid", "Activity state is malformed; repair or remove it explicitly."); }
  }
  /**
   * Record that `id` was just used. Never throws: last use is advisory and must not fail a request.
   * Only issued per-person keys are recorded: the admin page shows last use for people, never for
   * deployment-managed bootstrap keys or the Mac app's local owner, so those requests write nothing.
   */
  observe(id: string): Promise<void> {
    if (this.closed || typeof id !== "string" || !PERSON_KEY_ID.test(id)) return Promise.resolve();
    const now = this.now(), seen = this.known?.get(id);
    if (seen !== undefined && now - seen < ACTIVITY_INTERVAL_MS) return Promise.resolve();
    const run = this.queue.then(() => this.write(id, now)).catch(() => {});
    this.queue = run;
    return run;
  }
  private async write(id: string, now: number) {
    if (!this.known) this.known = new Map(Object.entries((await this.load()).lastUsed).map(([key, time]) => [key, Date.parse(time)]));
    const seen = this.known.get(id);
    if (seen !== undefined && now - seen < ACTIVITY_INTERVAL_MS) return;
    const { directory, file } = await this.paths();
    await withPrivateStateLock(directory, "activity", async () => {
      const state = await this.load(), previous = Date.parse(state.lastUsed[id] ?? "");
      if (!(Number.isFinite(previous) && now - previous < ACTIVITY_INTERVAL_MS)) {
        state.lastUsed[id] = new Date(now).toISOString();
        // Bounded: the least recently used entries give way.
        const entries = Object.entries(state.lastUsed);
        if (entries.length > MAX_ENTRIES) state.lastUsed = Object.fromEntries(entries.sort((a, b) => Date.parse(b[1]) - Date.parse(a[1])).slice(0, MAX_ENTRIES));
        await publishPrivateState(directory, "activity", file, state);
      }
      this.known = new Map(Object.entries(state.lastUsed).map(([key, time]) => [key, Date.parse(time)]));
    });
  }
  /** Stop recording and wait for a write in progress, so a host never leaves one behind at shutdown. */
  close(): Promise<void> { this.closed = true; return this.queue.then(() => undefined, () => undefined); }
  /** Last use per credential ID; missing means never observed since tracking began. */
  async list(): Promise<Record<string, string>> {
    await this.queue;
    return { ...(await this.load()).lastUsed };
  }
}
