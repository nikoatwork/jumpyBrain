import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";
import { createExtensionHost, installExtension, listExtensions, prepareExtensions } from "../dist/app/extensions/index.js";

const probeKey = Symbol.for("jumpybrain.extension.test");
const probe = () => globalThis[probeKey];
function context(overrides = {}) {
  return { signal: new AbortController().signal, scope: { generation: 1, brainId: "brain", tabId: "tab" }, document: { id: "note-1", title: "A note" }, allowWrites: false,
    memory: { search: async () => ({ results: [] }), read: async id => ({ id, content: "body", hash: "hash" }), create: async () => ({ saved: true }), update: async () => ({ saved: true }) }, ...overrides };
}
async function fixture(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "jb-executable-"));
  const source = path.join(root, "package");
  const directory = path.join(root, "support", "extensions");
  await mkdir(source); await mkdir(directory, { recursive: true });
  globalThis[probeKey] = {};
  const manifest = { apiVersion: 1, id: "fixture", name: "Executable fixture", version: "1.0.0", main: "main.ts", capabilities: ["memory.read", "memory.write"], ...options.manifest };
  await writeFile(path.join(source, "jumpybrain-extension.json"), JSON.stringify(manifest));
  await writeFile(path.join(source, manifest.main), options.main ?? `export default api => { api.registerCommand({id:'hello',title:'Hello',handler:() => ({message:'hello'})}); };`);
  let host;
  t.after(async () => { await host?.dispose(); delete globalThis[probeKey]; await rm(root, { recursive: true, force: true }); });
  return { root, source, directory, manifest, async host(options = {}) { host = await createExtensionHost({ directory, ...options }); return host; }, async main(code) { await writeFile(path.join(source, manifest.main), code); } };
}

test("real TS package bundles local dependencies and public SDK, without executing during registration", async t => {
  const f = await fixture(t, { manifest: { ui: "ui.ts" }, main: `import { EXTENSION_API_VERSION } from 'jumpybrain/extensions.js'; import { answer } from 'local-dependency';
    const probe = globalThis[Symbol.for('jumpybrain.extension.test')]; probe.loaded = (probe.loaded || 0) + 1;
    export default api => { if ('memory' in api) throw Error('activation must not receive memory'); api.registerPanel({id:'details',title:'Details'}); api.registerCommand({id:'hello',title:'Hello',handler: () => ({panel:{id:'details',data:{answer, version:EXTENSION_API_VERSION}}})}); };` });
  await mkdir(path.join(f.source, "node_modules", "local-dependency"), { recursive: true });
  await writeFile(path.join(f.source, "node_modules/local-dependency/package.json"), '{"name":"local-dependency","main":"index.js","type":"module"}');
  await writeFile(path.join(f.source, "node_modules/local-dependency/index.js"), 'export const answer = 42;');
  await writeFile(path.join(f.source, "ui.ts"), `import type {ExtensionUIFactory} from 'jumpybrain/extensions.js'; const factory: ExtensionUIFactory = api => { api.registerPanel('details', () => {}); }; export default factory;`);
  const installed = await installExtension(f);
  assert.equal(installed.source, await realpath(f.source));
  assert.ok(installed.prepared.revision);
  assert.equal(probe().loaded, undefined);
  await listExtensions(f); await prepareExtensions(f);
  assert.equal(probe().loaded, undefined);
  const host = await f.host();
  assert.equal(probe().loaded, 1);
  assert.deepEqual(await host.invoke("fixture", "hello", null, context()), { panel: { id: "details", data: { answer: 42, version: 1 } } });
  const snapshot = host.snapshot();
  assert.equal(snapshot.extensions[0].status, "active");
  assert.equal(JSON.stringify(snapshot).includes(f.root), false);
  assert.equal(JSON.stringify(snapshot).includes("handler"), false);
  assert.equal(snapshot.extensions[0].ui, `/companion/extensions/assets/fixture/${snapshot.extensions[0].revision}.js`);
  const script = await host.asset("fixture", snapshot.extensions[0].revision);
  let registration;
  vm.runInNewContext(script, { JumpyBrainExtensions: { register: (...args) => { registration = args; } } });
  assert.equal(registration[0], "fixture"); assert.equal(typeof registration[1], "function");
  let panelId; registration[1]({ registerPanel: id => { panelId = id; } }); assert.equal(panelId, "details");
  assert.equal(script.includes("eval("), false);
  const sdk = await import("../extensions.js"); assert.equal(sdk.EXTENSION_API_VERSION, 1); assert.equal(sdk.createExtensionHost, undefined);
});

test("manifest compatibility, capability, source, entry and import boundaries reject before execution", async t => {
  const f = await fixture(t);
  const base = f.manifest;
  for (const change of [{ apiVersion: 2 }, { version: "latest" }, { capabilities: ["shell"] }, { capabilities: ["memory.read", "memory.read"] }, { main: "../outside.ts" }, { ui: "/tmp/ui.ts" }, { id: "../escape" }, { unknown: true }, { main: "missing.ts" }]) {
    await writeFile(path.join(f.source, "jumpybrain-extension.json"), JSON.stringify({ ...base, ...change }));
    await assert.rejects(installExtension(f));
    assert.deepEqual(await listExtensions(f), []);
  }
  await writeFile(path.join(f.source, "jumpybrain-extension.json"), JSON.stringify(base));
  await writeFile(path.join(f.root, "outside.ts"), 'export const value = 1;');
  await symlink(path.join(f.root, "outside.ts"), path.join(f.source, "escape.ts"));
  await writeFile(path.join(f.source, "jumpybrain-extension.json"), JSON.stringify({ ...base, main: "escape.ts" }));
  await assert.rejects(installExtension(f), /escapes/);
  await writeFile(path.join(f.source, "jumpybrain-extension.json"), JSON.stringify(base));
  await f.main(`import {value} from '../outside.ts'; export default () => { console.log(value) };`);
  await assert.rejects(installExtension(f), /compilation/);
  await assert.rejects(installExtension({ directory: f.directory, source: "npm:anything" }), /local/);
  assert.deepEqual(await listExtensions(f), []);
});

test("compile and partial factory failures retain prior activation; successful reload fences and disposes it", async t => {
  const f = await fixture(t, { main: `export default api => { const p=globalThis[Symbol.for('jumpybrain.extension.test')]; p.api=api; api.onDispose(()=>{p.oldDisposed=(p.oldDisposed||0)+1}); api.registerCommand({id:'hello',title:'Hello',handler:()=>({message:'old'})}); };` });
  await installExtension(f); const host = await f.host(); const oldApi = probe().api;
  const original = host.snapshot().extensions[0].revision;
  await f.main("this is invalid TypeScript !!!");
  const failedCompile = await host.reload();
  assert.equal(failedCompile.extensions[0].revision, original);
  assert.equal(failedCompile.extensions[0].status, "active"); assert.ok(failedCompile.extensions[0].error);
  assert.deepEqual(await host.invoke("fixture", "hello", null, context()), { message: "old" });
  await f.main(`export default api => { const p=globalThis[Symbol.for('jumpybrain.extension.test')]; api.onDispose(()=>{p.failedDisposed=true}); api.registerCommand({id:'hello',title:'Candidate',handler:()=>({message:'bad'})}); throw Error('/private/path/should/not/leak'); };`);
  const failedFactory = await host.reload();
  assert.equal(failedFactory.extensions[0].revision, original);
  assert.equal(probe().failedDisposed, true); assert.equal(probe().oldDisposed, undefined);
  assert.equal(JSON.stringify(failedFactory).includes("/private"), false);
  await f.main(`export default api => api.registerCommand({id:'hello',title:'New',handler:()=>({message:'new'})});`);
  const updated = await host.reload();
  assert.notEqual(updated.extensions[0].revision, original); assert.equal(probe().oldDisposed, 1);
  assert.deepEqual(await host.invoke("fixture", "hello", null, context()), { message: "new" });
  await assert.rejects(oldApi.state.set("stale", true), error => error.code === "extension_stale");
  assert.throws(() => oldApi.registerPanel({ id: "stale", title: "Stale" }), error => error.code === "extension_stale");
});

test("duplicate contribution and invalid theme rollback are isolated to the failing package", async t => {
  const f = await fixture(t, { main: `export default api => { api.registerPanel({id:'same',title:'First'}); api.registerPanel({id:'same',title:'Duplicate'}); };` });
  await installExtension(f); const host = await f.host();
  assert.equal(host.snapshot().extensions[0].status, "error"); assert.deepEqual(host.snapshot().extensions[0].panels, []);
  await f.main(`export default api => api.registerTheme({id:'bad',name:'Bad',appearance:'dark',colors:{position:'#fff'}});`);
  assert.equal((await host.reload()).extensions[0].status, "error");
  await f.main(`export default api => { api.registerTheme({id:'good',name:'Good',appearance:'dark',colors:{'--surface':'#123456',accent:'#abcdef'}}); };`);
  const themes = (await host.reload()).extensions[0].themes;
  assert.deepEqual(themes[0].colors, { surface: "#123456", accent: "#abcdef" });
});

const memoryFactory = `export default api => {
  const p=globalThis[Symbol.for('jumpybrain.extension.test')]; p.api=api;
  api.registerCommand({id:'memory',title:'Memory',handler:async (input,ctx) => { p.context=ctx; const result = input.op === 'read' ? await ctx.memory.read('note-1') : input.op === 'search' ? await ctx.memory.search({query:'test',limit:5}) : input.op === 'update' ? await ctx.memory.update({id:'note-1',content:'new',ifMatch:'hash'}) : await ctx.memory.create({type:'note',body:'body',idempotencyKey:'explicit-1'}); return {message:JSON.stringify(result)}; }});
  api.on('document.saved',async (_,ctx) => { p.eventContext=ctx; try { await ctx.memory.create({type:'note',body:'body',idempotencyKey:'event'}); } catch(error) { p.eventCode=error.code; } });
};`;

test("memory capabilities and explicit writes are checked per call; events never authorize writes", async t => {
  const f = await fixture(t, { main: memoryFactory }); await installExtension(f); const host = await f.host();
  await assert.rejects(host.invoke("fixture", "memory", { op: "create" }, context()), error => error.code === "extension_permission_denied");
  let writes = 0;
  const writable = context({ allowWrites: true, memory: { ...context().memory, create: async () => { writes++; return { saved: true }; }, update: async () => { writes++; return { saved: true }; } } });
  await host.invoke("fixture", "memory", { op: "create" }, writable);
  await host.invoke("fixture", "memory", { op: "update" }, writable);
  assert.equal(writes, 2);
  await host.emit({ type: "document.saved" }, writable);
  assert.equal(probe().eventCode, "extension_permission_denied"); assert.equal(writes, 2); assert.equal(probe().eventContext.allowWrites, false);
  await assert.rejects(probe().context.memory.read("note-1"), error => error.code === "extension_stale");
  await writeFile(path.join(f.source, "jumpybrain-extension.json"), JSON.stringify({ ...f.manifest, capabilities: [] }));
  await host.reload();
  await assert.rejects(host.invoke("fixture", "memory", { op: "read" }, writable), error => error.code === "extension_permission_denied");
  await assert.rejects(host.invoke("fixture", "memory", { op: "create" }, writable), error => error.code === "extension_permission_denied");
});

test("state is namespaced, atomic and retained after remove; stale APIs fail and disposers run once", async t => {
  const f = await fixture(t, { main: `export default api => { const p=globalThis[Symbol.for('jumpybrain.extension.test')]; p.api=api; api.onDispose(()=>{p.disposed=(p.disposed||0)+1}); api.registerCommand({id:'set',title:'Set',handler:async input=>{await api.state.set('value',input);}}); };` });
  await installExtension(f); const host = await f.host();
  await host.invoke("fixture", "set", { count: 2 }, context());
  assert.deepEqual(await probe().api.state.get("value"), { count: 2 });
  const oldApi = probe().api; const before = host.snapshot().revision;
  await host.remove("fixture"); assert.equal(probe().disposed, 1); assert.notEqual(before, host.snapshot().revision);
  await assert.rejects(oldApi.state.get("value"), error => error.code === "extension_stale");
  assert.deepEqual(JSON.parse(await readFile(path.join(f.directory, "state/fixture.json"), "utf8")), { value: { count: 2 } });
  await installExtension(f); await host.reload(); assert.deepEqual(await probe().api.state.get("value"), { count: 2 });
  await host.dispose(); await host.dispose(); assert.equal(probe().disposed, 2);
  await assert.rejects(host.invoke("fixture", "set", {}, context()), /disposed/);
});

test("safe marker precedes compiler and factory loading, and safe-mode management remains usable", async t => {
  const f = await fixture(t, { main: "intentionally uncompilable !!!" });
  await writeFile(path.join(f.directory, "disabled"), "safe");
  const installed = await installExtension(f); assert.equal(installed.prepared, undefined);
  assert.equal((await prepareExtensions(f))[0].prepared, undefined);
  const host = await f.host(); assert.equal(host.snapshot().safeMode, true); assert.equal(host.snapshot().extensions[0].status, "disabled");
  assert.equal((await host.setEnabled("fixture", false)).extensions[0].enabled, false);
  await host.remove("fixture"); assert.deepEqual(host.snapshot().extensions, []);
  await rm(path.join(f.directory, "disabled"));
  await installExtension({ ...f, source: f.source }).then(() => assert.fail("unsafe compile must fail"), () => {});
  const explicit = await createExtensionHost({ directory: f.directory, safeMode: true });
  assert.equal(explicit.snapshot().safeMode, true); await explicit.dispose();
});

for (const eventType of ['scope.changed', 'document.saved']) test(`one notification has one total deadline across all observers and cancels retained contexts (${eventType})`, async t => {
  const f = await fixture(t, { main: `export default api => {
    const p=globalThis[Symbol.for('jumpybrain.extension.test')]; p.calls=0;
    for(let i=0;i<5;i++) api.on('scope.changed', (_,ctx)=>{p.calls++;p.context=ctx;return new Promise(()=>{})});
    api.on('document.saved', ()=>{p.savedCalls=(p.savedCalls||0)+1});
  };` });
  await installExtension(f); const host = await f.host();
  // A timer may wake just before the wall-clock deadline. It must still end
  // this notification rather than admit another observer with the remainder.
  const realSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, milliseconds, ...args) =>
    realSetTimeout(callback, milliseconds >= 2900 && milliseconds <= 3000 ? milliseconds - 25 : milliseconds, ...args));
  const started = Date.now();
  await host.emit({ type: eventType }, context());
  assert.ok(Date.now() - started < 5500); assert.equal(probe().calls, 1);
  assert.equal(probe().savedCalls, undefined);
  assert.equal(probe().context.signal.aborted, true);
  await host.emit({ type: 'scope.changed' }, context()); assert.equal(probe().calls, 1);
});
