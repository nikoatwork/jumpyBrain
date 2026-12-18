// Test-only entrypoint: production application lifecycle, disposable host resources.
import { app, BrowserWindow, dialog, Menu, shell } from 'electron';
import assert from 'node:assert/strict';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { startDesktopApplication } from './application.mjs';
import { desktopControl } from './desktop-host.mjs';
const fixture = JSON.parse(await readFile(process.env.JUMPYBRAIN_UNIFIED_SMOKE, 'utf8'));
let failure, messages = [], stage = 'startup';
const mark = (value) => { stage = value; console.log('Unified smoke: ' + value); };
// Dialog answers are scripted per stage: 0 is the first button (Show), 1 is Quit anyway.
let answer = 0;
dialog.showMessageBox = async (parent, options) => { messages.push(options ?? parent); return { response: answer }; };
const shown = [];
shell.showItemInFolder = (file) => { shown.push(file); };
let releaseChecks = 0;
const application = startDesktopApplication({ resourceDirectory: fixture.resources, userData: fixture.userData, background: true,
  updaterOptions: { home: fixture.home, appVersion: fixture.installedVersion,
    discover: async () => { releaseChecks++; return fixture.release; },
    spawnWorker: () => assert.fail('startup discovery must not prepare an update') } });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeout = 20000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await check()) return; await pause(50); } throw new Error('Unified lifecycle condition timed out: ' + stage + ' (' + JSON.stringify(messages) + ')'); }
async function post(route, body) {
  const connection = application.getHost().connection;
  const response = await fetch(connection.origin + '/companion/' + route, { method: 'POST', headers: { Authorization: 'Bearer ' + connection.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(response.status, 200); return response.json();
}
app.on('will-quit', () => { writeFileSync(fixture.result, JSON.stringify({ ok: !failure, error: failure?.message, mode: fixture.mode })); });
void (async () => {
try {
  await until(() => { if (application.getStartupError()) throw application.getStartupError(); return application.getHost()?.isAlive(); });
  assert.equal(BrowserWindow.getAllWindows().length, 0, 'login launch must not open a window');
  assert.ok(application.getTray() && !application.getTray().isDestroyed());
  mark('discover release after completed update');
  await until(async () => (await application.updater.snapshot()).phase === 'available');
  assert.equal(releaseChecks, 1, 'startup must discover once despite the persisted successful update');
  assert.equal((await application.updater.snapshot()).available, fixture.release.version);
  if (fixture.mode === 'crash') {
    await writeFile(fixture.result, JSON.stringify({ ok: true, mode: 'crash' }));
    process.kill(process.pid, 'SIGKILL');
  } else {
    mark('open editor'); await application.openEditor();
    await until(async () => {
      const window = BrowserWindow.getAllWindows()[0];
      return window && await window.webContents.executeJavaScript('typeof companionRegistered !== "undefined" && companionRegistered && !companionFrozen');
    });
    let window = BrowserWindow.getAllWindows()[0];
    await until(async () => await window.webContents.executeJavaScript('!!document.getElementById("desktop-updates") && !document.getElementById("desktop-updates").hidden'));
    await writeFile(fixture.screenshot, (await window.webContents.capturePage()).toPNG());
    const connection = application.getHost().connection;
    const before = await desktopControl(connection, 'state');
    mark('blocked quit'); await post('register', { tabId: 'unsaved-browser', generation: before.generation });
    app.quit();
    let state;
    await until(async () => { state = await desktopControl(connection, 'state'); return state.phase === 'preparing'; });
    await post('ack', { tabId: 'unsaved-browser', switchId: state.switchId, ok: false, blocker: { reason: 'unsaved', title: 'Elsewhere' } });
    // The user is asked what to do; Show keeps the app and its window running.
    const quitDialogs = () => messages.filter((item) => item.message === 'Some work is not saved yet');
    await until(() => quitDialogs().length);
    assert.equal(quitDialogs().length, 1, JSON.stringify(messages));
    assert.match(quitDialogs()[0].detail, /“Elsewhere” has changes that are not saved yet\./);
    assert.deepEqual(quitDialogs()[0].buttons, ['Show note', 'Quit anyway', 'Cancel']);
    await until(async () => (await desktopControl(connection, 'state')).phase === 'idle');
    assert.ok(application.getHost().isAlive()); assert.equal(window.isDestroyed(), false);
    await post('unregister', { tabId: 'unsaved-browser', generation: before.generation });
    await until(async () => await window.webContents.executeJavaScript('!companionFrozen'));
    mark('close window'); window.close(); await until(() => window.isDestroyed());
    assert.ok(application.getHost().isAlive(), 'closing last window must keep the brain live');
    assert.ok(!application.getTray().isDestroyed());
    mark('reopen window'); Menu.getApplicationMenu().items.find((item) => item.label === 'File').submenu.items[0].click();
    await until(() => BrowserWindow.getAllWindows().length === 1);
    window = BrowserWindow.getAllWindows()[0];
    await until(async () => await window.webContents.executeJavaScript('typeof companionRegistered !== "undefined" && companionRegistered && !companionFrozen'));
    assert.equal((await desktopControl(connection, 'state')).generation, before.generation);
    mark('settings'); await application.openEditor(true);
    await until(async () => await window.webContents.executeJavaScript('location.pathname === "/settings"'));
    mark('packaged extensions');
    await until(async () => await window.webContents.executeJavaScript('document.getElementById("extension-list")?.textContent.includes("Related notes · active")'));
    await window.webContents.executeJavaScript(`document.querySelectorAll('#extension-list details').forEach(item=>item.open=true); [...document.querySelectorAll('#extension-list button')].find(item=>item.textContent==='Related notes').click()`);
    await until(async () => await window.webContents.executeJavaScript('!!document.querySelector("#extension-panel[open] #extension-panel-content input")'));
    assert.match(await window.webContents.executeJavaScript('document.getElementById("extension-panel-content").textContent'), /Open a saved note/);
    await window.webContents.executeJavaScript('document.getElementById("extension-panel-close").click()');
    if (fixture.mode === 'recovery') {
      // After "Quit anyway" the next editor offers the recovered drafts, and the note offers Recover draft.
      const offer = messages.find((item) => item.title === 'Recovered drafts');
      assert.ok(offer, 'the next launch offers recovered drafts');
      assert.match(offer.message, /unsaved text from one note/);
      await until(() => shown.length === 1);
      assert.match(shown[0], /Recovered drafts\/.+ Quit fixture\.md$/);
      await window.webContents.executeJavaScript(`navigation.navigate("/?note=${fixture.noteId}")`);
      await until(async () => await window.webContents.executeJavaScript(`state.editor?.state.documentId === "${fixture.noteId}" && state.editor.collaboration?.state.status === "saved"`));
      await until(async () => await window.webContents.executeJavaScript('!document.getElementById("note-recover").hidden'));
      assert.match(await window.webContents.executeJavaScript('JSON.stringify(state.editor.getRecoveryDrafts().map(draft => draft.body))'), /Unsaved words before quitting/);
      console.log('Unified desktop: recovered drafts offered and Recover draft available after Quit anyway');
      app.quit();
    } else {
      mark('quit anyway');
      await window.webContents.executeJavaScript(`navigation.navigate("/?note=${fixture.noteId}")`);
      await until(async () => await window.webContents.executeJavaScript(`state.editor?.state.documentId === "${fixture.noteId}" && state.editor.collaboration?.state.status === "saved"`));
      // The folder turns read-only, so this note's next save genuinely fails.
      await chmod(fixture.notes, 0o555);
      await window.webContents.executeJavaScript('document.getElementById("note-editor").focus()');
      window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'End', modifiers: ['meta'] });
      window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'End', modifiers: ['meta'] });
      await window.webContents.insertText(' Unsaved words before quitting.');
      await until(async () => await window.webContents.executeJavaScript('state.editor.hasPending() && state.editor.state.saveStatus === "failed"'));
      answer = 1;
      const asked = messages.length;
      console.log('Unified desktop: background launch, tray, reopen, blocked quit dialog, close keeps service, settings, quit anyway');
      app.quit();
      await until(() => messages.length > asked);
      const dialogAsked = messages.at(-1);
      assert.match(dialogAsked.detail, /“Quit fixture” has changes that are not saved yet\./);
    }
  }
} catch (error) {
  failure = error;
  await writeFile(fixture.result, JSON.stringify({ ok: false, error: error.message }));
  await application.getHost()?.stop();
  app.exit(1);
}

})();
