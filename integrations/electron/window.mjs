import { installStarterPin } from './starter-pin.mjs';
import { createSystemMessages } from './system-messages.mjs';
import { BrowserWindow, dialog, Menu, MenuItem, shell } from 'electron';
import { fileURLToPath } from 'node:url';
import { mountInlineUpdates, nativeUpdateAction } from './update-inline.mjs';
import { isAppNavigation, isDrawingFrameNavigation, isExternalWebLink, isFeedbackMailto, isFeedbackDownload } from './host.mjs';
import { installBackNavigation } from './back-navigation.mjs';

const editorOrigins = new WeakMap();
const windowChrome = new WeakMap();
// Native traffic lights keep their size when the app zooms. Keep them centred on the zoomed
// 48px header (y=18 at 100%) and tell the shell the zoom so it can keep their 76pt inset.
const nativeButtonPosition = zoomFactor => ({ x: 16, y: Math.round(18 + 24 * (zoomFactor - 1)) });

export function createEditorWindow({ origin, key }, { confirmClose, openFeedbackEmail = (url) => shell.openExternal(url), openExternalLink = (url) => shell.openExternal(url), diagnostics, updater, starterPage } = {}) {
  const window = new BrowserWindow({
    title: 'jumpyBrain', icon: fileURLToPath(new URL('./assets/app-icon.png', import.meta.url)), width: 1200, height: 860, minWidth: 480, minHeight: 480,
    show: false, backgroundColor: '#f7f4ed',
    // Keep real macOS traffic lights while extending the Ember surface to the top.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 16, y: 18 } } : {}),
    webPreferences: {
      partition: 'persist:jumpybrain-electron-prototype',
      spellcheck: false,
      nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, webviewTag: false, navigateOnDragDrop: false,
    },
  });
  const contents = window.webContents;
  editorOrigins.set(contents, origin);
  // Host-owned presentation only: no preload, renderer native capability or browser inset.
  async function publishWindowChrome() {
    if (process.platform !== 'darwin' || window.isDestroyed() || contents.isDestroyed() || !isAppNavigation(contents.getURL(), origin)) return;
    // Chromium keeps zoom per origin, so a reopened or reloaded window can start zoomed.
    const zoom = contents.getZoomFactor();
    if (!window.isFullScreen()) window.setWindowButtonPosition(nativeButtonPosition(zoom));
    try { await contents.executeJavaScript(`document.documentElement.dataset.nativeMac = "true"; document.documentElement.style.setProperty("--native-zoom", "${Number(zoom)}");`); }
    catch { /* A reload or destroyed renderer will receive its own DOM-ready event. */ }
  }
  windowChrome.set(contents, publishWindowChrome);
  contents.on('dom-ready', () => { void publishWindowChrome(); });
  window.on('leave-full-screen', () => { void publishWindowChrome(); });
  const notify = createSystemMessages({ getWindow: () => window, getOrigin: () => origin,
    fallback: options => dialog.showMessageBox(window, options) });
  installBackNavigation(window, origin);
  const record = (code, details = {}) => diagnostics?.record({ operation: 'renderer', severity: 'error', outcome: 'failed', code, ...details });
  contents.on('render-process-gone', (_event, details) => record(details.reason, { exitCode: details.exitCode }));
  contents.on('unresponsive', () => record('unresponsive'));
  contents.on('did-fail-load', (_event, _code, _description, _url, isMainFrame) => { if (isMainFrame) record('load_failed'); });
  let updatePolling = false, updateActing = false, updateGeneration = 0;
  async function publishUpdate() {
    if (!updater || updatePolling || updateActing || contents.isDestroyed() || !isAppNavigation(contents.getURL(), origin)) return;
    updatePolling = true;
    const generation = updateGeneration;
    try {
      const state = await updater.snapshot();
      if (generation === updateGeneration && !updateActing && !contents.isDestroyed() && isAppNavigation(contents.getURL(), origin)) {
        await contents.executeJavaScript(`(${mountInlineUpdates.toString()})(); document.dispatchEvent(new CustomEvent('jumpybrain-update-state', { detail: ${JSON.stringify(state).replaceAll('<', '\\u003c')} }));`);
      }
    } catch { /* Navigation/destruction is allowed while preparing. */ }
    finally { updatePolling = false; }
  }
  contents.on('did-finish-load', () => {
    // The standalone admin and Claude pages carry no editor bundle to compare.
    if (!['/admin', '/admin/claude', '/claude'].includes(new URL(contents.getURL(), origin).pathname)) void diagnostics?.checkRenderer(contents);
    void publishUpdate();
  });
  const updateTimer = updater ? setInterval(publishUpdate, 1000) : null;
  contents.once('destroyed', () => clearInterval(updateTimer));
  const session = contents.session;
  // The UI is served entirely by the installed gateway. It needs no external
  // network access, Node bridge, preload script, or remote frames (its one
  // subframe is the gateway's own drawing editor). The only
  // download is a bounded feedback email draft saved through the native dialog.
  // Preserve the existing Copy draft / Copy prompt actions. Never grant
  // programmatic clipboard reads or permissions to another origin/frame.
  session.setPermissionRequestHandler((requestContents, permission, callback, details) => {
    callback(requestContents === contents && permission === 'clipboard-sanitized-write'
      && details.isMainFrame && isAppNavigation(details.requestingUrl, origin));
  });
  session.setPermissionCheckHandler((requestContents, permission, requestingOrigin, details) =>
    requestContents === contents && permission === 'clipboard-sanitized-write'
      && details.isMainFrame && isAppNavigation(requestingOrigin, origin));
  session.webRequest.onBeforeRequest((details, callback) => {
    let allowed = false;
    try {
      const url = new URL(details.url), gateway = new URL(origin);
      const liveProtocol = gateway.protocol === 'http:' ? 'ws:' : gateway.protocol === 'https:' ? 'wss:' : null;
      allowed = url.origin === origin || Boolean(liveProtocol && details.resourceType === 'webSocket'
        && url.protocol === liveProtocol && url.host === gateway.host && url.pathname === '/ws'
        && !url.username && !url.password && !url.search && !url.hash
        && details.url === `${liveProtocol}//${gateway.host}/ws`);
    } catch { /* Deny. */ }
    callback({ cancel: !allowed });
  });
  const onDownload = (event, item, source) => {
    if (source !== contents || !isAppNavigation(contents.getURL(), origin)
      || !isFeedbackDownload({ url: item.getURL(), filename: item.getFilename(), mime: item.getMimeType(), size: item.getTotalBytes() }, origin)) event.preventDefault();
  };
  session.on('will-download', onDownload);
  contents.once('destroyed', () => session.removeListener('will-download', onDownload));
  contents.setWindowOpenHandler(({ url } = {}) => {
    if (isAppNavigation(contents.getURL(), origin) && isExternalWebLink(url, origin)) {
      void Promise.resolve().then(() => openExternalLink(url)).catch(() => notify({ source: 'external-link', severity: 'error',
        text: 'Could not open this link. Try again in your browser.' }));
    }
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    const action = nativeUpdateAction(url);
    if (action && updater && isAppNavigation(contents.getURL(), origin)) {
      event.preventDefault();
      if (updateActing) return;
      updateActing = true; updateGeneration++;
      void (async () => {
        try {
          const current = await updater.snapshot();
          if (!current.actions?.includes(action)) return;
          if (action === 'log') { const file = updater.logPath(); if (file) shell.showItemInFolder(file); }
          else await updater.action(action);
        } finally { updateActing = false; void publishUpdate(); }
      })().catch(() => notify({ source: 'desktop-update-action', text: 'The update action could not be completed. Check Updates and try again.' }));
      return;
    }
    if (isFeedbackMailto(url) && isAppNavigation(contents.getURL(), origin)) {
      event.preventDefault();
      void openFeedbackEmail(url).catch(() => notify({ source: 'feedback-email', severity: 'error',
        text: 'Could not open an email app. Download the feedback email draft, or email jumpybrain@agentmail.to manually.' }));
      return;
    }
    if (!isAppNavigation(url, origin)) event.preventDefault();
  });
  contents.on('will-frame-navigate', (event) => {
    // One same-origin subframe is allowed: the drawing editor, opened by an app page.
    if (!event.isMainFrame && isDrawingFrameNavigation(event.url, origin) && isAppNavigation(contents.getURL(), origin)) return;
    if (!event.isMainFrame || (!isAppNavigation(event.url, origin) && !isFeedbackMailto(event.url) && !(updater && nativeUpdateAction(event.url)))) event.preventDefault();
  });
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('will-prevent-unload', (event) => {
    const discard = confirmClose ? confirmClose() : dialog.showMessageBoxSync(window, {
      type: 'warning', title: 'Keep your draft?',
      message: 'This note has changes that are not confirmed saved.',
      detail: 'Keep editing to let saving finish or copy your draft. Closing now can lose those changes.',
      buttons: ['Keep editing', 'Close and discard changes'], defaultId: 0, cancelId: 0,
      noLink: true,
    }) === 1;
    // Electron uses preventDefault here to override the page's unload veto.
    if (discard) event.preventDefault();
    else window.emit('close-cancelled');
  });
  window.once('ready-to-show', async () => {
    await publishWindowChrome();
    if (!window.isDestroyed()) window.show();
  });
  // This is the existing Chrome bootstrap. Its own script removes the fragment
  // immediately, then exchanges the token for the gateway's HttpOnly cookie.
  const loaded = window.loadURL(`${origin}/#companion=${key}`).then(async () => {
    if (starterPage) await contents.executeJavaScript(`(${installStarterPin.toString()})(${JSON.stringify(starterPage).replaceAll("<", "\\u003c")})`);
  });
  return { window, loaded };
}

export function setApplicationMenu({ app, getWindow, reconnect, settings, updates }) {
  // Electron's zoom roles cannot report changes, so zoom here (same half-level steps) and
  // realign every editor window: windows on the same origin share Chromium's zoom level.
  const zoom = direction => (_item, focusedWindow) => {
    const contents = (focusedWindow ?? BrowserWindow.getFocusedWindow() ?? getWindow())?.webContents;
    if (!contents || contents.isDestroyed()) return;
    contents.setZoomLevel(direction === 'reset' ? 0 : contents.getZoomLevel() + (direction === 'in' ? 0.5 : -0.5));
    for (const window of BrowserWindow.getAllWindows()) void windowChrome.get(window.webContents)?.();
  };
  let menu = Menu.buildFromTemplate([
    { label: 'jumpyBrain', submenu: [
      { label: 'About jumpyBrain', click: () => app.showAboutPanel() },
      ...(updates ? [{ label: 'Check for updates…', click: updates }] : []),
      { type: 'separator' },
      { label: 'Settings…', accelerator: 'CommandOrControl+,', click: () => {
        if (settings) { settings(); return; }
        const window = getWindow();
        if (window) void window.webContents.executeJavaScript('document.getElementById("open-connection")?.click()');
      } },
      { type: 'separator' }, { role: 'services' }, { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' }, { label: 'Quit jumpyBrain', accelerator: 'CommandOrControl+Q', click: () => app.quit() },
    ] },
    { label: 'File', submenu: [
      { label: 'Open Window', accelerator: 'CommandOrControl+N', click: reconnect },
      { type: 'separator' }, { role: 'close' },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
      { label: 'Actual Size', accelerator: 'CommandOrControl+0', click: zoom('reset') },
      { label: 'Zoom In', accelerator: 'CommandOrControl+Plus', click: zoom('in') },
      { label: 'Zoom Out', accelerator: 'CommandOrControl+-', click: zoom('out') },
      { type: 'separator' }, { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
  ]);
  // Extend Electron's platform menu so native edit/speech/writing roles survive.
  const editParent = menu.items.find(item => item.role?.toLowerCase() === 'editmenu');
  const editItems = editParent?.submenu.items.map(original => {
    const action = original.role?.toLowerCase();
    if (action !== 'undo' && action !== 'redo') return original;
    return new MenuItem({ label: original.label,
      accelerator: action === 'undo' ? 'CommandOrControl+Z' : 'CommandOrControl+Shift+Z',
      click: (_item, focusedWindow) => {
        const window = focusedWindow ?? BrowserWindow.getFocusedWindow();
        const contents = window?.webContents;
        const fallback = () => {
          if (process.platform === 'darwin') Menu.sendActionToFirstResponder(action + ':');
          else if (contents && !contents.isDestroyed()) contents[action]();
        };
        const origin = contents && editorOrigins.get(contents);
        if (!origin || contents.isDestroyed() || !isAppNavigation(contents.getURL(), origin)) { fallback(); return; }
        // Only the focused editor can claim this user command. Inputs, dialogs
        // and native controls keep their platform editing history.
        void contents.executeJavaScript(`!document.activeElement.dispatchEvent(new CustomEvent('jumpybrain:history', {bubbles:true,cancelable:true,detail:${JSON.stringify(action)}}))`, true)
          .then(handled => { if (!handled) fallback(); }, fallback);
      },
    });
  });
  if (editParent) menu = Menu.buildFromTemplate(menu.items.map(item => item === editParent
    ? {role:'editMenu',label:item.label,submenu:Menu.buildFromTemplate(editItems)} : item));
  const edit = menu.items.find(item => item.role?.toLowerCase() === 'editmenu')?.submenu;
  edit?.append(new MenuItem({ type: 'separator' }));
  edit?.append(new MenuItem({ label: 'Find in Note…', accelerator: 'CommandOrControl+F', click: () => {
    const window = getWindow();
    if (window) void window.webContents.executeJavaScript('document.dispatchEvent(new Event("jumpybrain:find"))');
  } }));
  Menu.setApplicationMenu(menu);
}
