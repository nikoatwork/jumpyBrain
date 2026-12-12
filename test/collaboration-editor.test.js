import assert from "node:assert/strict";
import test from "node:test";
import { createCollaborationEditor } from "../dist/adapters/http-server/collaboration-editor.js";
import {sourceDifference,applySourceSplices,rebaseSourcePair} from "../dist/core/collaboration/source.js";
import { collaborationClientId, createCollaborationDraftStore } from "../dist/adapters/http-server/collaboration-drafts.js";
import { createCollaborationClient } from "../dist/adapters/http-server/collaboration-client.js";

test("source differences reconstruct UTF-16 edits without splitting emoji", () => {
  const bodies = ["", "a", "a🐐b", "a🐈b", "🐐", "x\r\nβ\n", "**bold**", "# h\n\ntext", "é日本語"];
  for (const before of bodies) for (const after of bodies) {
    const diff = sourceDifference(before, after);
    assert.equal(before.slice(0, diff.start) + diff.insert + before.slice(diff.start + diff.deleteCount), after);
    assert.ok(!/[\uD800-\uDBFF]$/.test(before.slice(0, diff.start)), "start does not bisect surrogate");
    assert.ok(!/^[\uDC00-\uDFFF]/.test(before.slice(diff.start + diff.deleteCount)), "end does not bisect surrogate");
  }
});
test("explicit positional transactions keep disjoint edits and insertion ties and merge actual overlap", () => {
  const merge=(base,local,remote)=>applySourceSplices(applySourceSplices(base,remote),rebaseSourcePair(base,local,remote).local);
  assert.equal(merge("one two",[{start:0,deleteCount:3,insert:"ONE"}],[{start:4,deleteCount:3,insert:"TWO"}]),"ONE TWO");
  assert.equal(merge("ab",[{start:1,deleteCount:0,insert:"LOCAL"}],[{start:1,deleteCount:0,insert:"REMOTE"}]),"aLOCALREMOTEb","the later local publication precedes an equal-gap canonical insertion");
  assert.equal(merge("ab",[{start:1,deleteCount:0,insert:"XX"}],[{start:1,deleteCount:0,insert:"XX"}]),"aXXXXb","identical intentional inserts by different writers both survive");
  assert.equal(merge("alpha\nmiddle\nomega\n",[{start:0,deleteCount:5,insert:"ALPHA"},{start:13,deleteCount:5,insert:"OMEGA"}],[{start:6,deleteCount:6,insert:"MIDDLE"}]),"ALPHA\nMIDDLE\nOMEGA\n","first and last source ranges never claim the unchanged middle");
  assert.equal(merge("text",[{start:0,deleteCount:4,insert:"draft"}],[{start:0,deleteCount:4,insert:"saved"}]),"draftsaved","overlapping replacements remove the shared source once and keep both insertions");
  assert.equal(merge("one two three",[{start:4,deleteCount:0,insert:"X"}],[{start:0,deleteCount:13,insert:"new"}]),"Xnew","typing inside a range another writer replaced survives before the replacement");
  assert.equal(merge("foo",[{start:3,deleteCount:0,insert:"X"}],[{start:0,deleteCount:3,insert:"bar"}]),"barX","text typed after a replaced range stays after the replacement");
  assert.equal(merge("foo",[{start:0,deleteCount:0,insert:"X"}],[{start:0,deleteCount:3,insert:"bar"}]),"Xbar","text typed before a replaced range stays before the replacement");
  assert.equal(merge("abcdef",[{start:1,deleteCount:4,insert:""}],[{start:3,deleteCount:0,insert:"PEER"}]),"aPEERf","a deletion never consumes another writer's insertion");
  assert.equal(merge("abcdef",[{start:2,deleteCount:3,insert:""}],[{start:0,deleteCount:4,insert:""}]),"f","source removed by both writers is removed once");
});
function inputIntent(editor, value, operations) {editor.input(value,{before:editor.body,after:value,operations})}
function memoryStorage() {
  const entries = new Map();
  return { get length() { return entries.size; }, key(index) { return [...entries.keys()][index] ?? null; }, getItem(key) { return entries.get(key) ?? null; }, setItem(key, value) { entries.set(key, value); }, removeItem(key) { entries.delete(key); } };
}
test("recovery drafts are principal, brain, note and tab scoped; storage denial is explicit", () => {
  const storage = memoryStorage(), drafts = createCollaborationDraftStore(storage);
  const base = { version: 2, scope: "brain", principalId: "writer", documentId: "note", clientId: "tab-a", epoch: "epoch", baseRevision: 0, baseBody: "saved", body: "draft", updatedAt: 1 };
  assert.equal(drafts.save(base).value, true);
  assert.equal(drafts.save({ ...base, clientId: "tab-b", body: "other draft" }).value, true);
  assert.equal(drafts.read(base).value.body, "draft");
  assert.equal(drafts.list(base).value.length, 2);
  assert.equal(drafts.list({ ...base, principalId: "another" }).value.length, 0);
  assert.equal(drafts.list({ ...base, scope: "another" }).value.length, 0);
  drafts.remove(base); assert.equal(drafts.list(base).value[0].body, "other draft");
  const remainingKey = storage.key(0), retainedRecord = storage.getItem(remainingKey);
  storage.setItem(remainingKey, JSON.stringify({ ...base, scope: "wrong-brain", clientId: "tab-b" }));
  assert.equal(drafts.read({ ...base, clientId: "tab-b" }).value, null, "payload cannot cross its keyed scope");
  assert.ok(drafts.read({ ...base, clientId: "tab-b" }).error);
  assert.equal(drafts.list(base).value.length, 0);
  assert.ok(storage.getItem(remainingKey), "mis-scoped bytes are retained for manual recovery");
  storage.setItem(remainingKey, retainedRecord);
  const denied = createCollaborationDraftStore({ ...storage, setItem() { throw new Error("quota"); } });
  assert.equal(denied.save(base).value, false); assert.match(denied.save(base).error, /could not be stored/);
});

test("supervisor authenticates in first frame, shares scope socket and never replays an unconfirmed mutation", async () => {
  const previous = globalThis.WebSocket, sockets = [], frames = [];
  class Socket {
    static CONNECTING = 0; static OPEN = 1; readyState = 0; bufferedAmount = 0;
    constructor(url) { this.url = url; sockets.push(this); queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
    send(raw) { const frame = JSON.parse(raw); frames.push(frame); if (frame.method === "hello") queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: frame.id, ok: true, result: { protocol: 2, principal: { id: "p", role: "writer" } } }) })); }
    close(code = 1000) { this.readyState = 3; this.onclose?.({ code }); }
  }
  globalThis.WebSocket = Socket;
  let first, second;
  try {
    const ready = [];
    first = createCollaborationClient({ url: "ws://localhost/ws", token: "private-key", scope: "same", connectionContext: () => ({ tabId: "t", generation: 2 }), onState(state) { ready.push(state); } });
    second = createCollaborationClient({ url: "ws://localhost/ws", token: "private-key", scope: "same", connectionContext: () => ({ tabId: "t", generation: 2 }) });
    first.connect(); second.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(sockets.length, 1); assert.equal(sockets[0].url, "ws://localhost/ws");
    assert.equal(frames[0].method, "hello"); assert.equal(frames[0].params.token, "private-key"); assert.equal(frames[0].params.generation, 2);
    assert.ok(ready.includes("ready"));
    const edit = first.request("edit", { insert: "retained" });
    sockets[0].close(1008);
    await assert.rejects(edit, (error) => error.code === "unconfirmed");
    assert.equal(first.state, "blocked");
    first.connect(); await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(sockets.length, 1); assert.equal(frames.filter((frame) => frame.method === "edit").length, 1);
  } finally { first?.dispose(); second?.dispose(); globalThis.WebSocket = previous; }
});

test("a root identity change blocks reconnect before any document can hydrate", async () => {
  const previous = globalThis.WebSocket;
  class Socket {
    static CONNECTING = 0; static OPEN = 1; readyState = 0; bufferedAmount = 0;
    constructor() { queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
    send(raw) { const frame = JSON.parse(raw); assert.equal(frame.method, "hello"); assert.equal(frame.params.expectedBrainId, "expected"); queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: frame.id, ok: true, result: { protocol: 2, brainId: "other", principal: { id: "p", role: "writer" } } }) })); }
    close() { this.readyState = 3; this.onclose?.({ code: 1000 }); }
  }
  globalThis.WebSocket = Socket;
  let client;
  try {
    const states = [];
    client = createCollaborationClient({ url: "ws://localhost/ws", token: "key", scope: "root-isolation", expectedBrainId: "expected", onState(state, _principal, error) { states.push({ state, code: error?.code }); }, onSnapshot() { assert.fail("a different root must not hydrate"); } });
    client.connect(); await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(client.state, "blocked"); assert.ok(states.some((state) => state.code === "root_changed"));
    await assert.rejects(client.request("open", { documentId: "id" }));
  } finally { client?.dispose(); globalThis.WebSocket = previous; }
});

test("clean offline navigation succeeds while a real offline draft stays unpublished", async () => {
  const previous = globalThis.WebSocket, sockets = [];
  class Socket {
    static CONNECTING = 0; static OPEN = 1; readyState = 0; bufferedAmount = 0;
    constructor() { sockets.push(this); queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
    send(raw) { const frame = JSON.parse(raw), result = frame.method === "hello" ? { protocol: 2, principal: { id: "writer", role: "writer" } } : { documentId: "note", epoch: "epoch", revision: 0, prefix: "", file: "notes/note.md", body: "Canonical body", title: "Note", contentHash: "hash", saved: true }; queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: frame.id, ok: true, result }) })); }
    close(code = 1000) { this.readyState = 3; this.onclose?.({ code }); }
  }
  globalThis.WebSocket = Socket;
  let editor;
  try {
    let body = "Canonical body";
    editor = createCollaborationEditor({ url: "ws://localhost/ws", scope: "offline-navigation", documentId: "note", clientId: "writer", drafts: createCollaborationDraftStore(memoryStorage()), editor: { getMarkdown: () => body, applyCollaborativeMarkdown(next) { body = next; return { status: "applied" }; } } });
    editor.connect(); await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(editor.state.status, "saved"); sockets[0].close(1012);
    assert.equal(editor.state.status, "offline"); assert.equal(await editor.flush(), true, "a saved document can be left while the backend is offline");
    inputIntent(editor,"Canonical body plus unpublished draft",[{start:editor.body.length,deleteCount:0,insert:" plus unpublished draft"}]);
    assert.equal(editor.state.dirty, true); assert.equal(editor.state.durableDraft, true); assert.equal(await editor.flush(), false, "an actual offline draft still blocks publication and navigation");
  } finally { editor?.dispose(); globalThis.WebSocket = previous; }
});

test("unproven input remains a durable private draft and never becomes a guessed mutation",async()=>{
  const previous=globalThis.WebSocket,frames=[], reasons=[];
  class Socket{static CONNECTING=0;static OPEN=1;readyState=0;bufferedAmount=0;constructor(){queueMicrotask(()=>{this.readyState=1;this.onopen?.()})}send(raw){const frame=JSON.parse(raw);frames.push(frame);queueMicrotask(()=>this.onmessage?.({data:JSON.stringify({id:frame.id,ok:true,result:frame.method==='hello'?{protocol:2,principal:{id:'writer',role:'writer'}}:{documentId:'note',epoch:'epoch',revision:0,body:'aaaa',title:'Title',contentHash:'hash',saved:true}})}))}close(){this.readyState=3;this.onclose?.({code:1000})}}
  globalThis.WebSocket=Socket;let editor;const drafts=createCollaborationDraftStore(memoryStorage());
  try{
    let body='aaaa';editor=createCollaborationEditor({url:'ws://localhost/ws',scope:'unproven',documentId:'note',clientId:'tab',drafts,onRecovery: code => reasons.push(code),editor:{getMarkdown:()=>body,applyCollaborativeMarkdown(value){body=value;return {status:'applied'}}}});editor.connect();await new Promise(resolve=>setTimeout(resolve,0));
    body='aaa';editor.input(body);assert.equal(editor.state.status,'conflict');assert.equal(await editor.flush(),false);assert.equal(editor.state.durableDraft,true);assert.equal(frames.filter(frame=>frame.method==='edit').length,0);assert.equal(drafts.read({scope:'unproven',principalId:'writer',documentId:'note',clientId:'tab'}).value.body,'aaa');assert.match(editor.state.message,/no verified positional edit range/);assert.deepEqual(reasons,['unproven_input']);
    assert.equal(await editor.resolveConflict('saved'),true);assert.equal(body,'aaaa');assert.equal(editor.state.status,'saved');
  }finally{editor?.dispose();globalThis.WebSocket=previous}
});

test("changed epochs preserve private body/title drafts and unconfirmed receipts", async () => {
  const previous = globalThis.WebSocket;
  try {
    for (const mode of ["body", "title", "uncertain", "unreported"]) {
      let socket, epoch = "old", canonical = "aaaa", rendered = canonical;
      const frames = [], drafts = createCollaborationDraftStore(memoryStorage());
      class Socket {
        static CONNECTING = 0; static OPEN = 1; readyState = 0; bufferedAmount = 0;
        constructor() { socket = this; queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
        send(raw) {
          const frame = JSON.parse(raw); frames.push(frame);
          if (frame.method === "edit") { if (mode === "uncertain") queueMicrotask(() => this.close(1012)); return; }
          queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: frame.id, ok: true, result: frame.method === "hello" ? { protocol: 2, principal: { id: "writer", role: "writer" } } : { documentId: "note", epoch, revision: 0, body: canonical, title: "Title", contentHash: "hash-" + epoch, saved: true } }) }));
        }
        close(code = 1000) { this.readyState = 3; this.onclose?.({ code }); }
      }
      globalThis.WebSocket = Socket;
      const scope = { scope: "epoch-private-" + mode, principalId: "writer", documentId: "note", clientId: "tab" };
      const editor = createCollaborationEditor({ url: "ws://localhost/ws", ...scope, drafts, editor: { getMarkdown: () => rendered, applyCollaborativeMarkdown(value) { rendered = value; return { status: "applied" }; } } });
      try {
        editor.connect(); await new Promise(resolve => setTimeout(resolve, 0));
        if (mode !== "uncertain") socket.close(1012);
        if (mode === "title") editor.inputTitle("Private title");
        else if (mode === "unreported") rendered = "Unreported private source";
        else { rendered = "aaQaa"; inputIntent(editor, rendered, [{ start: 2, deleteCount: 0, insert: "Q" }]); }
        if (mode === "uncertain") { assert.equal(await editor.flush(), false); assert.equal(editor.state.status, "conflict"); }
        epoch = "new"; canonical = "aaaaa"; editor.connect(); await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(editor.state.status, "conflict", mode); assert.equal(await editor.flush(), false);
        assert.equal(editor.body, mode === "title" ? "aaaa" : mode === "unreported" ? "Unreported private source" : "aaQaa");
        assert.equal(editor.title, mode === "title" ? "Private title" : "Title");
        assert.equal(drafts.read(scope).value.body, editor.body); assert.equal(editor.state.durableDraft, true);
        assert.equal(frames.filter(frame => ["edit", "title"].includes(frame.method)).length, mode === "uncertain" ? 1 : 0);
      } finally { editor.dispose(); }
    }
  } finally { globalThis.WebSocket = previous; }
});
