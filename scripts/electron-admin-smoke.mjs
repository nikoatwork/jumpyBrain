// The Mac app's in-window admin page: production Electron window and gateway against a disposable
// remote brain under a path prefix. Run after a build: node scripts/electron-admin-smoke.mjs
// Screenshots: .local-pack/electron-admin/. The real clipboard is never touched.
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url), repo = path.resolve(path.dirname(self), '..');
// Electron is only ready once its entry module has finished, so this is not awaited.
if (process.versions.electron) void inElectron(); else await launch();

async function launch() {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'jb-electron-admin-')));
  try {
    const entry = path.join(temporary, 'app'); await mkdir(entry);
    await writeFile(path.join(entry, 'package.json'), JSON.stringify({ name: 'jumpybrain-admin-smoke', type: 'module', main: self }));
    const env = { ...process.env, JUMPYBRAIN_ADMIN_SMOKE: temporary }; delete env.ELECTRON_RUN_AS_NODE;
    const electron = createRequire(path.join(repo, 'integrations/electron/package.json'))('electron');
    const child = spawn(electron, [entry], { env, stdio: 'inherit' });
    const timer = setTimeout(() => child.kill('SIGKILL'), 90000);
    const code = await new Promise((resolve) => child.on('exit', resolve)); clearTimeout(timer);
    assert.equal(code, 0, 'Electron admin smoke failed');
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

async function inElectron() {
  const { app, Menu } = await import('electron');
  const { startCompanionGateway } = await import('../integrations/macos-companion/gateway.mjs');
  const { createEditorWindow, setApplicationMenu } = await import('../integrations/electron/window.mjs');
  const { startJumpyBrainHttpServer } = await import('../dist/server/index.js');
  const { initializeMemoryRoot } = await import('../dist/runtime/index.js');
  const { AccessStore } = await import('../dist/adapters/access-control/index.js');
  const temporary = process.env.JUMPYBRAIN_ADMIN_SMOKE, shots = path.join(repo, '.local-pack/electron-admin');
  app.setPath('userData', path.join(temporary, 'electron')); app.on('window-all-closed', () => {});
  let code = 1, gateway, remote, proxy, window;
  const step = (text) => console.log('ok - ' + text);
  const js = (script) => window.webContents.executeJavaScript(script, true);
  async function until(script, what = script) {
    for (const end = Date.now() + 15000; Date.now() < end;) { try { if (await js(script)) return; } catch { /* navigating */ } await new Promise((done) => setTimeout(done, 40)); }
    throw new Error('Timed out: ' + what + ' at ' + await js('location.pathname + " " + document.body.innerText.slice(0, 600)'));
  }
  const text = (id) => js(`document.getElementById(${JSON.stringify(id)}).textContent`);
  const click = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const shot = async (name) => {
    // macOS can briefly lose the capture surface during a page transition.
    // Retry only the screenshot, never the interaction or its assertions.
    for (let attempt = 1; ; attempt++) {
      await new Promise((done) => setTimeout(done, 250 * attempt));
      try {
        const image = await window.webContents.capturePage();
        await writeFile(path.join(shots, name + '.png'), image.toPNG());
        return;
      } catch (error) {
        if (attempt === 3 || error.message !== 'UnknownVizError') throw error;
      }
    }
  };
  try {
    await app.whenReady();
    for (const name of ['local', 'shared', 'support']) await mkdir(path.join(temporary, name), { mode: 0o700 });
    await mkdir(shots, { recursive: true });
    await initializeMemoryRoot(path.join(temporary, 'local')); await initializeMemoryRoot(path.join(temporary, 'shared'));
    const root = path.join(temporary, 'shared'), access = new AccessStore(root, { bootstrapKeys: ['setup-key'] });
    const admin = await access.issue({ name: 'Niko', role: 'admin' });
    remote = await startJumpyBrainHttpServer({ root, apiKeys: ['setup-key'], accessStore: access, port: 0, autoIndex: false, basePath: '/team' });
    let older = false; // Answer like a server from before the admin page.
    proxy = http.createServer((request, response) => {
      const route = request.url.replace(/^\/team/, '') || '/';
      if (older && route === '/capabilities') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ principal: { role: 'admin', name: 'Niko' }, capabilities: ['read', 'write', 'manage_access'] })); return;
      }
      if (older && route === '/access/people') { response.writeHead(404, { 'Content-Type': 'application/json' }); response.end('{"error":{"code":"not_found","message":"Not found."}}'); return; }
      const upstream = http.request(remote.url + route, { method: request.method, headers: request.headers }, (reply) => { response.writeHead(reply.statusCode, reply.headers); reply.pipe(response); });
      upstream.on('error', () => response.destroy()); request.pipe(upstream);
    });
    await new Promise((done) => proxy.listen(0, '127.0.0.1', done));
    const address = 'http://127.0.0.1:' + proxy.address().port + '/team', brain = address.replace('http://', '');
    const keys = new Map(), key = randomBytes(32).toString('hex');
    gateway = await startCompanionGateway({ runtimeRoot: repo, directory: path.join(temporary, 'support'), initialRoot: path.join(temporary, 'local'), port: 0, controlKey: key, identityFile: path.join(temporary, 'identity.json'),
      credentials: { get: async (ref) => keys.get(ref) ?? null, set: async (ref, value) => { keys.set(ref, value); }, delete: async (ref) => { keys.delete(ref); }, selectFolder: async () => null } });
    const native = async (route, body) => {
      const response = await fetch(gateway.url + route, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(response.status, 200, route + ' ' + await response.clone().text()); return response.json();
    };
    const saved = await native('/companion/profiles', { profile: { name: 'Team', kind: 'remote', url: address, key: admin.token }, revision: gateway.store.snapshot().revision });
    const local = saved.activeId, team = saved.profiles.find((item) => item.kind === 'remote').id;
    await native('/companion/switch', { id: team });

    const editor = createEditorWindow({ origin: gateway.url, key }); window = editor.window; await editor.loaded;
    setApplicationMenu({ app, getWindow: () => window, reconnect() {} });
    const openAdmin = async () => {
      await until('typeof companionRegistered !== "undefined" && companionRegistered && !companionFrozen');
      await js('navigation.navigate("/settings?section=access")');
      await until('!document.getElementById("access-keys-admin").hidden');
      if (!openAdmin.shot) { openAdmin.shot = true; await shot('01-settings'); }
      await click('#access-keys-admin');
      await until('location.pathname === "/admin" && document.querySelectorAll("#people .person").length > 0');
    };
    const waitForSettings = () => until('location.pathname === "/settings" && typeof companionRegistered !== "undefined" && companionRegistered && document.body.dataset.settingsPage === "mcp"');
    await until('typeof companionRegistered !== "undefined" && companionRegistered');
    assert.equal(await js('document.querySelector("#note-editor").spellcheck'), false, 'Mac editor requests no spelling underlines');
    await click('#open-connection');
    await until('document.body.dataset.settingsPage === "brains"');
    await js(`{ const field = document.querySelector('#settings-search'); field.value = 'Claude'; field.dispatchEvent(new Event('input')); }`);
    await until('document.querySelector("#open-claude").getClientRects().length > 0');
    await click('[data-settings-section="mcp"]'); await waitForSettings();
    await shot('05-mcp-settings');
    await click('#open-claude');
    await until('location.pathname === "/claude" && document.querySelector("#grants .empty")');
    assert.equal(await text('you'), 'Niko · Admin');
    assert.equal(await js('document.querySelector("#connector-url").value'), address + '/mcp');
    await shot('06-claude');
    await click('#other-page');
    await until('location.pathname === "/admin/claude" && !document.querySelector("#setup").hidden');
    assert.equal(await js('document.querySelector("#personal-url").value'), address + '/claude');
    await click('#open-connection'); await waitForSettings();
    older = true; await click('#open-claude');
    await until('document.getElementById("denied-text")?.textContent.includes("Update jumpyBrain on this server")');
    older = false; await js('navigation.back()'); await waitForSettings();
    step('MCP is searchable and opens personal and team setup with the saved identity, remote prefix and older-server guidance');
    await openAdmin();
    assert.equal(await js('document.querySelector("#claude-setup").getAttribute("href")'), '/admin/claude');
    assert.equal(await text('brain'), brain); assert.match(await text('you'), /Niko · Admin/);
    assert.equal(await js('document.getElementById("signin").hidden'), true, 'the saved access signs in');
    if (process.platform === 'darwin') {
      await until('document.documentElement.dataset.nativeMac === "true"');
      assert.ok(await js('document.querySelector(".home-link").getBoundingClientRect().left') >= 76, 'header clears the window buttons');
    }
    await shot('02-admin');
    step('Settings opens the remote brain’s admin page in the app window, already signed in');

    // Check the window's copy permission, then capture the copied text in the page.
    assert.equal(await js('navigator.permissions.query({ name: "clipboard-write" }).then((result) => result.state)'), 'granted');
    await js('navigator.clipboard.writeText = async (text) => { globalThis.copiedText = text; }; true');
    await js('document.getElementById("invite-name").value = "alice@example.com"; document.getElementById("invite").requestSubmit()');
    await until('!document.getElementById("invite-result").hidden');
    const link = await js('document.getElementById("invite-link").value');
    assert.ok(link.startsWith(address + '/invite#jbi_'), 'the link points at the brain, not at this Mac');
    assert.equal(await text('invite-result-title'), 'Link copied'); assert.equal(await js('copiedText'), link);
    await shot('03-invited');
    const alice = '[...document.querySelectorAll(".person")].find((item) => item.textContent.includes("alice@example.com"))';
    await until('!document.getElementById("invite-name").disabled');
    await js(`{ const select = ${alice}.querySelector("select"); select.value = "writer"; select.dispatchEvent(new Event("change")); }`);
    await until('document.getElementById("confirm").open'); await click('#confirm-ok');
    await until('document.getElementById("status").textContent.includes("Can edit")');
    assert.equal((await access.list()).find((item) => item.name === 'alice@example.com').role, 'writer');
    step('invite link copied with the brain’s address; role changed on the server');

    const prepared = await native('/companion/shutdown', { action: 'prepare' });
    await until('document.querySelector("main").inert');
    await native('/companion/shutdown', { action: 'cancel', id: prepared.id });
    await until('!document.querySelector("main").inert');
    step('quitting is confirmed by the admin page, and a cancelled quit leaves it usable');

    Menu.getApplicationMenu().items[0].submenu.items.find((item) => item.label === 'Settings…').click();
    await until('location.pathname === "/settings"');
    await openAdmin(); await js('navigation.back()'); await until('location.pathname === "/settings"');
    step('Settings… and Back leave the admin page');

    older = true; await until('typeof companionRegistered !== "undefined" && companionRegistered'); await click('#access-keys-admin');
    await until('location.pathname === "/admin" && document.getElementById("denied-text").textContent.startsWith("Update jumpyBrain on this server")');
    older = false; step('a server without the admin routes says what to update');

    window.webContents.reload(); await until('document.querySelectorAll("#people .person").length > 1');
    await click('#claude-setup');
    await until('location.pathname === "/admin/claude" && !document.querySelector("#setup").hidden');
    await native('/companion/switch', { id: local });
    await until('location.pathname === "/" && typeof companionState !== "undefined" && companionState?.active?.kind === "local"');
    await js('navigation.navigate("/settings?section=mcp")'); await waitForSettings();
    assert.equal(await js('document.querySelector("#open-claude").getClientRects().length'), 0);
    assert.ok(await js('document.querySelector("#mcp-local").getClientRects().length'));
    await window.loadURL(gateway.url + '/admin');
    await until('document.getElementById("denied-text").textContent.includes("folder on this Mac")');
    step('switching brains leaves the old brain’s admin page; a local brain has nobody to manage');

    await native('/companion/switch', { id: team });
    await until('location.pathname === "/"'); await openAdmin();
    await access.revoke(admin.credential.id); window.webContents.reload();
    await until('document.getElementById("denied-text").textContent.includes("no longer works")');
    await shot('04-access-ended');
    step('ended access is named, with a way to Settings');
    const closed = new Promise((done) => window.once('closed', done)); window.close(); await closed;
    for (const end = Date.now() + 3000; gateway.coordinator.tabs.size && Date.now() < end;) await new Promise((done) => setTimeout(done, 40));
    assert.equal(gateway.coordinator.tabs.size, 0, 'no page stays registered');
    code = 0;
  } catch (error) { console.error(error); }
  finally {
    window?.destroy?.(); await gateway?.close(); proxy?.closeAllConnections(); proxy?.close(); await remote?.close();
    app.exit(code);
  }
}
