import path from 'node:path';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';

// Refusals the user may override with "Quit anyway": a tab that holds unsaved or
// unfinished work, a tab that did not answer, or a local service that did not respond.
const BLOCKED = new Set(['save_blocked', 'save_timeout', 'tab_left', 'timeout']);
export const blockedQuit = (error) => BLOCKED.has(error?.code);

// One plain line per tab that held the barrier. Titles come from the user's own
// local editor and are shown only in this dialog, never logged.
export function describeBlockedQuit(error) {
  const tabs = Array.isArray(error?.details?.tabs) ? error.details.tabs : [];
  if (!tabs.length) return error?.code === 'timeout' ? ['The local service did not respond.'] : ['An editor window could not confirm its save.'];
  const lines = tabs.map((tab) => {
    const name = typeof tab?.title === 'string' && tab.title ? '“' + tab.title + '”' : '';
    switch (tab?.reason) {
      case 'tab_unresponsive': return 'An editor window did not respond.';
      case 'tab_left': return 'An editor window closed before confirming its save.';
      case 'drawing_unsaved': return 'A drawing has changes that are not saved yet.';
      case 'unsaved': return (name || 'A note') + ' has changes that are not saved yet.';
      default: return (name ? 'The window showing ' + name : 'An editor window') + ' is still finishing an action.';
    }
  });
  return [...new Set(lines)].slice(0, 5);
}

const RECOVERY_INDEX = 'pending.json';
const fileTitle = (value) => String(value || 'Untitled').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Untitled';
const pad = (value) => String(value).padStart(2, '0');
// Keep each unsaved draft as a plain Markdown copy outside the brain, so nothing
// changes canonical notes, indexes or agents. Returns the written file names.
export async function writeRecoveredDrafts(directory, drafts, now = new Date()) {
  const usable = (Array.isArray(drafts) ? drafts : []).filter((draft) => draft && typeof draft.body === 'string'
    && (draft.body.trim() || (typeof draft.title === 'string' && draft.title !== draft.savedTitle)));
  if (!usable.length) return [];
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
  const written = [];
  for (const draft of usable) {
    const title = String(draft.title || draft.savedTitle || '');
    let name = `${stamp} ${fileTitle(title)}.md`;
    for (let index = 2; written.includes(name); index++) name = `${stamp} ${fileTitle(title)} ${index}.md`;
    const facts = [`Unsaved draft of “${title || 'Untitled'}”, kept by jumpyBrain when it quit on ${stamp.replace(/\./g, ':')}.`];
    if (draft.brain) facts.push(`Brain: ${draft.brain}.`);
    if (draft.documentId) facts.push(`Note ID: ${draft.documentId}.`);
    if (draft.savedTitle && title && draft.savedTitle !== title) facts.push(`Saved page name: “${draft.savedTitle}”.`);
    facts.push('Open the note in jumpyBrain and choose Recover draft, or copy the text below back into it.');
    const header = '<!--\n' + facts.join('\n').replace(/--/g, '- -') + '\n-->\n\n';
    await writeFile(path.join(directory, name), header + draft.body, { mode: 0o600, flag: 'wx' });
    written.push(name);
  }
  await writeFile(path.join(directory, RECOVERY_INDEX), JSON.stringify({ version: 1, at: now.toISOString(), files: written }), { mode: 0o600 });
  return written;
}
// Recovered drafts not yet offered after a "Quit anyway". Offering clears the marker;
// the copies themselves stay until the user removes them.
export async function takeRecoveredDrafts(directory) {
  const index = path.join(directory, RECOVERY_INDEX);
  let pending;
  try { pending = JSON.parse(await readFile(index, 'utf8')); } catch { return []; }
  await rm(index, { force: true });
  return Array.isArray(pending?.files) ? pending.files.filter((file) => typeof file === 'string') : [];
}

// Testable save-before-stop policy. Window closure is separate from application quit.
// When the save barrier cannot confirm every tab, the user decides: show the work,
// cancel, or quit anyway after unsaved text was preserved.
export function createQuitFlow({ getHost, control, closeWindows, cancelClose, flush, beforeStop = async () => {}, exit, showError,
  resolveBlocked = async () => 'cancel', onBlocked = async () => {}, preserveDrafts = async () => {}, forceCloseWindows = async () => {},
  beforeForcedStop = async () => {} }) {
  let pending = null;
  return () => pending ??= (async () => {
    const host = getHost();
    let lease, forced = false;
    try {
      if (host?.isAlive()) {
        try {
          const result = await control(host.connection, 'shutdown', { action: 'prepare' });
          if (typeof result.id !== 'string' || !result.id) throw new Error('The local service did not confirm a safe shutdown.');
          lease = result.id;
        } catch (error) {
          if (!blockedQuit(error)) throw error;
          const choice = await resolveBlocked(error);
          if (choice !== 'quit') {
            await cancelClose();
            await onBlocked(error, choice);
            return;
          }
          forced = true;
        }
      }
      if (forced) {
        // Preserve first: a renderer that does not answer still has its stored draft.
        await preserveDrafts();
        // Bounded: the service may be the part that stopped answering.
        await control(host.connection, 'shutdown', { action: 'force' }, { timeoutMs: 3000 }).catch(() => {});
        await forceCloseWindows();
        await beforeForcedStop();
      } else if (!await closeWindows()) {
        if (lease) await control(host.connection, 'shutdown', { action: 'cancel', id: lease });
        await cancelClose(); return;
      }
      await flush(forced);
      // A slow unload dialog may outlive the preparation lease. Revalidate and
      // hold admission closed before stopping; never assume a stale save barrier.
      if (lease) await control(host.connection, 'shutdown', { action: 'commit', id: lease });
      // After "Quit anyway" the windows are gone; an updater refusal must not strand the app.
      if (forced) await beforeStop().catch(() => {}); else await beforeStop();
      await host?.stop();
      exit();
    } catch (error) {
      if (lease && host?.isAlive()) await control(host.connection, 'shutdown', { action: 'cancel', id: lease }).catch(() => {});
      let failure = error;
      try { await cancelClose(); } catch (cancelError) { failure = cancelError; }
      await showError(failure);
    } finally { pending = null; }
  })();
}
