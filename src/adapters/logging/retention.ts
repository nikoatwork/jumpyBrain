import { constants } from "node:fs";
import { lstat, open, readdir, unlink } from "node:fs/promises";
import path from "node:path";

/** Every jumpyBrain log expires after this, whether or not its writer ever runs again. */
export const LOG_RETENTION_MS = 7 * 86_400_000;
export const DIAGNOSTIC_SEGMENT = /^events-(\d{13})-[a-f0-9]{8}\.jsonl$/;
const TEXT_LOG = /^server-\d{4}-\d{2}-\d{2}\.log(?:\.previous)?$/;

const owned = (info: { uid: number }) => info.uid === process.getuid?.();
async function ownedDirectory(directory: string) {
  try { const info = await lstat(directory); return info.isDirectory() && owned(info); } catch { return false; }
}
// Deletes only this user's ordinary files whose exact name matches, judged by last
// write. Links, foreign files and anything unrecognized stay untouched.
async function expireFiles(directory: string, pattern: RegExp, before: number): Promise<number> {
  if (!await ownedDirectory(directory)) return 0;
  let removed = 0;
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    if (!pattern.test(name)) continue;
    const file = path.join(directory, name);
    try {
      const info = await lstat(file);
      if (info.isFile() && info.nlink === 1 && owned(info) && info.mtimeMs < before) { await unlink(file); removed++; }
    } catch { /* Another process may have expired it first. */ }
  }
  return removed;
}
/** Expired logs of one memory root. Never creates anything and never reads notes. */
export async function expireMemoryLogs(root: string, now = Date.now()): Promise<number> {
  const state = path.join(root, ".jumpybrain"), logs = path.join(state, "logs"), backend = path.join(state, "backend");
  if (!await ownedDirectory(state)) return 0;
  const before = now - LOG_RETENTION_MS;
  let removed = 0;
  if (await ownedDirectory(logs)) removed = await expireFiles(logs, TEXT_LOG, before) + await expireFiles(path.join(logs, "diagnostics"), DIAGNOSTIC_SEGMENT, before);
  if (await ownedDirectory(backend)) removed += await emptyExpired(path.join(backend, "backend.log"), before);
  return removed;
}
// A running backend holds this file open for appending, so empty it instead of unlinking it.
async function emptyExpired(file: string, before: number): Promise<number> {
  try {
    const handle = await open(file, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink !== 1 || !owned(info) || !info.size || info.mtimeMs >= before) return 0;
      await handle.truncate(0); return 1;
    } finally { await handle.close(); }
  } catch { return 0; }
}
/** Expired Mac app logs, including those of retired app versions that nothing writes any more. */
export async function expireAppLogs(directory: string, now = Date.now()): Promise<number> {
  if (!await ownedDirectory(directory)) return 0;
  const before = now - LOG_RETENTION_MS, diagnostics = path.join(directory, "diagnostics");
  let removed = await expireFiles(directory, /^companion\.log$/, before);
  if (await ownedDirectory(diagnostics)) for (const component of ["gateway", "electron"]) removed += await expireFiles(path.join(diagnostics, component), DIAGNOSTIC_SEGMENT, before);
  // The updater of older versions left its logs in one folder per update.
  for (const name of await readdir(directory).catch(() => [] as string[]))
    if (/^update-[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/.test(name)) removed += await expireFiles(path.join(directory, name), /^(?:update|launcher)\.log$/, before);
  return removed;
}
/** Runs now and once a day while the host process lives; never keeps it alive. */
export function startLogRetention(expire: () => Promise<unknown>, intervalMs = 86_400_000): { stop(): Promise<void> } {
  let running: Promise<void> = Promise.resolve();
  const run = () => { running = running.then(async () => { try { await expire(); } catch { /* Cleanup never affects the host. */ } }); };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return { async stop() { clearInterval(timer); await running; } };
}
