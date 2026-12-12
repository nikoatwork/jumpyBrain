import { createMapController } from "../dist/adapters/http-server/map-controller.js";
import { extractShellFunction as extractFunction } from "./browser-shell-helpers.js";
import * as documentController from "../dist/adapters/http-server/document-controller.js";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

import { graphMemory, initializeMemoryRoot } from "../dist/runtime/index.js";
import { graphPageHtml } from "../dist/adapters/http-server/graph-page.js";
import { startJumpyBrainHttpServer } from "../dist/server/index.js";

function pageScript() {
  return [...graphPageHtml("testnonce").matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].at(-1)[1];
}

function createManualClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimer(callback, delay) {
      const id = nextId++;
      timers.set(id, { callback, at: now + delay });
      return id;
    },
    clearTimer(id) { timers.delete(id); },
    advance(ms) {
      now += ms;
      const ready = [...timers.entries()].filter(([, timer]) => timer.at <= now).sort((a, b) => a[1].at - b[1].at);
      for (const [id, timer] of ready) {
        timers.delete(id);
        timer.callback();
      }
    },
    get pending() { return timers.size; },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function writeGraphFixture(root) {
  await writeFile(path.join(root, "pages", "alpha.md"), [
    "---",
    'id: "mem_a0000000-0000-4000-8000-000000000001"',
    'title: "Alpha"',
    'type: "page"',
    'tags: ["graph", "alpha"]',
    'created_at: "2026-07-04T00:00:00.000Z"',
    "---",
    "",
    "# Alpha",
    "",
    "Alpha links to [[Beta]] and [Gamma](../notes/gamma.md). Missing [[Missing Page]]. Secret graph body should stay bounded.",
  ].join("\n"));
  await writeFile(path.join(root, "notes", "beta.md"), [
    "---",
    'title: "Beta"',
    'type: "note"',
    'tags: ["graph"]',
    "---",
    "",
    "# Beta",
    "",
    "Beta links back to [[Alpha]].",
  ].join("\n"));
  await writeFile(path.join(root, "notes", "gamma.md"), [
    "---",
    'title: "Gamma"',
    'type: "note"',
    "---",
    "",
    "# Gamma",
  ].join("\n"));
  await writeFile(path.join(root, "notes", "orphan.md"), [
    "---",
    'title: "Orphan"',
    'type: "note"',
    "---",
    "",
    "# Orphan",
  ].join("\n"));
}

test("local graph derives document nodes, explicit link edges, unresolved targets, and backlinks from Markdown", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-graph-local-"));
  try {
    await initializeMemoryRoot(root);
    await writeGraphFixture(root);

    const graph = await graphMemory(root, { includeUnresolved: true });

    assert.equal(graph.stats.documents, 4);
    assert.equal(graph.stats.orphans, 1);
    assert.deepEqual(graph.edges.map((edge) => [edge.source, edge.target, edge.kind, edge.resolved]), [
      ["notes/beta.md", "pages/alpha.md", "wiki-link", true],
      ["pages/alpha.md", "notes/beta.md", "wiki-link", true],
      ["pages/alpha.md", "notes/gamma.md", "markdown-link", true],
      ["pages/alpha.md", "unresolved:missing page", "wiki-link", false],
    ]);
    const alpha = graph.nodes.find((node) => node.id === "pages/alpha.md");
    assert.equal(alpha.documentId, "mem_a0000000-0000-4000-8000-000000000001");
    assert.equal(alpha.inDegree, 1);
    assert.equal(alpha.outDegree, 3);

    const focused = await graphMemory(root, { focus: "Alpha", depth: 1, includeUnresolved: false, includeOrphans: false });
    assert.deepEqual(focused.nodes.map((node) => node.id), ["notes/beta.md", "notes/gamma.md", "pages/alpha.md"]);
    assert.equal(focused.edges.length, 3);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function graphNoticeHarness(options = {}) {
  const clock = createManualClock();
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, { textContent: "", hidden: true, children: [], setAttribute() {},
      replaceChildren() { this.children = []; }, append(child) { this.children.push(child); } });
    return elements.get(id);
  };
  const context = vm.createContext({
    systemMessages: { dispatch() {}, clear() {} },
    $: element, document: { createElement: () => ({ textContent: "" }) },
    state: { graphToken: 0, view: "graph", layoutTimer: null }, window: { setTimeout: clock.setTimer, clearTimeout: clock.clearTimer }, graphUrl: () => "/graph.json", render() {},
  });
  vm.runInContext(extractFunction(pageScript(), "setStatus"), context);
  context.state.view = "home"; // Notice/load tests do not need SVG layout.
  for (const id of ["query", "focus"]) element(id).value = "";
  Object.assign(context, createMapController({ state: context.state, element,
    document: context.document, window: context.window,
    fetchGraph: (url, signal) => context.graphJson(url, signal),
    searchNotes: (query, signal) => context.searchNotes(query, signal),
    onWarnings: warnings => { context.warnings = warnings; },
    setStatus: (...args) => context.setStatus(...args),
    onReady: ready => { context.window.__jumpyBrainGraphReady = ready; },
    ...options,
  }));
  context.warnings = [];
  return { context, element, clock };
}

function noticePacket(overrides = {}) {
  return { nodes: [{ nodeKind: "document" }, { nodeKind: "document" }, { nodeKind: "unresolved" }], edges: [],
    stats: { documents: 1636 }, options: { limit: 3 }, warnings: ["Graph response was limited to 3 nodes."], ...overrides };
}

test("map search passes shared matches as neighborhood seeds and never falls back to an unfiltered graph", async () => {
  const { context, element } = graphNoticeHarness();
  element("query").value = "health";
  const requests = [];
  context.searchNotes = async (query, signal) => {
    assert.equal(query, "health"); assert.equal(signal.aborted, false);
    return { files: ["notes/sleep & exercise.md"], warnings: ["Search results may be incomplete."], details: ["Recent edits are being indexed"] };
  };
  context.graphJson = async (url, signal) => {
    requests.push(new URL(url, "http://localhost")); assert.equal(signal.aborted, false);
    return noticePacket({ warnings: [], nodes: [{ nodeKind: "document", file: "notes/sleep & exercise.md" }] });
  };
  await context.loadGraph();
  assert.equal(context.hasCurrentGraph(), true);
  assert.equal(requests[0].searchParams.has("query"), false);
  assert.deepEqual(requests[0].searchParams.getAll("seeds"), ["", "notes/sleep & exercise.md"]);
  assert.equal(context.state.graph.nodes.length, 1);
  context.searchNotes = async () => { throw new Error("Search unavailable"); };
  await context.loadGraph();
  assert.equal(requests.length, 1, "failed search cannot fall back to a literal or unfiltered graph");
  assert.equal(element("error").hidden, false);
});

test("brain scope changes abort pending work and evict cached graph, camera and success identity", async () => {
  let scope = "brain-a";
  const h = graphNoticeHarness({ scope: () => scope });
  const pending = deferred(); let signal;
  h.context.graphJson = async () => noticePacket({ warnings: [] });
  await h.context.loadGraph();
  assert.equal(h.context.hasCurrentGraph(), true);
  h.context.state.pan = { x: 17, y: 22 }; h.context.state.scale = 2;
  h.context.graphJson = (_url, requestedSignal) => { signal = requestedSignal; return pending.promise; };
  const oldBrain = h.context.loadGraph();
  scope = "brain-b";
  assert.equal(h.context.hasCurrentGraph(), false);
  assert.equal(signal.aborted, true);
  assert.equal(h.context.state.graph, null);
  assert.deepEqual(h.context.state.pan, { x: 0, y: 0 });
  assert.equal(h.context.state.scale, 1);
  pending.resolve(noticePacket({ warnings: ["Previous brain warning"] }));
  await oldBrain;
  assert.equal(h.context.state.graph, null, "late old-brain packet cannot revive a graph");
  assert.deepEqual(h.context.warnings, []);
  assert.equal(h.clock.pending, 0, "settled aborted requests release delayed updating indicators");
});

test("HTTP graph file selection applies before the node cap and empty selection returns no nodes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jumpybrain-graph-search-"));
  let server;
  try {
    await initializeMemoryRoot(root); await writeGraphFixture(root);
    server = await startJumpyBrainHttpServer({ root, apiKeys: ["fixture"], port: 0, autoIndex: false });
    const request = async params => {
      const response = await fetch(server.url + "/memories/all/graph.json?" + params, { headers: { Authorization: "Bearer fixture" } });
      assert.equal(response.status, 200); return response.json();
    };
    const unfiltered = await request("limit=1");
    const file = ["pages/alpha.md", "notes/beta.md", "notes/gamma.md", "notes/orphan.md"].find(file => file !== unfiltered.nodes[0].file);
    const selected = await request(new URLSearchParams({ limit: "1", files: file }));
    assert.deepEqual(selected.nodes.map(node => node.file), [file]);
    assert.equal(selected.stats.documents, 4);
    const connected = await request(new URLSearchParams([["files", "pages/alpha.md"], ["files", "notes/beta.md"]]));
    assert.equal(connected.nodes.length, 2); assert.equal(connected.edges.length, 2);
    const empty = await request("files=");
    assert.deepEqual(empty.nodes, []); assert.deepEqual(empty.edges, []);
    assert.equal((await request("files=..%2Foutside.md")).nodes.length, 0);
  } finally { if (server) await server.close(); await rm(root, { recursive: true, force: true }); }
});

test("graph page previews unresolved topics and guards missing-ID documents", async () => {
  const script = pageScript(), messages = [], navigations = [], previews = [];
  const ctx = {
    systemMessages: { dispatch: message => messages.push(message), clear() {} },
    graphTopicPreview: { open: (node, graph) => previews.push({ node, graph }) },
    navigation: { navigate: async url => { navigations.push(url); return true; } }, state: {},
  };
  vm.createContext(ctx);
  vm.runInContext(extractFunction(script, "isValidMemoryDocumentId"), ctx);
  vm.runInContext(extractFunction(script, "selectNode"), ctx);
  const documentId = "mem_a0000000-0000-4000-8000-000000000001";
  await ctx.selectNode({ nodeKind: "unresolved", title: "Missing" });
  await ctx.selectNode({ nodeKind: "document", documentId: "pages/alpha.md" });
  assert.equal(navigations.length, 0);
  assert.equal(previews.length, 1);
  assert.equal(previews[0].node.title, "Missing");
  assert.equal(messages.length, 1);
  await ctx.selectNode({ id: "node", nodeKind: "document", documentId });
  assert.deepEqual(navigations, ["/?note=" + documentId]);
});

test("graph editor document codec isolates read-only frontmatter and preserves body line structure", () => {
  const { splitEditableDocument } = documentController;
  const exact = '---\r\ntitle: "Alpha"\r\n---\r\n\r\n# Alpha\r\n\r\n```text\r\n---\r\n```';
  const parts = splitEditableDocument(exact);
  assert.equal(parts.frontmatterPrefix, '---\r\ntitle: "Alpha"\r\n---\r\n');
  assert.equal(parts.body, '\n# Alpha\n\n```text\n---\n```');
  assert.equal(parts.newline, "\r\n");
  assert.equal(parts.trailingNewline, false);

  const trailing = splitEditableDocument("---\ntitle: T\n---\nbody\n\n");
  assert.equal(trailing.body, "body\n\n");
  assert.equal(trailing.trailingNewline, true);
});

test("graph page warns on unload only while a draft or save is pending", () => {
  for (const pending of [false, true]) {
    const ctx = { companionMode: false, state: { editor: { hasPending: () => pending } } };
    vm.createContext(ctx);
    vm.runInContext(extractFunction(pageScript(), "protectPendingEditorUnload"), ctx);
    const event = { prevented: false, preventDefault() { this.prevented = true; } };
    ctx.protectPendingEditorUnload(event);
    assert.equal(event.prevented, pending);
  }
});

function mapFilterHarness() {
  const clock = createManualClock();
  const listeners = new Map(), elements = new Map(), requests = [];
  const state = { view: "graph", graphToken: 0 };
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: "", checked: true, setAttribute() {},
      replaceChildren() {},
      addEventListener(type, callback) { listeners.set(id + ":" + type, callback); },
    });
    return elements.get(id);
  };
  const pending = [];
  const map = createMapController({ state, element, document: { addEventListener() {} },
    window: { addEventListener() {}, setTimeout: clock.setTimer, clearTimeout: clock.clearTimer },
    fetchGraph(url) { requests.push(new URL(url, "http://localhost")); const request = deferred(); pending.push(request); return request.promise; },
    searchNotes: async () => ({ files: ["notes/body-match.md"], warnings: [] }),
    setStatus() {}, onReady() {},
  });
  map.connect();
  return { clock, state, element, requests, map,
    fire(id, type, event = {}) { listeners.get(id + ":" + type)(event); },
    async finish() {
      state.view = "home";
      for (const request of pending) request.resolve({ nodes: [], edges: [] });
      await Promise.resolve();
    },
  };
}

test("map typing debounces bursts, retains filters and refreshes on clear", async () => {
  const h = mapFilterHarness();
  h.element("query").value = "health";
  h.fire("query", "input");
  h.clock.advance(200);
  h.element("query").value = "health sleep";
  h.fire("query", "input");
  h.element("focus").value = "Selected note";
  h.element("include-orphans").checked = false;
  h.clock.advance(249);
  assert.equal(h.requests.length, 0, "a newer letter replaces pending backend work");
  h.clock.advance(1);
  await Promise.resolve();
  assert.deepEqual(Object.fromEntries(h.requests[0].searchParams), {
    seeds: "notes/body-match.md", neighborLimit: "0", focus: "Selected note", includeUnresolved: "1", includeOrphans: "0",
    includeSnippets: "0", limit: "10000", edgeLimit: "20000",
  });
  h.element("query").value = "";
  h.fire("query", "input");
  h.clock.advance(250);
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].searchParams.has("seeds"), false);
  await h.finish();
});
