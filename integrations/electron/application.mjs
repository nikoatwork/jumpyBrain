import { createSystemMessages } from './system-messages.mjs';
import { app, BrowserWindow, dialog, Menu, Tray, nativeImage, shell } from 'electron';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { bundledHost, startDesktopHost, desktopControl } from './desktop-host.mjs';
import { createQuitFlow, describeBlockedQuit, writeRecoveredDrafts, takeRecoveredDrafts } from './lifecycle.mjs';
import { loginEnabled, setLoginEnabled } from './login.mjs';
import { createEditorWindow, setApplicationMenu } from './window.mjs';
import { startElectronDiagnostics } from './diagnostics.mjs';
import { createOnboardingWindow } from './onboarding.mjs';
import { setupComplete, finishSetup, desktopStartupMessage } from './setup.mjs';
import { createDesktopUpdater, startUpdatePolling } from './updater.mjs';
import { createUpdateWindow } from './update-window.mjs';
import { serveDesktopUpdates } from './update-control.mjs';
import { acceptInvite } from './invite-handoff.mjs';

export function startDesktopApplication({ resourceDirectory, userData, background = process.argv.includes('--background'), updaterOptions = {} } = {}) {
const resources = resourceDirectory ?? (app.isPackaged ? process.resourcesPath : fileURLToPath(new URL('../../.local-pack/desktop/jumpyBrain.app/Contents/Resources', import.meta.url)));
app.setName('jumpyBrain');
app.setAboutPanelOptions({ applicationName: 'jumpyBrain', applicationVersion: app.getVersion(), copyright: 'Your thoughts, connected. Markdown stays yours.' });
// Preserve the existing Electron editor preferences and first-run state.
const installedPaths = app.isPackaged ? JSON.parse(readFileSync(path.join(resources, 'desktop.json'), 'utf8')) : {};
const configuredUserData = installedPaths.userDataDirectory;
const configuredHome = installedPaths.homeDirectory;
if (configuredHome !== undefined && !path.isAbsolute(configuredHome)) throw new Error('Invalid installed home directory.');
if (configuredUserData !== undefined && !path.isAbsolute(configuredUserData)) throw new Error('Invalid installed app data directory.');
app.setPath('userData', userData ?? configuredUserData ?? path.join(app.getPath('appData'), 'jumpyBrain Electron Prototype'));
let window = null, opening = false, host = null, starting = null, config = null;
const notify = createSystemMessages({ getWindow: () => window, getOrigin: () => host?.connection?.origin,
  fallback: options => dialog.showMessageBox(options) });
let startupError = null;
let diagnostics = null, tray = null, healthTimer = null, polling = false, closeUpdateControl = null, stopUpdatePolling = null;
let quitting = false, quitReady = false, status = 'Starting…';
const updater = createDesktopUpdater({ resources, appVersion: app.getVersion(), ...(configuredHome ? { home: configuredHome } : {}), ...updaterOptions, onRestart: () => app.quit() });
const updateInstance = process.env.JUMPYBRAIN_UPDATE_INSTANCE;
delete process.env.JUMPYBRAIN_UPDATE_INSTANCE;
let updateWindow = null;
function openRecovery() {
  if (quitting) return;
  if (updateWindow && !updateWindow.isDestroyed()) { updateWindow.show(); updateWindow.focus(); return; }
  updateWindow = createUpdateWindow(updater);
  updateWindow.once('closed', () => { updateWindow = null; });
}
async function openUpdates() {
  if (quitting) return;
  if (await updater.blocksStartup(updateInstance)) { openRecovery(); return; }
  await openEditor();
  await updater.action('check');
}
process.on('uncaughtExceptionMonitor', () => { diagnostics?.record({ operation: 'exception', severity: 'error', outcome: 'failed', code: 'error' }); void diagnostics?.flush(); });

async function ensureHost() {
  if (await updater.blocksStartup(updateInstance)) throw new Error('An installation is pending. Open Updates to finish or recover it.');
  if (host?.isAlive()) return host;
  return starting ??= (async () => {
    startupError = null;
    config = await bundledHost(resources);
    diagnostics ??= await startElectronDiagnostics(config, { directory: app.getPath('userData'), version: app.getVersion() }).catch(() => null);
    host = await startDesktopHost(config, { ...(updateInstance ? { instance: updateInstance } : {}), onExit: () => { status = 'Local service stopped'; void refreshTray(); } });
    diagnostics?.connect(host.connection);
    return host;
  })().catch((error) => { startupError = error; throw error; }).finally(() => { starting = null; });
}

async function openEditor(settings = false) {
  if (quitting) return;
  if (window && !window.isDestroyed()) {
    if (!host?.isAlive()) {
      try { await ensureHost(); } catch (error) { await showError(error); return; }
    }
    if (window.isMinimized()) window.restore();
    window.show(); window.focus();
    if (settings) await window.webContents.executeJavaScript('document.getElementById("open-connection")?.click()');
    return;
  }
  if (opening) return;
  opening = true;
  try {
    const { connection } = await ensureHost();
    if (quitting) return;
    let welcome;
    if (!await setupComplete(app.getPath('userData'))) {
      welcome = createOnboardingWindow(connection);
      window = welcome.window;
      window.once('closed', () => { if (window === welcome.window) window = null; });
      await welcome.loaded;
      if (!await welcome.completed || quitting) return;
    }
    const editor = createEditorWindow(connection, { diagnostics, updater, starterPage: welcome?.starterPage });
    window = editor.window;
    window.on('closed', () => { if (window === editor.window) window = null; });
    await editor.loaded;
    if (welcome) { await finishSetup(app.getPath('userData')); welcome.window.close(); }
    if (!recoveryOffered) { recoveryOffered = true; void offerRecoveredDrafts().catch(() => {}); }
    if (settings) await window.webContents.executeJavaScript('document.getElementById("open-connection")?.click()');
    if (!editor.window.isDestroyed()) await diagnostics?.checkRenderer(editor.window.webContents);
  } catch (error) {
    status = 'Local service unavailable';
    diagnostics?.record({ operation: 'startup', severity: 'error', outcome: 'failed', code: 'bootstrap_failed' });
    if (!quitting) await notify({ source: 'desktop-startup', text: desktopStartupMessage(error) });
  } finally { opening = false; void refreshTray(); }
}

async function refreshTray() {
  if (!tray || tray.isDestroyed()) return;
  let login = false;
  if (config && app.isPackaged) login = await loginEnabled(config.launchAgent, process.execPath).catch(() => false);
  if (tray.isDestroyed()) return;
  tray.setToolTip('jumpyBrain — ' + status);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: status, enabled: false }, { type: 'separator' },
    { label: 'Open jumpyBrain', enabled: !quitting, click: () => void openEditor() },
    { label: 'Settings…', enabled: !quitting, click: () => void openEditor(true) },
    { type: 'separator' },
    { label: 'Start at Login', type: 'checkbox', checked: login, enabled: !!config && app.isPackaged && !quitting,
      click: (item) => void setLoginEnabled(config.launchAgent, process.execPath, item.checked).then(refreshTray).catch(showError) },
    { label: 'Check for updates…', enabled: !quitting, click: openUpdates },
    { label: 'Show Logs', enabled: !!config, click: () => shell.showItemInFolder(path.join(config.supportDirectory, 'server.log')) },
    { type: 'separator' }, { label: 'Quit jumpyBrain', enabled: !quitting, click: () => app.quit() },
  ]));
}
const showError = async (error) => {
  const detail = error === startupError ? desktopStartupMessage(error) : error.message;
  await updater.reportRestartFailure(detail);
  if ((await updater.snapshot()).phase === 'ready' && window && !window.isDestroyed()) return;
  return notify({ source: 'desktop-operation', severity: 'warning', text: 'jumpyBrain is still running. ' + detail });
};

// Unsaved draft copies from "Quit anyway" live in app support, never in the brain.
const recoveryDirectory = () => config?.supportDirectory ? path.join(config.supportDirectory, 'Recovered drafts') : path.join(app.getPath('userData'), 'Recovered drafts');
const withTimeout = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
async function resolveBlocked(error) {
  const lines = describeBlockedQuit(error);
  const named = Array.isArray(error.details?.tabs) && error.details.tabs.some((tab) => tab?.title);
  diagnostics?.record({ operation: 'shutdown', severity: 'warn', outcome: 'failed', code: error.details?.reason ?? error.code ?? 'unknown' });
  const parent = window && !window.isDestroyed() ? window : undefined;
  const { response } = await dialog.showMessageBox(parent, {
    type: 'warning', title: 'Quit jumpyBrain', message: 'Some work is not saved yet',
    detail: lines.join('\n') + '\n\nQuit anyway first keeps a copy of any unsaved text in Recovered drafts, and the note offers it again as Recover draft.',
    buttons: [named ? 'Show note' : 'Show window', 'Quit anyway', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
  });
  return ['show', 'quit', 'cancel'][response] ?? 'cancel';
}
async function preserveDrafts() {
  const drafts = [];
  const windows = BrowserWindow.getAllWindows().filter((item) => !item.isDestroyed());
  for (const item of windows) {
    // Read-only and bounded: an unresponsive renderer keeps only its stored draft.
    try {
      const list = await withTimeout(item.webContents.executeJavaScript('typeof companionUnsavedDrafts === "function" ? companionUnsavedDrafts() : []'), 3000);
      if (Array.isArray(list)) drafts.push(...list.slice(0, 16));
    } catch { /* The editor's own stored draft remains. */ }
  }
  let written = [];
  try { written = await writeRecoveredDrafts(recoveryDirectory(), drafts); } catch { diagnostics?.record({ operation: 'shutdown', severity: 'error', outcome: 'failed', code: 'drafts_unavailable' }); }
  if (written.length) diagnostics?.record({ operation: 'shutdown', severity: 'info', outcome: 'ok', code: 'drafts_preserved' });
  // Write the editor's stored drafts to disk before the renderers go away.
  await Promise.all(windows.map((item) => withTimeout(item.webContents.session.flushStorageData(), 3000).catch(() => {})));
}
async function offerRecoveredDrafts() {
  const directory = recoveryDirectory();
  const files = await takeRecoveredDrafts(directory).catch(() => []);
  if (!files.length) return;
  const parent = window && !window.isDestroyed() ? window : undefined;
  const { response } = await dialog.showMessageBox(parent, {
    type: 'info', title: 'Recovered drafts', message: files.length === 1 ? 'jumpyBrain kept unsaved text from one note when it last quit.' : `jumpyBrain kept unsaved text from ${files.length} notes when it last quit.`,
    detail: 'Opening the note offers it as Recover draft. A plain copy is in Recovered drafts.',
    buttons: ['Show recovered drafts', 'Later'], defaultId: 0, cancelId: 1, noLink: true,
  });
  if (response === 0) shell.showItemInFolder(path.join(directory, files[0]));
}
let recoveryOffered = false;

const quit = createQuitFlow({
  getHost: () => host, control: desktopControl,
  closeWindows: async () => {
    const results = await Promise.all(BrowserWindow.getAllWindows().map((item) => new Promise((resolve) => {
      const closed = () => { cleanup(); resolve(true); };
      const cancelled = () => { cleanup(); resolve(false); };
      const timer = setTimeout(cancelled, 15000);
      const cleanup = () => { clearTimeout(timer); item.removeListener('closed', closed); item.removeListener('close-cancelled', cancelled); };
      item.once('closed', closed); item.once('close-cancelled', cancelled); item.close();
    })));
    return results.every(Boolean);
  },
  cancelClose: async () => { try { await updater.cancelRestart(); } finally { quitting = false; void refreshTray(); } },
  beforeStop: () => updater.beforeStop(),
  resolveBlocked,
  onBlocked: async (error, choice) => {
    await updater.reportRestartFailure('jumpyBrain is still running. ' + describeBlockedQuit(error).join(' '));
    if (choice === 'show') await openEditor();
  },
  preserveDrafts,
  // "Quit anyway" skips each window's draft prompt: its text was preserved above.
  forceCloseWindows: async () => { for (const item of BrowserWindow.getAllWindows()) if (!item.isDestroyed()) item.destroy(); },
  // A relaunch to apply an update never installs over work the barrier could not confirm.
  beforeForcedStop: () => updater.cancelRestart(),
  flush: async (forced) => { diagnostics?.record({ operation: 'shutdown', severity: forced ? 'warn' : 'info', outcome: 'ok', code: forced ? 'forced' : 'none' }); await diagnostics?.flush(); },
  exit: () => { void closeUpdateControl?.(); clearInterval(healthTimer); stopUpdatePolling?.(); tray?.destroy(); quitReady = true; app.quit(); }, showError,
});

// Invite links: the landing page opens jumpybrain://invite?…; accept once the local host runs.
// Registered before ready so a URL that launches the app is not lost.
let inviteQueue = Promise.resolve();
async function openInvite(url) {
  try {
    const { connection } = await ensureHost();
    const ask = async (options) => (await dialog.showMessageBox(window && !window.isDestroyed() ? window : undefined, { defaultId: 0, cancelId: 1, ...options })).response === 0;
    const state = await acceptInvite(url, { connection,
      confirm: ({ message, detail, action }) => ask({ type: 'question', message, detail, buttons: [action, 'Cancel'] }),
      retry: (error) => ask({ type: 'warning', message: 'Couldn’t open the brain yet', detail: error?.message || '', buttons: ['Try again', 'Cancel'] }) });
    if (!state) return;
    // A first-run invite is the setup: the welcome flow is skipped, the shared brain opens.
    if (!await setupComplete(app.getPath('userData'))) {
      await finishSetup(app.getPath('userData'));
      const welcome = window;
      // Let the welcome flow's own openEditor finish before opening the editor.
      if (welcome && !welcome.isDestroyed()) await new Promise((done) => { welcome.once('closed', () => setTimeout(done, 0)); welcome.close(); });
    }
    await openEditor();
  } catch (error) {
    await openEditor();
    await notify({ source: 'invite', severity: 'warning', text: error?.message || 'The invite could not be accepted. Open it again.' });
  }
}
app.on('open-url', (event, url) => {
  event.preventDefault();
  inviteQueue = inviteQueue.then(() => app.whenReady()).then(() => openInvite(url)).catch(() => {});
});
if (app.isPackaged) app.setAsDefaultProtocolClient('jumpybrain');

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('before-quit', (event) => {
    if (quitReady) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true; void refreshTray();
    void Promise.resolve(starting).catch(() => {}).then(quit);
  });
  app.on('window-all-closed', () => {});
  app.on('second-instance', (_event, argv) => { if (!argv.includes('--background')) void openEditor(); });
  app.on('activate', () => { if (app.isReady()) void openEditor(); });
  app.whenReady().then(async () => {
    // The closed-app CLI operation owns installation. Do not start a service or
    // acquire the app lock while it builds; its verified launch reopens us.
    if (!updateInstance && await updater.cliPreparationPending()) { app.exit(0); return; }
    const icon = nativeImage.createFromPath(path.join(resources, 'MenuBarBrain.png')).resize({ width: 18, height: 18 });
    icon.setTemplateImage(true); tray = new Tray(icon);
    setApplicationMenu({ app, getWindow: () => window, reconnect: () => void openEditor(), settings: () => void openEditor(true), updates: openUpdates });
    await refreshTray();
    closeUpdateControl = await serveDesktopUpdates(updaterOptions.home ?? configuredHome ?? app.getPath('home'), updater);
    if (await updater.blocksStartup(updateInstance)) { openRecovery(); return; }
    // Discovery is observational. Preparation always waits for an explicit
    // sidebar download action or the supported CLI update command.
    void updater.checkOnStartup().catch(() => {});
    stopUpdatePolling = startUpdatePolling(updater, () => !quitting);
    healthTimer = setInterval(async () => {
      if (polling || quitting || !host?.isAlive()) return;
      polling = true;
      try {
        const state = await desktopControl(host.connection, 'state', undefined, { timeoutMs: 2500 });
        status = `${String(state.active?.name || 'Choose a brain').replace(/[\r\n]/g, ' ').slice(0, 128)} · ${state.health === 'connected' ? 'Connected' : state.health === 'credential_unavailable' ? 'Access key unavailable' : 'Offline'}`;
      } catch { status = 'Local service unavailable'; }
      finally { polling = false; void refreshTray(); }
    }, 3000);
    if (background) {
      try { await ensureHost(); } catch { status = 'Local service unavailable'; await refreshTray(); }
    } else await openEditor();
  }).catch(async error => {
    startupError = error;
    status = 'Startup needs attention';
    const text = desktopStartupMessage(error);
    await notify({ source: 'desktop-startup', text }).catch(() => { console.error(text); });
    app.quit();
  });
}

return { openEditor, openUpdates, updater, quit: () => app.quit(), getHost: () => host, getTray: () => tray, getStartupError: () => startupError };
}
