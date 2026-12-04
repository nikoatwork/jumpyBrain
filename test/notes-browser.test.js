import { createLiveEditorSession } from "../dist/adapters/http-server/live-editor-session.js";
import { shellFunctions } from "./browser-shell-helpers.js";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { searchPreview, resultEditContext } from "../dist/adapters/http-server/search-presentation.js";
import { graphPageHtml } from "../dist/adapters/http-server/graph-page.js";
import { createFeedbackDiagnostics } from "../dist/adapters/http-server/feedback.js";

const script = [...graphPageHtml("testnonce").matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].at(-1)[1];
// The shared role guard (accessGuardScript) is part of every shell; a test may replace any of it.
const accessGuard = ["accessState", "accessCan", "accessBlocked", "accessWritable", "accessOffered", "accessExplanation", "accessExplanationInline", "accessExplain", "accessDenied", "accessDeniedIn", "accessObserved"];
function runtime(names, globals = {}) {
  const context = vm.createContext({ companionMode: false, connectionStatus: "disconnected", hostedAccess: null, accessNoticeCount: 0, accessRefresh: async () => {}, accessRefused() {}, hostedIdentityChannel: null, hostedPrincipalId: null, hostedPrincipal: null, lifecycleActions: { refresh() {} }, fetch: async () => ({ok:false}), noteWorkspace: { sync() {} }, graphTopicPreview: { close() {} }, relatedPages: { sync() {} }, pageBacklinks: { sync() {} }, livingSources: { sync() {} }, feedback: { close() {}, isOpen: () => false }, map: { reset() {} }, feedbackDiagnostics: createFeedbackDiagnostics(), ...globals });
  vm.runInContext(shellFunctions(script, [...names, ...accessGuard.filter(name => !(name in globals) && !names.includes(name))], context), context);
  return context;
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const docA = "mem_a0000000-0000-4000-8000-000000000001";
const docB = "mem_b0000000-0000-4000-8000-000000000001";
function hit(id = docA, title = "Alpha", file = "notes/alpha.md") {
  return { id: "qmd-hit", snippet: "Body-only search phrase.", provenance: { file, metadata: { id, title } } };
}
function searchHarness(extra = {}) {
  const timers = new Map();
  const requests = [];
  let nextTimer = 0;
  const { createNoteSearch } = runtime(["isValidMemoryDocumentId", "normalizeNoteResults", "createNoteSearch"]);
  const search = createNoteSearch({
    ...extra,
    setTimer: (run, delay) => { assert.equal(delay, 180); timers.set(++nextTimer, run); return nextTimer; },
    clearTimer: (id) => timers.delete(id),
    abortController: () => new AbortController(),
    fetch: (query, signal) => { const request = { query, signal, ...deferred() }; requests.push(request); return request.promise; },
    onChange: () => {},
  });
  return { search, timers, requests, run() { for (const [id, run] of timers) { timers.delete(id); run(); } } };
}

test("connection reflects confirmed auth, ignores old credentials, and preserves auth on application errors", async () => {
  const requests = [];
  const context = runtime(["graphFetch"], {
    activeApiKey: "saved-key", credentialRevision: 0, connectionStatus: "checking",
    apiKeyInput: { value: "unsaved-dialog-edit" },
    renderConnection: () => {},
    fetch: (url, options) => { const request = { options, ...deferred() }; requests.push(request); return request.promise; },
  });
  const refused = [];
  context.accessRefused = (code) => refused.push(code);
  const send = async (status, code) => {
    const pending = context.graphFetch("/memories/all/recent");
    requests.at(-1).resolve(new Response(code ? JSON.stringify({ error: { code } }) : "", { status }));
    await pending;
  };
  await send(200);
  assert.equal(context.connectionStatus, "connected");
  assert.equal(requests[0].options.headers.Authorization, "Bearer saved-key");
  await send(409);
  assert.equal(context.connectionStatus, "connected", "save errors must not imply an auth failure");
  await send(500);
  assert.equal(context.connectionStatus, "connected");
  await send(401);
  assert.equal(context.connectionStatus, "disconnected");
  await send(200);
  await send(403, "untrusted_origin");
  assert.equal(context.connectionStatus, "disconnected");
  assert.deepEqual(refused, []);
  // A refusal over the key's role comes from a working connection: it is explained, not shown as disconnected.
  await send(200);
  for (const code of ["read_only", "admin_required", "access_unconfirmed"]) {
    await send(403, code);
    assert.equal(context.connectionStatus, "connected", code);
  }
  assert.deepEqual(refused, ["read_only", "admin_required", "access_unconfirmed"]);
  await send(403);
  assert.equal(context.connectionStatus, "disconnected");
  const stale = context.graphFetch("/memories/all/recent");
  context.activeApiKey = "";
  context.credentialRevision++;
  requests.at(-1).resolve({ status: 200, ok: true });
  await stale;
  assert.equal(context.connectionStatus, "disconnected", "late responses cannot reconnect a cleared key");
  const offline = context.graphFetch("/memories/all/recent");
  requests.at(-1).reject(new Error("offline"));
  await assert.rejects(offline);
  assert.equal(context.connectionStatus, "unavailable");
});

test("connection settings mask keys, discard canceled edits, and remove persisted credentials", async () => {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, { dataset: {}, setAttribute(name, value) { this[name] = value; } });
    return elements.get(id);
  };
  const removed = [];
  let graphResets = 0;
  let retainedRefreshes = 0;
  const context = runtime(["renderConnection", "maskApiKey", "closeConnection", "setConnectionKey"], {
    lifecycleActions: { refresh() { retainedRefreshes++; } },
    $, systemMessages: { sync() {} }, map: { reset() { graphResets++; } }, cancelReferenceInteraction() {}, activeApiKey: "saved-key", credentialRevision: 0, connectionStatus: "connected",
    apiKeyInput: { value: "unsaved-edit", type: "text" },
    connectionDialog: { close() {} }, localStorage: { removeItem: (key) => removed.push(key) }, fetch: async () => ({ ok: true }),
  });
  context.renderConnection();
  assert.equal($("open-connection")["aria-label"], "Connected · Connection settings");
  assert.equal($("disconnect").hidden, false);
  context.closeConnection();
  assert.equal(context.apiKeyInput.value, "saved-key");
  assert.equal(context.apiKeyInput.type, "password");
  assert.equal($("toggle-api-key").textContent, "Show key", "closing masks the key again");
  context.fetch = async () => ({ ok: false });
  await assert.rejects(context.setConnectionKey(""), /Sign out failed/, "a sign-out the server did not confirm changes nothing here");
  assert.equal(context.activeApiKey, "saved-key");
  assert.equal(context.credentialRevision, 0);
  context.fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
  await assert.rejects(context.setConnectionKey("typo"), /not accepted/, "a refused key changes nothing: the current sign-in stays");
  assert.equal(context.activeApiKey, "saved-key");
  assert.equal(context.credentialRevision, 0);
  context.fetch = async () => ({ ok: true });
  await context.setConnectionKey("");
  assert.equal(context.activeApiKey, "");
  assert.equal(context.apiKeyInput.value, "");
  assert.equal(context.credentialRevision, 1);
  assert.equal(graphResets, 1, "credential changes evict the prior graph scope");
  assert.equal(retainedRefreshes, 1, "credential changes refresh the retained-version scope");
  assert.equal($("open-connection")["aria-label"], "Connect · Connection settings");
  assert.equal($("disconnect").hidden, true);
  assert.deepEqual(removed, ["jumpybrain.graph.apiKey"]);
  context.localStorage.removeItem = () => { throw new Error("storage blocked"); };
  await assert.doesNotReject(() => context.setConnectionKey(""));
});

test("recent notes cancel stale loads and recover from auth, network, and malformed responses", async () => {
  const requests = [], changes = [];
  const { createRecentNotes } = runtime(["isValidMemoryDocumentId", "createRecentNotes"]);
  const recent = createRecentNotes({
    abortController: () => new AbortController(),
    fetch: (signal) => { const request = { signal, ...deferred() }; requests.push(request); return request.promise; },
    onChange: (value) => changes.push(value),
  });
  recent.load(); recent.load();
  assert.equal(requests[0].signal.aborted, true);
  requests[1].resolve({ notes: [{ id: docB, title: "Latest" }, { id: "invalid" }] }); await tick();
  assert.equal(changes.at(-1).notes.length, 1);
  assert.equal(changes.at(-1).notes[0].id, docB);
  requests[0].resolve({ notes: [{ id: docA }] }); await tick();
  assert.equal(changes.at(-1).notes[0].id, docB);
  recent.load(); requests[2].reject({ status: 401 }); await tick();
  assert.equal(changes.at(-1).status, "auth");
  recent.load(); requests[3].reject(new Error("offline")); await tick();
  assert.equal(changes.at(-1).status, "error");
  recent.load(); requests[4].resolve({}); await tick();
  assert.equal(changes.at(-1).status, "error");
  recent.load(); requests[5].resolve({ notes: [] }); await tick();
  assert.equal(changes.at(-1).status, "ready");
  assert.equal(changes.at(-1).notes.length, 0);
  recent.load(); recent.cancel();
  const count = changes.length;
  requests[6].resolve({ notes: [{ id: docA }] }); await tick();
  assert.equal(changes.length, count);
});

test("home puts a prominent capture action before secondary search", () => {
  const html = graphPageHtml("testnonce");
  assert.ok(html.indexOf('id="home-new"') < html.indexOf('id="home-search"'));
  assert.match(html, /id="home-new" class="button button-primary home-action" aria-label="New note"/, "capture uses the primary button");
  assert.match(html, /id="home-search" class="quiet-button quiet-button--plain home-action"/, "search stays a plain secondary action");
  assert.match(html, /class="kbd new-shortcut" aria-hidden="true"/);
  assert.match(html, /setAttribute\("aria-keyshortcuts"/);
});

test("note view uses themed borderless proportional editing with an accessible name field", () => {
  const html = graphPageHtml("testnonce");
  assert.match(html, /--surface: #e6dac4;/);
  const editorStyle = html.match(/#note-editor \{[^}]+\}/)[0];
  assert.match(editorStyle, /background: var\(--surface\)/);
  assert.match(editorStyle, /border: 0/);
  assert.match(editorStyle, /var\(--font-writing\)/);
  assert.doesNotMatch(html, /--writing-font\b/, "writing surface uses the --font-writing token directly");
  assert.doesNotMatch(editorStyle, /monospace/);
  assert.match(html, /#note-editor:focus[^}]+outline: none/);
  assert.match(html, /id="note-name" aria-label="Page name" aria-describedby="note-save-error"/);
});

test("note result identity uses canonical metadata IDs, deduplicates hits, and retains unavailable rows", () => {
  const { normalizeNoteResults } = runtime(["isValidMemoryDocumentId", "normalizeNoteResults"]);
  const results = normalizeNoteResults([
    hit(), hit(docA, "duplicate"), hit(undefined, "ID-less"),
    hit("qmd-not-a-document", "Missing", "sessions/no-id.md"),
    hit(docB, '<img src=x onerror="alert(1)">', "pages/beta.md"),
  ]);
  assert.equal(results.length, 3);
  assert.equal(results[0].documentId, docA);
  assert.equal(results[1].documentId, docB);
  assert.equal(results[2].documentId, null);
  const crowded = normalizeNoteResults([...Array.from({ length: 12 }, (_, n) => hit("bad-id", "Missing", "notes/legacy-" + n)), hit(docB)]);
  assert.equal(crowded[0].documentId, docB, "unavailable rows must not crowd out usable notes");
  assert.equal(normalizeNoteResults(null).length, 0);
});

test("search debounces bursts, cancels requests, and ignores late query/closed-dialog responses", async () => {
  const { search, requests, run, timers } = searchHarness();
  search.query("a"); search.query("al"); search.query("alpha");
  assert.equal(timers.size, 1);
  run();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].query, "alpha");
  search.query("beta");
  assert.equal(requests[0].signal.aborted, true);
  run();
  requests[1].resolve({ results: [hit(docB, "Beta")], index: { stale: true } });
  await tick();
  assert.equal(search.state.results[0].documentId, docB);
  assert.equal(search.state.stale, true);
  requests[0].resolve({ results: [hit()] });
  await tick();
  assert.equal(search.state.results[0].documentId, docB);
  search.query("closed"); run(); search.cancel();
  assert.equal(requests[2].signal.aborted, true);
  requests[2].resolve({ results: [hit()] }); await tick();
  assert.equal(search.state.results.length, 0);
  search.query("   ");
  assert.equal(search.state.status, "idle");
  assert.equal(timers.size, 0);
  assert.equal(requests.length, 3);
});

test("search excludes the current canonical page before limiting and selecting results", async () => {
  let currentId = docA;
  const { search, requests } = searchHarness({ resultLimit: 1, getExcludedDocumentId: () => currentId });
  const results = [hit(docA), hit(docA, "Another passage"), hit(docB, "Alpha", "pages/beta.md")];
  search.query("alpha", true);
  requests.at(-1).resolve({ results }); await tick();
  assert.deepEqual(Array.from(search.state.results, (result) => result.documentId), [docB]);
  assert.equal(search.state.selected, 0);
  search.move(1);
  assert.equal(search.state.results[search.state.selected].documentId, docB);
  assert.equal(results.length, 3, "filtering must not mutate the shared search response");

  currentId = docB;
  search.query("alpha", true);
  requests.at(-1).resolve({ results }); await tick();
  assert.equal(search.state.results[0].documentId, docA, "each query uses the current page identity");

  search.query("only current", true);
  requests.at(-1).resolve({ results: [hit(docB)] }); await tick();
  assert.equal(search.state.results.length, 0);
  assert.equal(search.state.selected, -1);
  assert.match(search.state.message, /No notes found/);

  currentId = null;
  search.query("alpha", true);
  requests.at(-1).resolve({ results }); await tick();
  assert.equal(search.state.results[0].documentId, docA);
});

test("web and Mac navigation search exclude the current page while reference and non-page searches stay unchanged", () => {
  const context = vm.createContext({
    companionMode: true, searchMode: "navigate", state: { view: "note", editor: { state: { documentId: docA } } },
    createNoteSearch: (options) => options, renderNoteSearch() {},
  });
  const start = script.indexOf("const noteSearch = createNoteSearch({");
  const end = script.indexOf("\n});", start) + "\n});".length;
  assert.ok(start >= 0 && end > start);
  vm.runInContext(script.slice(start, end) + "\nglobalThis.options = noteSearch;", context);
  assert.equal(context.options.getExcludedDocumentId(), docA);
  context.searchMode = "insert";
  assert.equal(context.options.getExcludedDocumentId(), null);
  context.searchMode = "navigate";
  context.state.view = "home";
  assert.equal(context.options.getExcludedDocumentId(), null);
  context.state.view = "graph";
  assert.equal(context.options.getExcludedDocumentId(), null);
  context.state.view = "note";
  context.state.editor = null;
  assert.equal(context.options.getExcludedDocumentId(), undefined);
  context.state.editor = { state: { documentId: docA } };
  context.companionMode = false;
  assert.equal(context.options.getExcludedDocumentId(), docA);
});

test("search handles empty, missing-ID, auth, index/server, rate-limit, and network states", async () => {
  const { search, requests, run } = searchHarness();
  search.query("none"); run(); requests.at(-1).resolve({ results: [], index: { stale: false } }); await tick();
  assert.match(search.state.message, /No notes found/);
  assert.equal(search.state.selected, -1);
  search.query("missing"); run(); requests.at(-1).resolve({ results: [hit("bad-id")] }); await tick();
  assert.equal(search.state.selected, -1);
  assert.match(search.state.message, /need memory IDs/);
  search.move(1);
  assert.equal(search.state.selected, -1);
  for (const status of [401, 403, 500, 429, undefined]) {
    search.query("failure", true);
    requests.at(-1).reject(Object.assign(new Error("private server detail"), { status })); await tick();
    assert.equal(search.state.status, status === 401 || status === 403 ? "auth" : "error");
    assert.doesNotMatch(search.state.message, /private server detail/);
    if (status === 500) assert.match(search.state.message, /index/);
  }
  search.query("retry", true);
  requests.at(-1).resolve({ results: [hit(), hit("bad", "Unavailable", "notes/no-id.md"), hit(docB)] }); await tick();
  assert.equal(search.state.status, "ready");
  assert.equal(search.state.selected, 0);
  search.move(1); assert.equal(search.state.selected, 1);
  search.move(1); assert.equal(search.state.selected, 0);
  search.move(-1); assert.equal(search.state.selected, 1);
});

test("inline search retains matching rows while loading and still rejects stale responses", async () => {
  const { search, run, requests } = searchHarness({ retainResultsWhileLoading: true });
  search.query("a"); run();
  requests[0].resolve({ results: [hit(docA, "Daily reflection"), hit(docB, "Writing practice")], index: { stale: false } });
  await tick();
  search.query("da");
  assert.equal(search.state.status, "loading");
  assert.equal(search.state.results.length, 1);
  assert.equal(search.state.results[0].documentId, docA);
  assert.equal(search.state.selected, 0);
  run();
  search.query("daily"); run();
  assert.equal(requests[1].signal.aborted, true);
  requests[1].resolve({ results: [hit(docB, "Outdated response")] });
  await tick();
  assert.equal(search.state.results[0].documentId, docA);
  requests[2].resolve({ results: [hit(docA, "Daily reflection")], index: { stale: false } });
  await tick();
  assert.equal(search.state.status, "ready");
  search.query("xyz");
  assert.equal(search.state.results.length, 0, "unrelated old rows must not remain selectable");
  search.query("");
  assert.equal(search.state.results.length, 0);
});

test("local saves keep search stale across older clean responses until a later fresh query", async () => {
  const { search, requests, run } = searchHarness();
  search.query("during save"); run();
  search.markStale();
  requests[0].resolve({ results: [], index: { stale: false } }); await tick();
  assert.equal(search.state.stale, true, "pre-save response cannot clear local write freshness");
  search.query("after save");
  assert.equal(search.state.stale, true);
  run(); requests[1].resolve({ results: [], index: { stale: false } }); await tick();
  assert.equal(search.state.stale, false, "a later query can confirm a refreshed index");
  search.markStale();
  assert.equal(search.state.stale, true, "a PUT completing after search updates the visible palette");
});

test("dialog Tab wrapping excludes hidden/disabled controls and stays inside both directions", () => {
  const document = { activeElement: null };
  const control = (disabled = false, visible = true) => ({ disabled, tabIndex: 0, getClientRects: () => visible ? [1] : [], focus() { document.activeElement = this; } });
  const first = control(), last = control(), hidden = control(false, false), disabled = control(true);
  const { wrapDialogFocus } = runtime(["wrapDialogFocus"], { document });
  const event = { key: "Tab", currentTarget: { querySelectorAll: () => [first, hidden, disabled, last] }, preventDefault() { this.prevented = true; } };
  document.activeElement = last;
  wrapDialogFocus(event);
  assert.equal(document.activeElement, first);
  assert.equal(event.prevented, true);
  wrapDialogFocus({ ...event, shiftKey: true });
  assert.equal(document.activeElement, last);
});

test("result rendering uses text nodes for untrusted titles, excerpts, and paths", () => {
  function element() {
    return { children: [], attrs: {}, hidden: false, textContent: "", append(...children) { this.children.push(...children); }, replaceChildren() { this.children = []; }, setAttribute(key, value) { this.attrs[key] = value; }, removeAttribute(key) { delete this.attrs[key]; }, addEventListener() {}, scrollIntoView() {}, set innerHTML(_) { throw new Error("untrusted HTML insertion"); } };
  }
  const elements = new Map();
  const $ = (id) => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  const { renderNoteSearch } = runtime(["renderNoteSearch"], {
    browserActor: {}, searchOffset: 0, JumpyBrainBrowser: { searchPreview, resultEditContext, appendSearchHighlight: (element, text) => { element.textContent = text; } }, $, document: { createElement: element, createElementNS: element }, chooseSearchResult() {}, searchMode: "navigate" });
  const malicious = '<script>alert("x")</script>';
  const search = { results: [{ documentId: docA, title: malicious, snippet: malicious, file: malicious }], selected: 0, status: "ready", message: "ready", stale: true };
  renderNoteSearch(search);
  const row = $("search-results").children[0];
  assert.equal(row.children[0].attrs["class"], "search-result-icon");
  assert.equal(row.children[0].attrs["aria-hidden"], "true");
  const content = row.children[1];
  assert.equal(content.className, "search-result-content");
  assert.deepEqual(content.children.map(child => child.textContent), [malicious, "No preview text", malicious]);
  assert.equal(content.children[0].title, malicious);
  assert.equal(content.children[1].className, "search-result-preview");
  assert.equal(content.children[2].title, malicious);
  assert.equal(row.attrs["aria-selected"], "true");
  assert.equal($("search-refresh-index").hidden, false);
  search.stale = false;
  renderNoteSearch(search);
  assert.equal($("search-results").children[0], row, "freshness updates must preserve the mouse/touch target");
  search.selected = -1;
  renderNoteSearch(search);
  assert.equal($("search-results").children[0], row, "selection updates must not replace result rows either");
  assert.equal(row.attrs["aria-selected"], "false");
  search.results = [{ documentId: docB, title: "Beta", snippet: "new", file: "notes/beta.md", recognition: { updatedAt: "2026-10-22", editor: { kind: "agent", name: malicious } } }];
  renderNoteSearch(search);
  assert.notEqual($("search-results").children[0], row, "a new query's results should replace old rows");
  const known = $("search-results").children[0];
  assert.equal(known.children[2].className, "search-result-age list-meta");
  assert.match(known.children[2].textContent, /^Edited /);
  assert.match(known.children[2].attrs["aria-label"], /Last edited 2026-10-22/);
  assert.doesNotMatch(known.children[2].title, /Declared editor|Created/);
  assert.deepEqual(known.children[1].children.map(child => child.textContent), ["Beta", "new", "notes/beta.md"]);
  search.results = [{ title: "Unavailable", snippet: "body", file: "notes/missing.md" }];
  renderNoteSearch(search);
  const unavailable = $("search-results").children[0];
  assert.equal(unavailable.attrs["aria-disabled"], "true");
  assert.equal(unavailable.children[1].children[3].textContent, "Unavailable: missing memory ID");
});

test("choosing a result navigates to its detail URL and explains save-guard rejection", async () => {
  const pending = deferred();
  const message = { textContent: "" };
  const calls = [];
  let closes = 0;
  const context = runtime(["chooseSearchResult"], {
    selectingResult: false,
    searchMode: "navigate",
    $: () => message,
    shellUrl: () => "/?note=" + docA,
    closeSearch: () => closes++,
    noteSearch: { cancel() {} },
    state: { editor: { state: { saveStatus: "failed" } } },
    navigation: { navigate(url) { calls.push(url); return pending.promise; } },
  });
  const opening = context.chooseSearchResult({ documentId: docB });
  assert.deepEqual(calls, ["/?note=" + docB]);
  assert.equal(closes, 0, "keep search visible until navigation has been approved");
  assert.equal(message.textContent, "Opening note…");
  await context.chooseSearchResult({ documentId: docB });
  assert.equal(calls.length, 1, "double-click must not request a second navigation");
  pending.resolve(false);
  await opening;
  assert.match(message.textContent, /Save failed.*retry saving/);
  assert.equal(context.selectingResult, false);
  assert.equal(closes, 0);
  await context.chooseSearchResult({ documentId: docA });
  assert.equal(closes, 1, "choosing the current note just dismisses search");
  await context.chooseSearchResult({ documentId: null });
  assert.equal(calls.length, 1);
  context.navigation.navigate = async (url) => { calls.push(url); return true; };
  await context.chooseSearchResult({ documentId: docB });
  assert.equal(calls.length, 2, "selection can be retried after a rejected navigation");
  assert.equal(context.selectingResult, false);
});

test("choosing the current companion search result closes search without duplicating scoped history", async () => {
  let closes = 0;
  const context = runtime(["chooseSearchResult"], {
    selectingResult: false, searchMode: "navigate", companionMode: true,
    companionScopeUrl: url => url + "&brain=a",
    shellUrl: () => "/?note=" + docA + "&brain=a",
    closeSearch: () => closes++,
    navigation: { navigate() { assert.fail("current scoped page must not navigate"); } },
  });
  await context.chooseSearchResult({ documentId: docA });
  assert.equal(closes, 1);
  assert.equal(context.selectingResult, false);
});

function navigationHarness(beforeLeave = async () => true, extra = {}) {
  const { createPageNavigation } = runtime(["createPageNavigation"]);
  const entries = [{ index: 0, url: "/" }];
  let position = 0;
  let shown = "/";
  let checks = 0;
  const go = [];
  const nav = createPageNavigation({
    initial: entries[0],
    beforeLeave: () => { checks++; return beforeLeave(); },
    push(entry) { entries.splice(position + 1); entries.push(entry); position++; },
    go(delta) { assert.notEqual(delta, 0, "history.go(0) would reload"); go.push(delta); },
    show(url) { shown = url; },
    ...extra,
  });
  async function event(delta) {
    position += delta;
    assert.ok(entries[position], "valid history destination");
    // Browser dispatch does not wait for an async listener.
    nav.pop(entries[position]);
    await tick();
  }
  async function drain() { for (let n = 0; go.length && n < 20; n++) await event(go.shift()); assert.equal(go.length, 0, "no history loop"); }
  return { nav, entries, go, event, drain, get url() { return entries[position].url; }, get shown() { return shown; }, get checks() { return checks; } };
}

test("page navigation preserves Back/Forward entries, including a failed-save traversal", async () => {
  let allowed = true;
  const h = navigationHarness(async () => allowed);
  assert.equal(await h.nav.navigate("/?note=" + docA), true);
  assert.equal(await h.nav.navigate("/?note=" + docB), true);
  await h.event(-1); await h.drain();
  assert.equal(h.shown, "/?note=" + docA);
  assert.equal(h.url, h.shown);
  await h.event(1); await h.drain();
  assert.equal(h.shown, "/?note=" + docB);
  allowed = false;
  await h.event(-1); await h.drain();
  assert.equal(h.url, "/?note=" + docB);
  assert.equal(h.shown, h.url);
  assert.equal(h.entries[1].url, "/?note=" + docA, "failed Back must not replace the target entry");
  allowed = true;
  await h.event(-2); await h.drain();
  assert.equal(h.url, "/");
  assert.equal(h.shown, "/");
});

test("desktop Back uses the same failed-save guard and ignores frozen/busy input", async () => {
  let allowed = true, blocked = false;
  const h = navigationHarness(async () => allowed, { blocked: () => blocked });
  await h.nav.navigate("/?note=" + docA);
  allowed = false;
  h.nav.back(); await h.drain();
  assert.equal(h.shown, "/?note=" + docA);
  assert.equal(h.url, h.shown);
  blocked = true;
  h.nav.back();
  assert.equal(h.go.length, 0);
  blocked = false; allowed = true;
  h.nav.back(); await h.drain();
  assert.equal(h.shown, "/");
});

test("same scoped destination does not add a desktop/browser history entry", async () => {
  const h = navigationHarness(async () => true, { scope: url => url.includes("brain=") ? url : url + "?brain=a" });
  assert.equal(await h.nav.navigate("/graph"), true);
  assert.equal(await h.nav.navigate("/graph"), false);
  assert.equal(h.entries.length, 2);
  assert.equal(await h.nav.navigate(async () => "/graph"), true, "resolved self-reference still completes its guarded load");
  assert.equal(h.entries.length, 2, "resolved destinations must not duplicate history either");
  assert.equal(h.shown, "/graph?brain=a");
});

test("workspace controls retain five previous destinations and clear Forward on branching", async () => {
  const h = navigationHarness();
  assert.deepEqual(h.nav.availability(), { back: false, forward: false });
  for (let n = 1; n <= 8; n++) await h.nav.navigate("/?note=" + n);
  for (let n = 7; n >= 3; n--) {
    h.nav.back(); h.nav.back(); // Repeated input before popstate must traverse once.
    await h.drain();
    assert.equal(h.shown, "/?note=" + n);
  }
  h.nav.back(); assert.equal(h.go.length, 0);
  assert.deepEqual(h.nav.availability(), { back: false, forward: true });
  h.nav.forward(); await h.drain();
  assert.equal(h.shown, "/?note=4");
  await h.nav.navigate("/graph");
  assert.equal(h.nav.availability().forward, false);
  h.nav.back(); await h.drain();
  assert.equal(h.shown, "/?note=4");
  h.nav.forward(); await h.drain();
  assert.equal(h.shown, "/graph");
});

test("Settings detours do not consume the app trail, and reset clears it", async () => {
  const h = navigationHarness();
  await h.nav.navigate("/graph");
  await h.nav.navigate("/?note=" + docA);
  for (const section of ["", "?section=appearance", "?section=extensions"]) {
    await h.nav.navigate("/settings" + section);
    assert.deepEqual(h.nav.availability(), { back: false, forward: false });
  }
  await h.nav.navigate("/?note=" + docA);
  h.nav.back(); await h.drain();
  assert.equal(h.shown, "/graph");
  h.nav.forward(); await h.drain();
  assert.equal(h.shown, "/?note=" + docA);
  h.nav.reset({ url: "/?brain=b", index: 0 });
  assert.deepEqual(h.nav.availability(), { back: false, forward: false });
});

test("Forward preserves the draft and destination after a failed save and freezes while pending", async () => {
  let allowed = true, blocked = false;
  const h = navigationHarness(async () => allowed, { blocked: () => blocked });
  await h.nav.navigate("/graph");
  await h.nav.navigate("/?note=" + docA);
  h.nav.back(); await h.drain();
  allowed = false;
  h.nav.forward(); await h.drain();
  assert.equal(h.shown, "/graph");
  assert.equal(h.url, "/graph");
  assert.equal(h.nav.availability().forward, true);
  blocked = true;
  h.nav.forward(); assert.equal(h.go.length, 0);
  assert.deepEqual(h.nav.availability(), { back: false, forward: false });
  blocked = false; allowed = true;
  h.nav.forward(); await h.drain();
  assert.equal(h.shown, "/?note=" + docA);
});

test("overlapping navigation is blocked while a save is pending", async () => {
  let save = null;
  const h = navigationHarness(() => save ? save.promise : Promise.resolve(true));
  await h.nav.navigate("/?note=" + docA);
  save = deferred();
  const navigating = h.nav.navigate("/graph");
  h.nav.back();
  assert.equal(h.go.length, 0, "native Back must not queue while save/navigation is busy");
  assert.equal(await h.nav.navigate("/"), false);
  assert.equal(h.url, "/?note=" + docA);
  await h.event(-1); await h.drain();
  assert.equal(h.url, "/?note=" + docA, "Back during save restores current URL");
  save.resolve(true);
  assert.equal(await navigating, true);
  assert.equal(h.url, "/graph");
  assert.equal(h.shown, h.url);
});

test("failed in-app navigation also waits for an overlapping history restoration", async () => {
  let save = null;
  const h = navigationHarness(() => save ? save.promise : Promise.resolve(true));
  await h.nav.navigate("/?note=" + docA);
  save = deferred();
  const navigation = h.nav.navigate("/graph");
  await h.event(-1);
  save.resolve(false);
  await h.drain();
  assert.equal(await navigation, false);
  assert.equal(h.url, "/?note=" + docA);
  assert.equal(h.shown, h.url);
});

test("late document GETs cannot overwrite a new full-page selection", async () => {
  const elements = new Map();
  const $ = (id) => { if (!elements.has(id)) elements.set(id, { hidden: true, value: "", textContent: "", dataset: {}, focus() {} }); return elements.get(id); };
  const reads = [];
  const state = { noteToken: 0, editor: null };
  const richEditor = { markdown: "", setMarkdown(value) { this.markdown = value; }, getMarkdown() { return this.markdown; }, focus() {} };
  const context = runtime(["showNote", "isValidMemoryDocumentId", "noteLoadError"], {
    $, state, richEditor, document: { title: "" }, window: { setTimeout, clearTimeout },
    stagedReferenceNote: null, credentialRevision: 0, cancelReferenceInteraction() {},
    splitEditableDocument() {}, composeEditableDocument() {}, writeGraphDocument() {}, syncEditorUi() {},
    searchDialog: { open: false }, connectionDialog: { open: false }, dreamDialog: { open: false },
    readGraphDocument(id) { const read = { id, ...deferred() }; reads.push(read); return read.promise; },
    createNoteSession() { return { state: {}, cancel() {}, connect: async () => {}, hydrate(payload) { richEditor.setMarkdown(payload.content); } }; },
  });
  const first = context.showNote(docA);
  const second = context.showNote(docB);
  reads[1].resolve({ title: "Beta", content: "body B", contentHash: "b" }); await second;
  reads[0].resolve({ title: "Alpha", content: "body A", contentHash: "a" }); await first;
  assert.equal($("note-title").textContent, "Beta");
  assert.equal(richEditor.getMarkdown(), "body B");
  assert.equal(context.document.title, "Beta · jumpyBrain");
});


// Exercise the real save guard, navigation lock, and editor; only browser/transport
// boundaries are fake. Deferred I/O and inert timers make every race explicit.
function referenceHarness({ dirty = true } = {}) {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, {
      hidden: true, value: "", textContent: "", dataset: {}, open: false,
      focus() {}, select() {}, setAttribute() {},
      showModal() { this.open = true; }, close() { this.open = false; },
    });
    return elements.get(id);
  };
  const notice = { hidden: true, textContent: "", dataset: {} };
  const toast = {
    show(source, text, options = {}) { notice.hidden = false; notice.textContent = text; notice.dataset.error = String(Boolean(options.error)); },
    clear() { notice.hidden = true; notice.textContent = ""; },
  };
  const writes = [], resolves = [], reads = [], pushes = [], shows = [];
  const timers = new Map();
  let timer = 0, dismissed = 0;
  const window = {
    setTimeout(run) { timers.set(++timer, run); return timer; },
    clearTimeout(id) { timers.delete(id); },
  };
  const richEditor = {
    markdown: "", setMarkdown(value) { this.markdown = value; },
    getMarkdown() { return this.markdown; }, focus() {}, captureSelection() { return {}; },
  };
  const state = { noteToken: 1, editor: null };
  const context = runtime([
    "activatePageReference", "cancelReferenceInteraction", "referenceMessage",
    "createPageNavigation", "requestEditorNavigation", "createDocumentEditor",
    "splitEditableDocument", "composeEditableDocument", "withEditableTitle",
    "isValidMemoryDocumentId", "showNote", "noteLoadError", "setConnectionKey",
    "closeConnection", "maskApiKey", "renderConnection", "openConnection", "openSearch",
  ], {
    $, state, window, richEditor, toast, systemMessages: { sync() {} }, AbortController, document: { title: "", activeElement: null },
    credentialRevision: 0, referenceRequest: null, stagedReferenceNote: null, browserActor: { kind: "human" },
    activeApiKey: "old-key", connectionStatus: "connected", apiKeyInput: $("api-key"),
    localStorage: { setItem() {}, removeItem() {} }, reopenSearch: false,
    searchMode: "navigate", referenceSelection: null, searchOrigin: null,
    searchDocument: null, searchSelection: null,
    searchDialog: $("note-search"), connectionDialog: $("connection"), dreamDialog: $("dream"),
    noteSearch: { markStale() {}, query() {} },
    referenceAutocomplete: { dismiss() { dismissed++; }, markStale() {} },
    syncEditorUi(editorState) { richEditor.setMarkdown(editorState.draft); },
    createNoteSession(generation, documentId) {
      const session = createLiveEditorSession({ generation, documentId, editor: richEditor,
        isCurrent: () => state.editor === session, scope: () => String(context.credentialRevision),
        onChange: current => context.syncEditorUi(current),
        connection: async () => { throw new Error("Live transport unavailable in the navigation fixture"); },
        reopen: async () => false,
      });
      return session;
    },
    graphJson(url, options) {
      const request = { url, options, ...deferred() }; resolves.push(request); return request.promise;
    },
    readGraphDocument(id, options) {
      const request = { id, options, ...deferred() }; reads.push(request); return request.promise;
    },
    writeGraphDocument(id, content, hash) {
      const request = { id, content, hash, ...deferred() }; writes.push(request); return request.promise;
    },
  });
  const origin = context.createDocumentEditor({
    generation: 1, documentId: docA, debounceMs: 750,
    setTimer: window.setTimeout, clearTimer: window.clearTimeout,
    splitDocument: context.splitEditableDocument, composeDocument: context.composeEditableDocument,
    readDocument: context.readGraphDocument, writeDocument: context.writeGraphDocument,
    isCurrent: () => state.editor === origin,
    onChange: context.syncEditorUi,
  });
  state.editor = origin;
  origin.hydrate({ content: "Original body", contentHash: "original-hash", title: "Alpha" });
  origin.setEditing(true);
  if (dirty) origin.input("Current unsaved draft");
  context.navigation = context.createPageNavigation({
    initial: { url: "/?note=" + docA, index: 0 },
    beforeLeave: () => context.requestEditorNavigation(() => {}),
    resume: () => state.editor?.setNavigationPending(false),
    push(entry) { pushes.push(entry); },
    show(url) { shows.push(context.showNote(new URL(url, "http://test").searchParams.get("note"))); },
    go() { assert.fail("unexpected history traversal"); },
  });
  return {
    context, $, notice, state, origin, writes, resolves, reads, pushes, shows, richEditor,
    get dismissed() { return dismissed; },
    activate(title = "Beta") { return context.activatePageReference(title); },
    async saved() { writes.at(-1).resolve({ newContentHash: "saved-hash" }); await tick(); },
    async found() { resolves.at(-1).resolve({ status: "found", id: docB }); await tick(); },
    payload: { content: "Confirmed target body", contentHash: "target-hash", title: "Beta", frontmatter: { id: docB } },
  };
}

function assertRetained(h, draft = "Current unsaved draft") {
  assert.equal(h.state.editor, h.origin);
  assert.equal(h.origin.state.draft, draft);
  assert.equal(h.richEditor.getMarkdown(), draft);
  assert.equal(h.origin.state.cancelled, false);
  assert.equal(h.origin.state.navigationPending, false, "failed/canceled navigation restores editing");
  assert.equal(h.pushes.length, 0);
  assert.equal(h.context.stagedReferenceNote, null);
  assert.equal(h.context.referenceRequest, null);
}

test("page references save first, resolve freshly, preflight, and consume the staged payload without a second GET", async () => {
  const h = referenceHarness();
  const opening = h.activate("  Ｂeta  ");
  assert.equal(h.origin.state.navigationPending, true);
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].content, "Current unsaved draft");
  assert.equal(h.writes[0].hash, "original-hash");
  assert.equal(h.resolves.length, 0, "resolve must wait for the PUT acknowledgement");
  await h.saved();
  assert.equal(h.resolves.length, 1);
  assert.equal(h.origin.state.dirty, false);
  assert.equal(h.resolves[0].url, "/memories/all/resolve-title");
  assert.equal(h.resolves[0].options.method, "POST");
  assert.deepEqual(JSON.parse(h.resolves[0].options.body), { title: "  Ｂeta  " });
  assert.equal(h.reads.length, 0);
  assert.equal(h.pushes.length, 0);
  await h.found();
  assert.equal(h.reads.length, 1);
  assert.equal(h.reads[0].id, docB);
  assert.equal(h.reads[0].options.signal, h.resolves[0].options.signal);
  assert.equal(h.pushes.length, 0, "preflight must finish before history/editor replacement");
  assert.equal(h.state.editor, h.origin);
  h.reads[0].resolve(h.payload);
  await opening;
  await Promise.all(h.shows);
  assert.equal(h.pushes[0].url, "/?note=" + docB);
  assert.equal(h.reads.length, 1, "showNote must reuse the validated preflight payload");
  assert.equal(h.state.editor.state.documentId, docB);
  assert.equal(h.state.editor.state.contentHash, h.payload.contentHash);
  assert.equal(h.richEditor.getMarkdown(), h.payload.content);
  assert.equal(h.origin.state.cancelled, true);
  assert.equal(h.context.stagedReferenceNote, null);
  assert.equal(h.context.referenceRequest, null);
  assert.equal(h.notice.hidden, true);
  assert.ok(h.dismissed >= 2);
});

test("Mac missing references create only after source save and validate before opening", async () => {
  const h = referenceHarness();
  let created = 0;
  Object.assign(h.context, { companionMode: true, companionFrozen: false, companionRegistered: true,
    companionNoteLoading: 0, companionReadOnly: () => false, referenceTargetCreated: () => { created++; } });
  const opening = h.activate();
  await h.activate();
  assert.equal(h.writes.length, 1, "repeat activation coalesces during save");
  assert.equal(h.resolves.length, 0);
  await h.saved();
  h.resolves[0].resolve({ status: "missing" }); await tick();
  assert.equal(h.resolves[1].url, "/memories/all/ensure-title");
  assert.deepEqual(JSON.parse(h.resolves[1].options.body), { title: "Beta", actor: { kind: "human" } }, "created pages declare the human editor");
  assert.equal(h.state.editor, h.origin);
  h.resolves[1].resolve({ status: "found", id: docB, created: true }); await tick();
  assert.equal(created, 1);
  assert.equal(h.pushes.length, 0, "creation alone does not replace the source");
  h.reads[0].resolve(h.payload); await opening; await Promise.all(h.shows);
  assert.equal(h.state.editor.state.documentId, docB);
  assert.equal(h.reads.length, 1);
});

test("Mac missing references retain source on read-only, ambiguous, failed or cancelled creation", async () => {
  for (const outcome of ["read-only", "ambiguous", "failed", "cancelled"]) {
    const h = referenceHarness({ dirty: false });
    Object.assign(h.context, { companionMode: true, companionFrozen: false, companionRegistered: true,
      companionNoteLoading: 0, companionReadOnly: () => outcome === "read-only", referenceTargetCreated() {} });
    const opening = h.activate(); await tick();
    h.resolves[0].resolve({ status: "missing" }); await tick();
    if (outcome === "read-only") {
      assert.equal(h.resolves.length, 1);
    } else if (outcome === "failed") h.resolves[1].reject(Object.assign(new Error("unconfirmed"), { status: 403 }));
    else if (outcome === "ambiguous") h.resolves[1].resolve({ status: "ambiguous" });
    else {
      h.context.cancelReferenceInteraction();
      assert.equal(h.resolves[1].options.signal.aborted, true);
      h.resolves[1].resolve({ status: "found", id: docB, created: true });
    }
    await opening;
    assertRetained(h, "Original body");
    assert.equal(h.reads.length, 0);
    if (outcome === "read-only") assert.match(h.notice.textContent, /cannot create pages; see Settings → Access keys\. Your draft is retained/);
  }
});

test("failed saves retain the dirty draft and never resolve a page reference", async () => {
  const h = referenceHarness();
  const opening = h.activate();
  h.writes[0].reject(new Error("Save unavailable"));
  await opening;
  assertRetained(h);
  assert.equal(h.origin.state.dirty, true);
  assert.equal(h.origin.state.saveStatus, "failed");
  assert.equal(h.resolves.length, 0);
  assert.match(h.notice.textContent, /Save failed/);
  await h.activate();
  assert.equal(h.writes.length, 1, "blocked autosave requires explicit retry");
  assert.equal(h.resolves.length, 0);
});

test("reference resolve/preflight failures retain the current editor and unlock navigation", async (t) => {
  const cases = [
    { name: "missing", result: { status: "missing" }, message: /No page has this title/ },
    { name: "ambiguous", result: { status: "ambiguous" }, message: /Several pages/ },
    { name: "invalid ID", result: { status: "found", id: "bad-id" } },
    { name: "malformed resolve", result: {} },
    ...[401, 403, 500, 429, undefined].map((status) => ({ name: "resolve " + status, error: { status }, message: status === 401 || status === 403 ? /Connect with an access key/ : undefined })),
    ...[401, 403, 404, 500, undefined].map((status) => ({ name: "preflight " + status, preflight: true, error: { status }, message: status === 401 || status === 403 ? /Connect with an access key/ : undefined })),
    { name: "renamed target", preflight: true, patch: { title: "Renamed" } },
    { name: "wrong identity", preflight: true, patch: { frontmatter: { id: docA } } },
    { name: "missing identity", preflight: true, patch: { frontmatter: {} } },
    { name: "invalid body", preflight: true, patch: { content: null } },
    { name: "missing hash", preflight: true, patch: { contentHash: undefined } },
    { name: "missing title", preflight: true, patch: { title: undefined } },
  ];
  for (const scenario of cases) await t.test(scenario.name, async () => {
    const h = referenceHarness();
    const opening = h.activate();
    await h.saved();
    if (scenario.preflight) await h.found();
    const request = scenario.preflight ? h.reads[0] : h.resolves[0];
    if (scenario.error) request.reject(Object.assign(new Error("private server detail"), scenario.error));
    else request.resolve(scenario.preflight ? { ...h.payload, ...scenario.patch } : scenario.result);
    await opening;
    assertRetained(h);
    assert.equal(h.reads.length, scenario.preflight ? 1 : 0);
    assert.match(h.notice.textContent, scenario.message || /could not be opened/);
    assert.doesNotMatch(h.notice.textContent, /private server detail/);
    assert.equal(h.notice.dataset.error, "true");
  });
});

test("reference activation ignores repeats while saving/resolving/preflighting and permits retry", async () => {
  const h = referenceHarness();
  const opening = h.activate();
  await h.activate("Other");
  assert.equal(h.writes.length, 1);
  await h.saved();
  await h.activate("Other");
  assert.equal(h.resolves.length, 1);
  await h.found();
  await h.activate("Other");
  assert.equal(h.reads.length, 1);
  h.reads[0].reject(new Error("offline"));
  await opening;
  assertRetained(h);
  const retry = h.activate();
  await tick();
  assert.equal(h.writes.length, 1, "saved draft needs no duplicate PUT");
  assert.equal(h.resolves.length, 2);
  await h.found();
  h.reads[1].resolve(h.payload);
  await retry;
  assert.equal(h.pushes.length, 1);
});

test("credentials and modal openings cancel pending references, including transports that ignore abort", async (t) => {
  const cancelers = [
    ["credentials", (h) => h.context.setConnectionKey("new-key").catch(() => {})],
    ["connection modal", (h) => h.context.openConnection(false)],
    ["search modal", (h) => h.context.openSearch()],
    ["explicit cancellation", (h) => h.context.cancelReferenceInteraction()],
  ];
  for (const phase of ["save", "resolve", "preflight"]) {
    for (const [name, cancel] of cancelers) await t.test(name + " during " + phase, async () => {
      const h = referenceHarness();
      const opening = h.activate();
      if (phase !== "save") await h.saved();
      if (phase === "preflight") await h.found();
      const signal = h.context.referenceRequest.signal;
      await cancel(h);
      assert.equal(signal.aborted, true);
      if (phase === "save") await h.saved();
      if (phase === "resolve") await h.found();
      if (phase === "preflight") h.reads[0].resolve(h.payload);
      await opening;
      assertRetained(h);
      assert.equal(h.notice.hidden, true, "canceled responses must not show stale feedback");
      assert.equal(h.resolves.length, phase === "save" ? 0 : 1);
      assert.equal(h.reads.length, phase === "preflight" ? 1 : 0);
    });
  }
});

test("reference activation is inert with an unloaded/busy editor or any open modal", async (t) => {
  for (const blocked of ["unloaded", "busy", "searchDialog", "connectionDialog", "dreamDialog", "no editor"]) {
    await t.test(blocked, async () => {
      const h = referenceHarness();
      if (blocked === "unloaded") h.origin.state.loaded = false;
      else if (blocked === "busy") h.origin.setNavigationPending(true);
      else if (blocked === "no editor") h.state.editor = null;
      else h.context[blocked].open = true;
      await h.activate();
      assert.equal(h.writes.length + h.resolves.length + h.reads.length + h.pushes.length, 0);
      assert.equal(h.context.referenceRequest, null);
      assert.equal(h.dismissed, 0);
    });
  }
});

test("a changed editor or credential revision invalidates a late reference response independently of abort", async (t) => {
  for (const change of ["editor", "credentials"]) await t.test(change, async () => {
    const h = referenceHarness();
    const opening = h.activate();
    await h.saved();
    await h.found();
    const replacement = { state: { draft: "New current draft" }, setNavigationPending() {} };
    if (change === "editor") h.state.editor = replacement;
    else h.context.credentialRevision++;
    h.reads[0].resolve(h.payload);
    await opening;
    assert.equal(h.pushes.length, 0);
    assert.equal(h.context.stagedReferenceNote, null);
    assert.equal(h.state.editor, change === "editor" ? replacement : h.origin);
    assert.equal(h.state.editor.state.draft, change === "editor" ? "New current draft" : "Current unsaved draft");
  });
});

test("showNote rejects a staged payload for another document or credential revision", async (t) => {
  for (const mismatch of ["id", "revision"]) await t.test(mismatch, async () => {
    const h = referenceHarness({ dirty: false });
    h.context.stagedReferenceNote = { id: mismatch === "id" ? docA : docB, revision: mismatch === "revision" ? -1 : 0, payload: h.payload };
    const showing = h.context.showNote(docB);
    assert.equal(h.reads.length, 1);
    assert.equal(h.reads[0].id, docB);
    h.reads[0].resolve({ ...h.payload, content: "Fresh authenticated payload" });
    await showing;
    assert.equal(h.richEditor.getMarkdown(), "Fresh authenticated payload");
    assert.equal(h.context.stagedReferenceNote, null);
  });
});

test("note links resolve against the linking note's folder and never escape the brain", () => {
  const c = runtime(["resolveNoteLinkFile", "noteLinkTargetId"]);
  assert.equal(c.resolveNoteLinkFile("decisions/2026-11-10-icp.md", "../pages/icp%20segmentation.md#why"), "pages/icp segmentation.md");
  assert.equal(c.resolveNoteLinkFile("decisions/a.md", "./b.md"), "decisions/b.md");
  assert.equal(c.resolveNoteLinkFile("decisions/a.md", "pages/b.md"), "decisions/pages/b.md", "bare paths are relative to the note, like Markdown");
  assert.equal(c.resolveNoteLinkFile("top.md", "../outside.md"), null);
  assert.equal(c.resolveNoteLinkFile("a/b.md", "../../x.md"), null);
  assert.equal(c.resolveNoteLinkFile("a/b.md", "/etc/x.md"), null);
  assert.equal(c.resolveNoteLinkFile("a/b.md", "x.txt"), null);
  assert.equal(c.resolveNoteLinkFile("a/b.md", "%E0%A4%A.md"), null, "malformed escapes are refused");
  const files = [
    { id: "mem_a", file: "decisions/2026-11-10-icp.md" },
    { id: "mem_b", file: "pages/ICP Segmentation.md" },
    { id: null, file: "pages/duplicate.md" },
  ];
  assert.deepEqual({ ...c.noteLinkTargetId(files, "mem_a", "../pages/ICP%20Segmentation.md") }, { status: "found", id: "mem_b" });
  assert.deepEqual({ ...c.noteLinkTargetId(files, "mem_a", "../pages/icp segmentation.md") }, { status: "found", id: "mem_b" }, "case-insensitive fallback");
  assert.deepEqual({ ...c.noteLinkTargetId(files, "mem_a", "../pages/missing.md") }, { status: "missing", file: "pages/missing.md" });
  assert.deepEqual({ ...c.noteLinkTargetId(files, "mem_a", "../pages/duplicate.md") }, { status: "missing", file: "pages/duplicate.md" }, "an unopenable target is not guessed");
  assert.deepEqual({ ...c.noteLinkTargetId(files, "mem_a", "../../x.md") }, { status: "unresolvable" });
  assert.deepEqual({ ...c.noteLinkTargetId(files, "mem_unknown", "../pages/x.md") }, { status: "unresolvable" });
});
