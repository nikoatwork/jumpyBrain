// Test-only native entrypoint, excluded from the app bundle. Never uses the installed app or personal brain.
import { app, Menu } from 'electron';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm, access } from 'node:fs/promises';
import path from 'node:path';
import { createEditorWindow, setApplicationMenu } from './window.mjs';
// Do not await app readiness at ESM top level: Electron waits for module
// evaluation before its ready event, so that would deadlock startup.
async function run() {
const config = JSON.parse(await readFile(process.env.JUMPYBRAIN_CHROME_FIXTURE, 'utf8'));
app.setPath('userData', config.userData);
app.on('window-all-closed', () => {});
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let window, closePrompts = 0;
const checks = [];
const js = source => window.webContents.executeJavaScript(source, true);
async function until(source) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) { if (await js(source)) return; await pause(40); }
  throw new Error('Timed out: ' + source);
}
async function navigate(url) {
  await js(`navigation.navigate(${JSON.stringify(url)})`);
  await until('!navigation.isBusy() && (state.view !== "note" || !!state.editor?.state.loaded) && (state.view !== "graph" || !!state.graph)');
}
async function screenshot(name) {
  await writeFile(path.join(config.screenshots, name + '.png'), (await window.webContents.capturePage()).toPNG());
}
async function click(id) {
  const p = await js(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return {x: Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}; })()`);
  for (const type of ['mouseDown', 'mouseUp']) window.webContents.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 });
  await pause(80);
}
function chord(keyCode, modifiers = ['meta']) {
  for (const type of ['keyDown', 'keyUp']) window.webContents.sendInputEvent({ type, keyCode, modifiers });
}
async function fullscreen(value) {
  const event = value ? 'enter-full-screen' : 'leave-full-screen';
  const changed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Native full-screen transition timed out')), 12000);
    window.once(event, () => { clearTimeout(timer); resolve(); });
  });
  window.setFullScreen(value); await changed; await pause(150);
}
try {
  await app.whenReady();
  const editor = createEditorWindow(config, { confirmClose: () => { closePrompts++; return false; } });
  window = editor.window; await editor.loaded;
  await until('typeof companionRegistered !== "undefined" && companionRegistered && !companionFrozen && document.documentElement.dataset.nativeMac === "true"');
  assert.deepEqual(window.getWindowButtonPosition(), { x: 16, y: 18 });
  const prefs = window.webContents.getLastWebPreferences();
  assert.equal(prefs.sandbox, true); assert.equal(prefs.contextIsolation, true); assert.equal(prefs.nodeIntegration, false);
  assert.equal(await js('typeof require'), 'undefined');
  // Deterministic indexed-search packet only. Note GETs, navigation, creation and saves remain real unless a save is deliberately blocked.
  await js(`window.chromeFixtureFetch = window.fetch; window.fetch = (url, options) => {
    if (String(url).endsWith('/memories/all/search')) return Promise.resolve(new Response(${JSON.stringify(JSON.stringify(config.search))}, {headers:{'Content-Type':'application/json'}}));
    return window.chromeFixtureFetch(url, options);
  };
  // Saves publish over the live socket: answer a blocked body edit with a rejection, as the collaboration fault injector does.
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    let message; try { message = JSON.parse(data); } catch { /* Not an RPC frame. */ }
    if (!window.chromeFixtureBlockSave || message?.id === undefined || message.method !== 'edit') return send.call(this, data);
    setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id: message.id, ok: false, error: { code: 'source_unavailable', message: 'Injected save failure' } }) })));
  }; true`);
  await until('document.querySelectorAll("#sidebar-recent a").length > 0');
  assert.equal(await js(`!!document.querySelector('[data-page-link="${config.ids[0]}"]')`), false);
  for (const width of [1200, 480]) {
    window.setSize(width, 860); await pause(120);
    for (const theme of ['light', 'dark']) {
      await js(`colorTheme.setPreference(${JSON.stringify(theme)})`);
      for (const [view, url] of [['home', '/'], ['note', '/?note=' + config.ids[9]], ['graph', '/graph']]) {
        await navigate(url);
        // Narrow navigation auto-collapses the sidebar; reopen it to check the expanded header.
        if (await js('document.documentElement.dataset.sidebarCollapsed === "true"')) await click('toggle-sidebar');
        assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
        const header = await js('(() => { const t=document.getElementById("toggle-sidebar"), b=document.getElementById("home-link"), r=t.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,right:b.getBoundingClientRect().right,headerRight:document.querySelector(".nav-brand").getBoundingClientRect().right,brand:b.textContent,weight:getComputedStyle(b).fontWeight,drag:getComputedStyle(document.querySelector(".nav-brand")).webkitAppRegion,noDrag:getComputedStyle(t).webkitAppRegion}; })()');
        assert.ok(header.x > 88, 'header group moves away from native controls: ' + JSON.stringify(header));
        assert.ok(Math.abs(header.right - header.headerRight) < 1, 'wordmark ends at the right content edge');
        // Narrow layouts use the 40px touch control size; either size stays centred in the 48px header.
        assert.equal(header.w, width > 680 ? 32 : 40); assert.equal(header.y, (48 - header.w) / 2);
        assert.equal(header.brand, 'jumpyBrain'); assert.equal(header.weight, '400');
        assert.equal(header.drag, 'drag'); assert.equal(header.noDrag, 'no-drag');
        await screenshot(`mac-${theme}-${width}-${view}`);
        await click('toggle-sidebar');
        assert.equal(await js('getComputedStyle(document.getElementById("app-sidebar")).display'), 'none');
        assert.equal(await js('document.getElementById("toggle-sidebar").getBoundingClientRect().x'), 88);
        await screenshot(`mac-${theme}-${width}-${view}-collapsed`);
        await click('toggle-sidebar');
      }
    }
  }
  checks.push('real sandboxed Mac window: native traffic-light position, draggable header/no-drag toggle, both themes, Home/note/graph at 1200/480, pointer collapse/expand');
  // App zoom through the production View menu. Rendered CSS px already normalize zoom, so ratios
  // must match 100%; native points are CSS px × zoom factor. Tolerances cover subpixel rounding.
  setApplicationMenu({ app, getWindow: () => window, reconnect: () => {} });
  const view = Menu.getApplicationMenu().items.find(item => item.label === 'View').submenu.items;
  async function zoom(...labels) {
    for (const label of labels) view.find(item => item.label === label && item.visible !== false).click(undefined, window, window.webContents);
    await pause(250);
    const geometry = await js(`(() => {
      const box = el => el.getBoundingClientRect(), center = el => box(el).top + box(el).height / 2;
      const rows = [...document.querySelectorAll('#sidebar-recent > li')].slice(0, 8), tools = [...document.querySelectorAll('.nav-tools > .sidebar-icon:not([hidden])')];
      const toggle = box(document.getElementById('toggle-sidebar')), height = rows[0] ? box(rows[0]).height : 0;
      return { narrow: matchMedia('(max-width: 680px)').matches, fits: document.documentElement.scrollWidth <= innerWidth,
        sidebar: box(document.getElementById('app-sidebar')).width, toggleLeft: toggle.left, toggleCenter: toggle.top + toggle.height / 2,
        rowGaps: rows.slice(1).map((row, i) => (box(row).top - box(rows[i]).bottom) / height),
        toolGaps: tools.slice(1).map((tool, i) => (box(tool).left - box(tools[i]).right) / box(tools[i]).width),
        iconToLabel: rows.map(row => (center(row.querySelector('.list-row-lead')) - center(row.querySelector('.list-row-title'))) / height) };
    })()`);
    const factor = window.webContents.getZoomFactor();
    return { ...geometry, factor, toggleLeftPt: geometry.toggleLeft * factor, lightOffset: geometry.toggleCenter * factor - (window.getWindowButtonPosition().y + 7) };
  }
  const close = (actual, expected, tolerance, message) => assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} vs ${expected}`);
  window.setSize(1200, 860); await navigate('/');
  const base = await zoom('Actual Size');
  assert.equal(base.factor, 1); assert.ok(base.rowGaps.length >= 4 && base.toolGaps.length >= 3);
  for (const [state, labels] of [['two steps in', ['Zoom In', 'Zoom In']], ['reset', ['Actual Size']], ['two steps out', ['Zoom Out', 'Zoom Out']], ['reset', ['Actual Size']]]) {
    const sample = await zoom(...labels);
    assert.equal(sample.narrow, false, state);
    for (const key of ['rowGaps', 'toolGaps', 'iconToLabel']) sample[key].forEach((value, i) => close(value, base[key][i], 0.01, `${state} ${key}[${i}]`));
    close(sample.lightOffset, base.lightOffset, 1, `${state}: traffic lights stay centred on the header`);
  }
  await js('document.getElementById("toggle-sidebar").click()');
  for (const [state, labels] of [['collapsed three steps out', ['Zoom Out', 'Zoom Out', 'Zoom Out']], ['collapsed two steps in', ['Actual Size', 'Zoom In', 'Zoom In']]]) {
    const sample = await zoom(...labels);
    close(sample.toggleLeftPt, 76 + 12 * sample.factor, 1, `${state}: toggle keeps its 76pt traffic-light inset`);
    close(sample.lightOffset, base.lightOffset, 1, `${state}: traffic lights stay centred on the toolbar`);
  }
  await zoom('Actual Size'); await js('document.getElementById("toggle-sidebar").click()');
  // Breakpoint transition: zoom narrows the CSS viewport into the narrow layout, and reset restores the chosen width.
  window.setSize(720, 860); await pause(200);
  const wide = await zoom('Actual Size'), narrow = await zoom('Zoom In', 'Zoom In');
  assert.equal(wide.narrow, false); assert.equal(narrow.narrow, true); assert.equal(narrow.fits, true);
  close(narrow.lightOffset, base.lightOffset, 1, 'narrow zoomed header stays centred on the traffic lights');
  const restored = await zoom('Actual Size');
  assert.equal(restored.narrow, false); close(restored.sidebar, wide.sidebar, 0.5, 'reset zoom restores the chosen sidebar width');
  checks.push('View menu zoom: sidebar gap/row, icon gap and icon-to-label ratios constant two steps in/out; traffic lights centred and 76pt inset when collapsed three steps out; zoom across the narrow breakpoint and back restores the sidebar width');
  window.setSize(1200, 860); await navigate('/');
  await fullscreen(true);
  await click('toggle-sidebar'); await screenshot('mac-fullscreen-collapsed');
  await click('toggle-sidebar'); await screenshot('mac-fullscreen-expanded');
  await fullscreen(false);
  window.minimize(); await pause(200); assert.equal(window.isMinimized(), true);
  window.restore(); window.show(); await pause(200); assert.equal(window.isMinimized(), false);
  checks.push('native API full-screen/collapse/restore and minimize/restore; physical traffic-light clicks and dragging remain manual');
  await click('open-search');
  await until('document.getElementById("note-search").open');
  await js('document.getElementById("note-search-input").focus()');
  await window.webContents.insertText('Outside sidebar');
  await until('document.getElementById("search-results").textContent.includes("Outside sidebar")');
  chord('Enter', []);
  await until(`state.editor?.state.documentId === ${JSON.stringify(config.ids[0])} && state.editor.state.loaded`);
  chord('k'); await until('document.getElementById("note-search").open');
  chord('Escape', []); await until('!document.getElementById("note-search").open');
  await click('new-note');
  await until('!creatingNote && !!state.editor?.state.loaded');
  const first = await js('state.editor.state.documentId');
  assert.ok(!config.ids.includes(first));
  chord('Enter');
  await until(`!creatingNote && !!state.editor?.state.loaded && state.editor.state.documentId !== ${JSON.stringify(first)}`);
  checks.push('global pointer search opens a canonical note absent from sidebar via deterministic search transport, Cmd+K and pointer/Cmd+Enter real note creation');
  await js('window.chromeFixtureBlockSave = true; document.getElementById("note-editor").focus()');
  await window.webContents.insertText(' Draft must survive chrome');
  await until('state.editor.state.saveStatus === "failed"');
  const draft = await js('richEditor.getMarkdown()');
  await click('new-note'); await until('!creatingNote');
  assert.equal(await js('richEditor.getMarkdown()'), draft);
  await click('toggle-sidebar'); await click('toggle-sidebar');
  window.close(); await pause(250);
  assert.equal(window.isDestroyed(), false); assert.equal(closePrompts, 1);
  assert.equal(await js('richEditor.getMarkdown()'), draft);
  await js('window.chromeFixtureBlockSave = false; document.getElementById("note-retry").click()');
  await until('state.editor.state.saveStatus === "saved" && !state.editor.state.dirty');
  const closed = new Promise(resolve => window.once('closed', resolve)); window.close(); await closed;
  assert.equal(app.isReady(), true, 'closing the editor leaves the fixture host running');
  const reopened = createEditorWindow(config); window = reopened.window; await reopened.loaded;
  await until('companionRegistered && document.documentElement.dataset.nativeMac === "true"');
  checks.push('failed-save New note and close guards preserve draft; Retry saves, editor close leaves host alive, reopen reestablishes native header');
  if (config.inspect) {
    // Keep a disposable production window available for native UI inspection.
    const complete = path.join(config.screenshots, 'inspection-complete');
    await rm(complete, { force: true });
    const events = [];
    let evidence = Promise.resolve();
    const record = (event, inspected) => {
      events.push({ event, ...(inspected.isDestroyed() ? {} : { bounds: inspected.getBounds(), minimized: inspected.isMinimized(), fullScreen: inspected.isFullScreen() }) });
      const snapshot = JSON.stringify(events);
      evidence = evidence.then(() => writeFile(path.join(config.screenshots, 'inspection-events.json'), snapshot));
    };
    const observe = inspected => {
      record('opened', inspected);
      for (const event of ['move', 'minimize', 'restore', 'enter-full-screen', 'leave-full-screen', 'closed']) inspected.on(event, () => record(event, inspected));
    };
    observe(window);
    setApplicationMenu({ app, getWindow: () => window?.isDestroyed() ? null : window, reconnect: () => {
      if (window && !window.isDestroyed()) { window.restore(); window.show(); return; }
      const editor = createEditorWindow(config); window = editor.window; observe(window);
      void editor.loaded.catch(error => console.error(error.message.split(config.key).join('[redacted]')));
    } });
    await writeFile(path.join(config.screenshots, 'inspection-ready.json'), JSON.stringify({ pid: process.pid, complete }));
    const deadline = Date.now() + 720000;
    while (true) {
      try { await access(complete); break; } catch { /* Released by the inspector after native checks. */ }
      if (Date.now() > deadline) throw new Error('Native inspection was not completed');
      await pause(250);
    }
    checks.push('disposable native window inspection completed; individual physical checks recorded in task evidence');
    await evidence;
    await rm(path.join(config.screenshots, 'inspection-ready.json'), { force: true });
  }
  await writeFile(config.result, JSON.stringify({ ok: true, checks }));
  app.exit(0);
} catch (error) {
  await writeFile(config.result, JSON.stringify({ ok: false, checks, error: error.message.split(config.key).join('[redacted]') }));
  console.error(error.message.split(config.key).join('[redacted]')); app.exit(1);
}
}
void run().catch(error => { console.error(error); app.exit(1); });
