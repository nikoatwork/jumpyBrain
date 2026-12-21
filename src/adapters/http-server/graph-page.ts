import { folderExplorerMarkup, folderExplorerStyles } from "./folder-explorer-view.js";
import { systemMessageMarkup, systemMessageStyles } from "./browser-system-messages.js";
import { extensionStyles, extensionPanelMarkup } from "./extensions-view.js";
import { browserChevronDownIcon, browserChevronsUpDownIcon, browserIcons } from "./browser-icons.js";
import { designSystemStyles, media } from "./browser-design-system.js";
import { buttonStyles } from "./browser-button.js";
import { listStyles } from "./browser-list.js";
import { componentStyles } from "./browser-components.js";
import { dropdownGlyphsMarkup, dropdownStyles } from "./browser-dropdown.js";
import { GRAPH_NODE_TONES } from "./map-controller.js";
import { readFileSync } from "node:fs";
import { themeBootstrap, themeScript, themeStyles } from "./browser-theme.js";
import { sidebarBootstrap, sidebarScript } from "./browser-sidebar.js";
import { MEMORY_DOCUMENT_ID_PATTERN } from "../../core/document-id.js";
import { accessGuardScript, accessKeysDialogMarkup, accessKeysStyles } from "./access-keys-view.js";
import { documentActionsMarkup, documentActionsScript, notesMarkup, notesScript, notesStyles, notesViews } from "./notes-browser.js";
import { pageMergeDialogMarkup } from "./page-merge-dialog.js";
import { companionMarkup, companionPrelude, companionScript, companionStyles } from "./companion-browser.js";
import { feedbackMarkup, feedbackStyles } from "./feedback.js";
import { graphTopicMarkup, graphTopicStyles } from "./graph-topic-preview.js";
import { drawingIcon, drawingsDialogMarkup, drawingsMarkup, drawingsScript, drawingsStyles } from "./drawings-view.js";
import { appUrlScript, browserBasePath } from "./browser-app-url.js";
import { copyLinkScript } from "./browser-copy-link.js";

const extensionBundle = readFileSync(new URL("./extensions-bundle.js", import.meta.url), "utf8");
const lexicalBundle = readFileSync(new URL("./editor-bundle.js", import.meta.url), "utf8");
const graphNodeGlows = GRAPH_NODE_TONES.map((type) =>
  `<radialGradient id="map-glow-${type}"><stop stop-color="var(--node-${type})" stop-opacity=".2"/><stop offset=".45" stop-color="var(--node-${type})" stop-opacity=".08"/><stop offset="1" stop-color="var(--node-${type})" stop-opacity="0"/></radialGradient>`
).join("");

// basePath: the public path prefix a reverse proxy strips (hosted only; the companion UI is always at "/").
export function graphPageHtml(nonce: string, view: "home" | "graph" | "settings" = "home", options: { companion?: boolean; basePath?: string } = {}): string {
  const companion = options.companion === true;
  if (!/^[A-Za-z0-9_-]+$/.test(nonce)) throw new Error("graph page nonce must be base64url-safe");
  const basePath = browserBasePath(options.basePath ?? "");
  if (companion && basePath) throw new Error("the companion browser is served at the root");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${companion && view === "settings" ? "Settings" : view === "graph" ? "Memory map" : "Notes"} · jumpyBrain</title>
  <link rel="icon" type="image/svg+xml" sizes="any" href="${basePath}/favicon.svg" />
  <script nonce="${nonce}">${themeBootstrap}${sidebarBootstrap}</script>
  <style nonce="${nonce}">
    ${designSystemStyles}
    ${themeStyles}
    ${buttonStyles}
    ${listStyles}
    ${componentStyles}
    ${systemMessageStyles}
    ${companion ? extensionStyles : ""}
    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body { margin: 0; overflow: hidden; font: var(--text-body)/var(--leading-ui) var(--font-ui); background: var(--surface); color: var(--ink); -webkit-font-smoothing: antialiased; }
    :where(button, input, textarea, select) { font: inherit; }
    strong, b { font-weight: var(--weight-semibold); }
    button { cursor: pointer; }
    :is(button, a, summary) { transition: color var(--duration-fast) var(--ease); }
    :is(button, a, summary) svg { display: block; flex-shrink: 0; }
    button:focus-visible, input:focus-visible, textarea:focus-visible, a:focus-visible, summary:focus-visible, select:focus-visible { outline: var(--focus-outline); outline-offset: var(--focus-offset); }
    [hidden] { display: none !important; }

    /* Quiet map chrome shares the home screen's foundation. */
    h1, dialog h2 { margin: 0; color: var(--ink); font-size: var(--text-heading); line-height: var(--leading-heading); letter-spacing: var(--tracking-tight); font-weight: var(--weight-semibold); }
    #graph-header { position: relative; z-index: var(--z-sticky); background: var(--surface); }
    .map-heading { flex: 1 0 220px; }
    .graph-feedback { position: absolute; top: 100%; left: 0; right: 0; margin: 0; padding: var(--space-2) var(--space-6); background: var(--surface); color: var(--ink-soft); font-size: var(--text-caption); overflow-wrap: anywhere; pointer-events: none; }
    .graph-error { margin: 0; padding: 0 var(--space-6) var(--space-3); }

    /* Toolbar layout only: fields, icon buttons and the filter popover are shared primitives. */
    .toolbar { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-5) var(--space-6); }
    #query { width: 230px; min-width: 0; }
    #graph-filters { position: relative; }
    .map-options { position: absolute; right: 0; top: calc(100% + var(--space-2)); display: grid; gap: var(--space-3); width: min(var(--popover-width), calc(100vw - var(--viewport-gutter))); }
    .map-options > * { margin: 0; }

    main { display: flex; min-height: 0; }
    #graph-wrap { flex: 1 1 auto; min-width: 0; position: relative; overflow: hidden; background: var(--surface); }
    #graph-wrap::before { content: ""; position: absolute; inset: 0; pointer-events: none; opacity: var(--map-wash); background: radial-gradient(ellipse at 24% 28%, var(--edge), transparent 56%), radial-gradient(ellipse at 78% 34%, var(--edge-link), transparent 54%), radial-gradient(ellipse at 52% 84%, var(--edge-end), transparent 54%); }
    #graph-canvas { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
    .graph-title { fill: var(--ink); paint-order: stroke; stroke: var(--surface); stroke-width: 4px; stroke-linejoin: round; font: 600 12px var(--font-ui); cursor: pointer; pointer-events: auto; }
    .match-context .node-core { opacity: .45; }
    #graph[aria-busy="true"] .graph-title { opacity: .55; }
    #graph { position: relative; display: block; width: 100%; height: 100%; cursor: grab; touch-action: none; }
    #graph:active { cursor: grabbing; }
    .canvas-bottom { position: absolute; z-index: 2; left: var(--space-6); right: var(--space-6); bottom: var(--space-5); display: flex; justify-content: space-between; align-items: center; gap: var(--space-3); pointer-events: none; }
    .stats { color: var(--ink-soft); font-size: var(--text-caption); background: transparent; }
    .stats strong { font-weight: var(--weight-regular); font-variant-numeric: tabular-nums; }
    .canvas-tools { display: flex; gap: var(--space-1); background: var(--surface); pointer-events: auto; }
    .helper { position: absolute; right: var(--space-6); bottom: calc(var(--space-5) + var(--control-touch) + var(--space-1)); margin: 0; color: var(--ink-faint); font-size: var(--text-caption); pointer-events: none; }
    #graph-empty { position: absolute; top: 40%; left: var(--space-6); right: var(--space-6); margin: 0 auto; pointer-events: none; }
    .sr-status { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

    .edge, .edge-shadow, .edge-highlight { stroke-linecap: round; vector-effect: non-scaling-stroke; pointer-events: none; }
    .edge { stroke: url(#map-threads); stroke-opacity: .55; transition: stroke-opacity .15s ease; }
    .edge.markdown-link { stroke-opacity: .7; }
    .edge.semantic-link { stroke-dasharray: 4 5; stroke-opacity: .45; }
    .edge-shadow { stroke: var(--edge-shadow); stroke-opacity: .13; }
    .edge-highlight { stroke: var(--edge-highlight); stroke-opacity: .72; }
    .node { cursor: pointer; }
    .node .node-core { fill: var(--node-fill, var(--node-note)); stroke: var(--surface); stroke-width: 1.5; vector-effect: non-scaling-stroke; filter: url(#map-node-shadow); transition: stroke-width .15s ease; }
    .node .node-halo { pointer-events: none; opacity: .7; transition: opacity .15s ease; }
    .node.unresolved .node-core { fill: var(--node-unresolved); stroke-dasharray: 3 2; }
    /* Labels live in the label layer; node groups hold only a tooltip and circle, so no label styles hang off .node hover. */
    .node:hover .node-core, .node:focus-visible .node-core, .node.selected .node-core { stroke: var(--focus-ring); stroke-width: 4; }
    .node:hover .node-halo, .node:focus-visible .node-halo, .node.selected .node-halo { opacity: 1; }

    @media ${media.narrow} {
      .toolbar { padding: var(--space-3) var(--space-4); gap: var(--space-1); }
      .map-heading { flex-basis: 100%; margin-bottom: var(--space-2); }
      #query { flex: 1 0 100%; width: 100%; order: 1; }
      #graph-filters { position: static; }
      .map-options { right: var(--space-4); top: calc(100% - var(--space-1)); }
      .canvas-bottom { left: var(--space-4); right: var(--space-4); }
      .helper { left: var(--space-4); right: auto; }
      .graph-feedback, .graph-error { padding-inline: var(--space-4); }
    }
    @media ${media.shortNarrow} {
      .map-options { top: auto; bottom: calc(100% - var(--space-1)); }
    }
    @media ${media.reducedMotion} {
      *, *::before, *::after { scroll-behavior: auto !important; animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: .01ms !important; }
    }
    ${notesStyles}
    ${folderExplorerStyles}
    ${graphTopicStyles}
    ${drawingsStyles}
    ${feedbackStyles}
    ${accessKeysStyles}
    ${companion ? companionStyles : ""}
    ${dropdownStyles}
  </style>
</head>
<body data-view="home">
${companion ? notesMarkup(basePath).replace('<div class="nav-tools"', '<div class="extension-slot" data-extension-slot="sidebar.actions" aria-label="Extension sidebar actions"></div><div class="nav-tools"') : notesMarkup(basePath)}
${documentActionsMarkup}
${pageMergeDialogMarkup}
${graphTopicMarkup(browserIcons.close)}
${companion ? extensionPanelMarkup : ""}
${feedbackMarkup}
${companion ? "" : accessKeysDialogMarkup}
${systemMessageMarkup}
${dropdownGlyphsMarkup(browserChevronDownIcon, browserChevronsUpDownIcon)}
<header id="graph-header">
  <div class="toolbar" aria-label="Map controls">
    <div class="map-heading">
      <h1>Memory map</h1>
    </div>
    <input id="query" data-testid="graph-query" aria-label="Search notes on the map" placeholder="Search notes…" />
    <details id="graph-filters">
      <summary class="icon-button button--toggle" aria-label="Filters" title="Filters">${browserIcons.filters}</summary>
      <div class="map-options popover">
        <label class="field"><span class="field-label">Show connections around</span><input id="focus" data-testid="graph-focus" placeholder="Note title or file" /></label>
        <label class="check"><input id="include-orphans" data-testid="graph-include-orphans" type="checkbox" checked />Notes without connections</label>
        <label class="check"><input id="include-unresolved" data-testid="graph-include-unresolved" type="checkbox" checked />Links to missing notes</label>
        <p class="field-help">Dashed dots are links to notes that don't exist yet.</p>
      </div>
    </details>
    <button id="graph-index-state" class="icon-button" type="button" aria-label="Search maintenance" hidden>${browserIcons.refresh}</button>
    <button id="reload" data-testid="graph-reload" class="icon-button" type="button" aria-label="Refresh notes and connections" title="Refresh notes and connections">${browserIcons.refresh}</button>
  </div>

  <p id="status" data-testid="graph-status" class="graph-feedback" role="status" hidden></p>
  <p id="ready" data-testid="graph-ready" class="sr-status" aria-live="polite" hidden>Map loaded.</p>
  <p id="error" data-testid="graph-error" class="graph-error status-text" data-error="true" role="alert" hidden></p>
</header>
<main>
  <section id="graph-wrap" aria-label="Memory map">
    <canvas id="graph-canvas" aria-hidden="true" hidden></canvas>
    <svg id="graph" tabindex="0" data-testid="graph-svg" role="group" aria-label="Notes and their connections. Use arrow keys to explore notes and Enter to open.">
      <defs>
        <linearGradient id="map-threads" gradientUnits="userSpaceOnUse" x1="12%" y1="8%" x2="88%" y2="92%"><stop stop-color="var(--edge)"/><stop offset=".5" stop-color="var(--edge-link)"/><stop offset="1" stop-color="var(--edge-end)"/></linearGradient>
        <filter id="map-node-shadow" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="2" stdDeviation="1.5" flood-color="var(--node-shade)" flood-opacity=".2"/></filter>
        ${graphNodeGlows}
      </defs>
      <g id="viewport"></g>
    </svg>
    <p id="graph-empty" class="empty-state" role="status" hidden></p>
    <div class="canvas-bottom">
      <span class="stats" data-testid="graph-stats" aria-label="Shown on this map">
        <strong id="graph-node-count" data-testid="graph-node-count">0</strong> notes ·
        <strong id="graph-edge-count" data-testid="graph-edge-count">0</strong> connections
      </span>
      <div class="canvas-tools" aria-label="Graph view controls">
        <button id="zoom-out" class="icon-button icon-button--framed" aria-label="Zoom out" title="Zoom out"><svg viewBox="0 0 24 24" fill="none"><path d="M7 12h10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>
        <button id="reset-view" class="icon-button icon-button--framed" aria-label="Reset view" title="Reset view"><svg viewBox="0 0 24 24" fill="none"><path d="M5 9V5h4M19 9V5h-4M5 15v4h4M19 15v4h-4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button id="zoom-in" class="icon-button icon-button--framed" aria-label="Zoom in" title="Zoom in"><svg viewBox="0 0 24 24" fill="none"><path d="M12 7v10m-5-5h10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>
      </div>
    </div>
    <p class="helper">Solid lines: explicit links · Dashed lines: related notes<br>Scroll to zoom · Drag to move · Select a note to open</p>
  </section>
  ${companion ? notesViews.replace('<div class="note-actions">', '<div class="extension-slot" data-extension-slot="note.actions" aria-label="Extension note actions"></div><div class="note-actions">') : notesViews}
  ${drawingsMarkup}
  ${companion ? companionMarkup : ""}
</main>
</div>
${folderExplorerMarkup}
${drawingsDialogMarkup}
<script nonce="${nonce}">
${appUrlScript(basePath)}${lexicalBundle}
${companion ? extensionBundle : ""}
${sidebarScript}
const { createRecentWriteSearch, installDocumentActions, referenceEligibility, createBrowserSearchRequest, memoryDocumentPath } = JumpyBrainBrowser;
let browserActor;
try { browserActor = JumpyBrainBrowser.browserMemoryActor(window.localStorage); } catch { browserActor = { kind: "human" }; }
const recentWrites = createRecentWriteSearch({
  scope: () => String(credentialRevision) + ":" + (companionMode ? String(companionState?.generation) : ""),
  fetch: createBrowserSearchRequest((url, options) => graphJson(url, options)),
});
const searchMemoryNotes = (query, signal) => recentWrites.search(query, signal);
const $ = (id) => document.getElementById(id);
${themeScript}
const browserScriptNonce = document.currentScript.nonce;
let extensionUI = null;
const browserCommands = JumpyBrainBrowser.createBrowserCommands(() => toast.show("extensions", "Command failed. Check the connection and try again.", { error: true }));
const systemMessages = JumpyBrainBrowser.installSystemMessages(document, () => String(credentialRevision) + ":" + (companionMode ? String(companionState?.generation) : "hosted"));
const toast = systemMessages;
for (const element of document.querySelectorAll("[data-app-version]")) element.textContent = "jumpyBrain · Version " + JumpyBrainBrowser.diagnosticBuildInfo().version;

const state = { view: "home", graph: null, graphToken: 0, selected: null, pan: { x: 0, y: 0 }, scale: 1, dragging: null, noteToken: 0, layoutTimer: null, editor: null };
const companionMode = ${companion};
const feedbackDiagnostics = JumpyBrainBrowser.createFeedbackDiagnostics();
JumpyBrainBrowser.observeLiveRequests(feedbackDiagnostics.live);
const feedback = JumpyBrainBrowser.installFeedback({ document, window, diagnostics: feedbackDiagnostics,
  context: () => ({ view: state.view, connection: connectionStatus, companion: companionMode }),
  onOpen: () => cancelReferenceInteraction(),
  onSubmitted: (id) => systemMessages.dispatch({ source: "feedback-submitted", text: "Feedback sent. Thank you!", severity: "success", scope: "app", revision: id }),
  submit: (report, signal) => graphJson("/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(report), signal }),
  collectHost: companionMode ? (signal) => graphJson("/companion/diagnostics", { signal }) : undefined });
${companion ? companionPrelude : ""}
const apiKeyInput = $("api-key");
// A one-click invite link carries a single-use code in the fragment (never the key); it is
// exchanged for a browser session before anything else loads.
let inviteCode = "";
if (!companionMode) {
  const fragment = new URLSearchParams(location.hash.replace(/^#/, ""));
  const hashKey = fragment.get("apiKey");
  inviteCode = fragment.get("invite") || "";
  try { localStorage.removeItem("jumpybrain.graph.apiKey"); } catch { /* Browser storage may be disabled. */ }
  if (hashKey) apiKeyInput.value = hashKey;
  if (hashKey || inviteCode) history.replaceState(history.state, "", location.pathname + location.search);
}

// Keep the committed credential separate from edits in the settings dialog.
let activeApiKey = companionMode ? "companion-session" : apiKeyInput.value.trim();
let credentialRevision = 0;
let hostedPrincipalId = null;
// Who this browser session signed in as, from /session or an invite: {id, name, role}.
let hostedPrincipal = null;
const hostedIdentityChannel = !companionMode && typeof BroadcastChannel === "function" ? new BroadcastChannel("jumpybrain.browser.identity.v2" + appBasePath) : null;
let connectionStatus = activeApiKey ? "checking" : "disconnected";
${accessGuardScript}

let searchMaintenance = null;
const map = JumpyBrainBrowser.createMapController({
  state, element: $, document, window,
  scope: () => String(credentialRevision) + ":" + (companionMode ? String(companionState?.generation) : ""),
  fetchGraph: (url, signal) => graphJson(url, { signal }),
  searchNotes: async (query, signal) => {
    const packet = await recentWrites.search(query, signal, 120);
    const warnings = [];
    if (packet.localOnly) warnings.push("Showing matching saves from this tab. Server search is unavailable.");
    const descriptions = {
      index_not_fresh: "Recent edits are being indexed",
      semantic_coverage_incomplete: "Semantic coverage is still updating",
      semantic_query_failed_lexical_fallback: "Semantic search is unavailable; text matches are shown",
      read_only_lexical_fallback: "This connection uses read-only text search",
      query_constraints_lexical_only: "This query uses text search to preserve its constraints",
    };
    const details = (packet.retrieval?.warnings || []).map(code => descriptions[code]).filter(Boolean);
    if ((packet.retrieval?.warnings || []).includes("semantic_query_failed_lexical_fallback")) warnings.push("Semantic search is unavailable. Text matches are shown; retry with Refresh.");
    return { files: normalizeNoteResults(JumpyBrainBrowser.selectGraphSearchResults(query, packet.results), Infinity).map(result => result.file).filter(Boolean), warnings, details, updating: Boolean(packet.index?.stale) };
  }, setStatus,
  onWarnings: warnings => {
    if (warnings.length) systemMessages.dispatch({ source: "graph-warnings", text: warnings.join("\\n"), severity: "warning" });
    else systemMessages.clear("graph-warnings");
  },
  onReady: (ready) => { window.__jumpyBrainGraphReady = ready; }, openNode: selectNode,
});
const { loadGraph, queueGraphLayout } = map;
map.connect();
const graphTopicPreview = JumpyBrainBrowser.installGraphTopicPreview({
  document,
  scope: () => String(credentialRevision) + ":" + (companionMode ? String(companionState?.generation) : "hosted"),
  enabled: () => state.view === "graph" && Boolean(activeApiKey) && (!companionMode || (companionRegistered && !companionFrozen && !companionSessionFailed)),
  canCreate: () => companionMode && accessOffered(),
  search: (query, signal, limit) => recentWrites.search(query, signal, limit),
  ensure: (title, signal) => graphJson("/memories/all/ensure-title", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, actor: browserActor }), signal,
  }),
  href: (id) => appUrl(companionMode ? companionScopeUrl("/?note=" + encodeURIComponent(id)) : "/?note=" + encodeURIComponent(id)),
  navigate: (destination) => navigation.navigate(destination),
  onCreated: () => referenceTargetCreated(),
});
// Registered for the capture phase so it runs before the preview's own handler on the same button.
$("graph-topic-create").addEventListener("click", (event) => { if (accessDeniedIn($("graph-topic-status"), "Creating this page")) event.stopImmediatePropagation(); }, true);
const graphFilters = $("graph-filters");
document.addEventListener("click", (event) => {
  if (graphFilters.open && !graphFilters.contains(event.target)) graphFilters.open = false;
});
graphFilters.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    graphFilters.open = false;
    graphFilters.querySelector("summary").focus();
  }
});
$("note-retry").addEventListener("click", () => {
  if (state.editor?.state.saveErrorCode === "duplicate_title") offerTitleMerge(true);
  else if (state.editor) state.editor.retry();
});
const richEditor = window.createJumpyBrainNoteEditor($("note-editor"), {
  atReferenceTrigger: companionMode,
  onChange: (markdown, intent) => {
    state.editor?.input(markdown, intent);
    if (companionMode && state.editor?.state.loaded) referenceCreation.saved(state.editor.state.savedBody, markdown);
  },
  onCompletedReferences: (allTitles) => {
    // Drawing mentions must never become created note pages.
    const titles = allTitles.filter((title) => !drawingsUI.referenceName(title));
    if (companionMode && !companionReadOnly() && state.editor?.state.loaded) {
      referenceCreation.completed(titles, state.editor.state.draft);
      referenceCreation.saved(state.editor.state.savedBody, state.editor.state.draft);
    }
  },
  onActivateReference: (title) => activatePageReference(title),
  onActivateNoteLink: (destination) => activateNoteLink(destination),
  canActivateReference: () => companionMode && companionRegistered && !companionFrozen && !companionSessionFailed
    && Boolean(state.editor?.state.loaded) && !state.editor.state.navigationPending,
  canActivateExternalLink: () => (!companionMode || companionRegistered && !companionFrozen && !companionSessionFailed)
    && Boolean(state.editor?.state.loaded) && !state.editor.state.navigationPending,
  onError: () => {
    feedbackDiagnostics.event("editor", { severity: "error", outcome: "failed", code: "error" });
    toast.dispatch({ source: "editor-error", text: "Keep this window open and copy your draft before reloading.", severity: "error" });
  },
});
$("note-editor").addEventListener("blur", () => {
  if (state.editor) state.editor.flush();
});
window.addEventListener("beforeunload", protectPendingEditorUnload);

function protectPendingEditorUnload(event) {
  if (typeof drawingsUI !== "undefined" && drawingsUI.hasPending()) { event.preventDefault(); event.returnValue = ""; return; }
  if ((!state.editor || !state.editor.hasPending()) && !(companionMode && (noteCapture.hasPending() || referenceCreation.hasRequestInFlight()))) return;
  event.preventDefault();
  event.returnValue = "";
}


async function graphFetch(url, options) {
  const requestOptions = Object.assign({}, options || {});
  requestOptions.headers = Object.assign({}, requestOptions.headers || {});
  const revision = credentialRevision;
  const diagnosticRequest = feedbackDiagnostics.begin();
  requestOptions.headers["X-JumpyBrain-Request"] = diagnosticRequest.id;
  if (companionMode) {
    await companionReady;
    if (!companionRegistered || companionSessionFailed) {
      feedbackDiagnostics.event("connection", { request: diagnosticRequest.id, severity: "warn", outcome: "failed", code: "unavailable" });
      throw new Error("Companion session unavailable. Open Settings.");
    }
    requestOptions.headers["X-Companion-Generation"] = String(companionState.generation);
    requestOptions.headers["X-Companion-Tab"] = companionTabId;
  } else if (activeApiKey) requestOptions.headers.Authorization = "Bearer " + activeApiKey;
  try {
    const response = await fetch(appUrl(url), requestOptions);
    feedbackDiagnostics.finish(url, requestOptions.method || "GET", diagnosticRequest, response);
    const companion = companionMode;
    const refusal = response.status === 403 || (companion && response.status === 409)
      ? (await response.clone().json().catch(() => null))?.error?.code : undefined;
    if (companion && refusal === "stale_generation") companionFence();
    // A refusal over the key's role is an answer from a working connection, not a lost one.
    const roleRefused = response.status === 403 && ["read_only", "admin_required", "access_unconfirmed"].includes(refusal);
    if (revision === credentialRevision) {
      if (response.status === 401 || (response.status === 403 && !roleRefused)) connectionStatus = "disconnected";
      else if (response.ok) connectionStatus = "connected";
      else if (connectionStatus === "checking") connectionStatus = "unavailable";
      renderConnection();
      if (roleRefused) accessRefused(refusal);
      // A rejected key in the app: have the gateway re-check so Settings and the notice say so.
      else if (companion && response.status === 401) void accessRecheck();
    }
    return response;
  } catch (error) {
    feedbackDiagnostics.finish(url, requestOptions.method || "GET", diagnosticRequest, undefined, error.name === "AbortError");
    if (revision === credentialRevision && error.name !== "AbortError") {
      connectionStatus = "unavailable";
      renderConnection();
    }
    throw error;
  }
}

async function graphJson(url, options) {
  const revision = credentialRevision;
  const response = await graphFetch(url, options);
  let payload;
  try { payload = await response.json(); } catch { payload = null; }
  // Every hosted read of /capabilities (opening a note, a drawing or Access keys) refreshes the role known here.
  if (url === "/capabilities" && response.ok && revision === credentialRevision && !(companionMode)) accessObserved(payload);
  feedbackDiagnostics.result(url, options?.method || "GET", response, payload);
  if (!response.ok) {
    const error = new Error(payload?.error?.message || "Request failed with HTTP " + response.status);
    error.status = response.status;
    error.code = payload?.error?.code;
    error.payload = payload;
    throw error;
  }
  return payload;
}

// A busy proxy or a restarting host is a passing condition. For reads that
// open a note, wait briefly and ask again before reporting it unavailable.
async function graphJsonPatient(url, stillWanted = () => true) {
  for (let attempt = 0; ; attempt++) {
    try { return await graphJson(url); }
    catch (error) {
      if (attempt >= 3 || ![429, 502, 503, 504].includes(error?.status) || !stillWanted()) throw error;
      await new Promise(resolve => setTimeout(resolve, 800 * 2 ** attempt));
      if (!stillWanted()) throw error;
    }
  }
}

function documentUrl(documentId) {
  return memoryDocumentPath(documentId);
}

// options.stillWanted retries a briefly busy host (429/502/503/504) while the caller still wants the result.
function readGraphDocument(documentId, options) {
  if (options?.stillWanted) return graphJsonPatient(documentUrl(documentId), options.stillWanted);
  return graphJson(documentUrl(documentId), options);
}

function setStatus(text, isError, errorText) {
  const status = $("status");
  status.textContent = text === "loading" ? "Loading map…" : text;
  status.hidden = Boolean(isError) || text === "loaded" || text === "ready";
  if (isError) {
    $("error").textContent = errorText || text;
    $("error").hidden = false;
    systemMessages.dispatch({ source: "graph-error", text: errorText || text, severity: "error" });
  } else {
    $("error").hidden = true;
    systemMessages.clear("graph-error");
  }
}



async function selectNode(node) {
  if (node.nodeKind === "unresolved") {
    systemMessages.clear("graph-selection");
    graphTopicPreview.open(node, state.graph);
    return;
  }
  if (!isValidMemoryDocumentId(node.documentId)) {
    systemMessages.dispatch({ source: "graph-selection", text: "This document is missing a valid memory ID.", severity: "warning", duration: 8_000 });
    return;
  }
  systemMessages.clear("graph-selection");
  if (await navigation.navigate("/?note=" + encodeURIComponent(node.documentId))) state.selected = node.id;
}

// Why the last leave request was refused, so a refused open can say what to do.
let navigationRefusal = "";
function refuseNavigation(reason) { navigationRefusal = reason; return false; }
async function requestEditorNavigation(action) {
  navigationRefusal = "";
  if ((typeof noteTitleComposing !== "undefined" && noteTitleComposing) || (typeof richEditor !== "undefined" && richEditor.isComposing?.())) return refuseNavigation("composing");
  if (documentActions.isBusy()) return refuseNavigation("action");
  if (companionMode && companionFrozen) return refuseNavigation("frozen");
  referenceAutocomplete.dismiss();
  // An open drawing saves, or keeps the user here, before any destination applies.
  if (typeof drawingsUI !== "undefined" && !await drawingsUI.flush()) return refuseNavigation("drawing");
  const editor = state.editor;
  if (!editor) {
    await action();
    return true;
  }
  if (editor.state.navigationPending) return refuseNavigation("pending");
  editor.setNavigationPending(true);
  const saved = await editor.flush();
  if (state.editor !== editor) return false;
  if (!saved) {
    editor.setNavigationPending(false);
    return refuseNavigation("unsaved");
  }
  if (companionMode) {
    // Give newly linked pages one more chance, but a refused or failed creation never
    // keeps the user on a saved note: the link stays in the Markdown and opening it
    // later resolves or creates the page.
    await referenceCreation.saved(editor.state.savedBody, editor.state.draft);
    if (state.editor !== editor) return false;
    const failed = referenceCreation.state.errors[0];
    if (failed) {
      feedbackDiagnostics.event("create", { severity: "warn", outcome: "failed", code: "creation_replay_failed" });
      toast.dispatch({ source: "reference-creation", severity: "warning", duration: 10_000,
        text: "The page “" + failed.title + "” was not created. The link stays in your note; open it there to create or choose the page." });
    }
  }
  await action();
  // Keep the editor read-only until the approved route is applied, including history replay.
  return true;
}
// Text for an open that navigation refused. Reads and clears the recorded reason.
function navigationRefusedText(target) {
  const reason = navigation.isBusy() ? "busy" : companionMode && companionFrozen ? "frozen" : navigationRefusal;
  navigationRefusal = "";
  const again = "then open the " + target + " again.";
  return reason === "unsaved" ? "This note is not saved yet. Check its save status at the top of the note, " + again + " Your draft is retained."
    : reason === "drawing" ? "The open drawing is not saved yet. Let it save, " + again
    : reason === "composing" ? "Finish typing, " + again
    : reason === "action" ? "Finish or close the open action, " + again
    : reason === "frozen" ? "The app is saving all tabs. Wait a moment, " + again
    : "Another page is still opening. Wait a moment, " + again;
}

function isValidMemoryDocumentId(value) {
  return typeof value === "string" && ${MEMORY_DOCUMENT_ID_PATTERN}.test(value);
}


${copyLinkScript}
${drawingsScript}
const drawingsUI = createDrawingsUI({
  json: graphJson,
  revealSidebar: () => { if (document.documentElement.dataset.sidebarCollapsed === "true") sidebarPreference.toggle(); },
  scope: () => String(credentialRevision) + ":" + (companionMode ? String(companionState?.generation) + ":" + String(companionState?.activeId) : "hosted"),
  connected: () => Boolean(activeApiKey) && (!companionMode || (companionRegistered && !companionFrozen && !companionSessionFailed)),
  readOnly: () => !accessWritable(),
  // A role restriction keeps creation available so that choosing it explains why.
  explainReadOnly: (action) => { if (!accessBlocked()) return false; accessExplain(action); return true; },
  scopeUrl: (url) => appUrl(companionMode ? companionScopeUrl(url) : url),
  navigate: (destination) => navigation.navigate(destination),
  replaceUrl: (destination) => {
    const url = companionMode ? companionScopeUrl(destination) : destination;
    const index = Number.isSafeInteger(history.state?.jumpyBrainIndex) ? history.state.jumpyBrainIndex : 0;
    history.replaceState({ jumpyBrainIndex: index }, "", appUrl(url));
    navigation.reset({ url, index });
  },
  theme: () => document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  message: (text, error) => toast.dispatch({ source: "drawings", text, severity: error ? "error" : "success", duration: 6_000 }),
  copyLink: copyAppLink,
  // Failures that never become a request: the canvas did not load, or a title waited on unsynced edits.
  failed: (operation, code) => feedbackDiagnostics.event(operation, { severity: "warn", outcome: "failed", code }),
  ready: (ready) => { window.__jumpyBrainDrawingReady = ready; },
  // Rewritten mentions change notes: drop cached graph/search results like a created reference target.
  notesChanged: () => referenceTargetCreated(),
  icon: ${JSON.stringify(drawingIcon)},
  // Drawings share the note editor's live connection (same /ws, credential and brain fencing).
  createLiveSession: (options) => JumpyBrainBrowser.createDrawingLiveSession(options),
  liveConnection: async () => {
    const capabilities = await graphJson("/capabilities");
    if (capabilities.protocol !== 2 || typeof capabilities.brainId !== "string") throw new Error("This backend requires a coordinated client upgrade.");
    const endpoint = new URL(appUrl("/ws"), location.href);
    endpoint.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    return { url: endpoint.href, token: activeApiKey,
      scope: location.origin + ":" + capabilities.brainId + ":" + (companionMode ? String(companionState?.activeId || "") : "hosted"),
      expectedBrainId: capabilities.brainId,
      connectionContext: () => companionMode ? {tabId: companionTabId, generation: companionState?.generation} : {} };
  },
  participantAppearance: (peer) => JumpyBrainBrowser.participantAppearance(peer),
  // Drawings reuse the pages list's time groups and age lane.
  recency: (updatedAt) => ({ group: JumpyBrainBrowser.sidebarPageGroup({ updatedAt }), age: JumpyBrainBrowser.sidebarPageAge({ updatedAt }) }),
});
${notesScript}
${documentActionsScript}
const accessKeys = JumpyBrainBrowser.installAccessKeys({
  document, request: graphJson,
  context: () => {
    if (companionMode) {
      const profile = companionState?.profiles?.find((item) => item.id === companionState.activeId);
      const usable = Boolean(profile) && companionRegistered && !companionFrozen && !companionSessionFailed;
      return { kind: !usable ? "none" : profile.kind === "local" ? "local" : "remote", address: profile?.url || "",
        scope: JSON.stringify([companionState?.generation, companionState?.activeId]) };
    }
    return { kind: connectionStatus === "connected" ? "hosted" : "none", address: location.origin + appBasePath, scope: String(credentialRevision) };
  },
  confirm: (text) => confirm(text),
  copy: (text) => navigator.clipboard.writeText(text),
});
// Hosted access details. Opens above whatever is showing; an open note and its draft stay as they are.
function openAccessKeys() {
  const accessKeysDialog = $("access-keys-dialog");
  if (connectionDialog.open) closeConnection();
  if (!accessKeysDialog.open) accessKeysDialog.showModal();
  void accessKeys.refresh(true);
}
if (!companionMode) {
  const accessKeysDialog = $("access-keys-dialog");
  // A newly created secret is dropped as soon as the dialog closes.
  const closeAccessKeys = () => { accessKeysDialog.close(); accessKeys.reset(); };
  $("open-access-keys").addEventListener("click", openAccessKeys);
  $("access-keys-close").addEventListener("click", closeAccessKeys);
  accessKeysDialog.addEventListener("cancel", (event) => { event.preventDefault(); closeAccessKeys(); });
}
searchMaintenance = JumpyBrainBrowser.installSearchMaintenance({
  document, window,
  scope: () => String(credentialRevision) + ":" + (companionMode ? String(companionState?.generation) : ""),
  enabled: () => Boolean(activeApiKey) && (!companionMode || (companionRegistered && !companionFrozen)) && !connectionDialog.open && !feedback.isOpen() && (state.view === "graph" || searchDialog.open),
  read: signal => graphJson("/memories/all/status", { signal }),
  onPacket: packet => {
    const label = $("search-semantic-state");
    label.textContent = ({lexical:"Text search. Semantic search is optional; use CLI model setup to add it.",ready:"Semantic search ready.",unavailable:"The selected semantic model is unavailable. Ask the brain owner to restore it with CLI setup.",incomplete:"Semantic indexing is incomplete. Ask the brain owner to refresh the index.",failed:"Semantic indexing failed. Ask the brain owner to retry indexing."})[packet?.semanticSetup?.state] || "";
    label.hidden = !label.textContent;
  },
  onFresh: () => {
    map.invalidateTopology();
    if (state.view === "graph") loadGraph();
    if (searchDialog.open && $("note-search-input").value.trim()) noteSearch.query($("note-search-input").value, true);
  },
  onState: status => {
    const control = $("graph-index-state");
    control.hidden = status === "ready" || status === "updating";
    control.title = status === "failed" ? "Search could not update. Open search to retry." : "Search may be out of date. Open search for details.";
    control.setAttribute("aria-label", control.title);
    // Maintenance is observed quietly; actual query/reindex failures stay inline.
  },
  onInactive: () => {
    $("graph-index-state").hidden = true;
  },
});
$("graph-index-state").addEventListener("click", () => browserCommands.execute("search.open"));
for (const dialog of [connectionDialog, $("feedback-dialog")]) dialog.addEventListener("toggle", () => { if (dialog.open) searchMaintenance.suspend(); else searchMaintenance.resume(); });
if (!companionMode) {
  (async () => {
    let inviteProblem = "", signedInAs = null, invited = false;
    if (inviteCode) {
      // An invite never silently replaces who this browser is signed in as: a link opened from
      // elsewhere could otherwise switch an existing session to another key.
      // Redeem only after the server said this browser has no session (401); the route refuses a live one too.
      let unsigned = false;
      try { const current = await fetch(appUrl("/session")); if (current.ok) signedInAs = (await current.json()).principal || null; else unsigned = current.status === 401; if (!current.ok && !unsigned) inviteProblem = "failed"; }
      catch { inviteProblem = "offline"; }
      if (unsigned) try {
        const response = await fetch(appUrl("/session/invite"), {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({code: inviteCode})});
        if (response.ok) {
          // Connected is set below, together with the first page, once /session confirms the cookie.
          hostedPrincipal = (await response.json()).principal || null; hostedPrincipalId = hostedPrincipal?.id || null;
          apiKeyInput.value = ""; activeApiKey = "browser-session";
          hostedIdentityChannel?.postMessage({principalId: hostedPrincipalId, principal: hostedPrincipal});
          invited = true;
        } else if (response.status === 409) signedInAs = {name: ""};
        else inviteProblem = response.status === 410 ? "used" : "failed";
      } catch { inviteProblem = "offline"; }
      inviteCode = "";
    }
    try {
      const response = await fetch(appUrl("/session"), {headers: activeApiKey && activeApiKey !== "browser-session" ? {Authorization:"Bearer " + activeApiKey} : {}});
      if (response.ok) {hostedPrincipal = (await response.json()).principal || null; hostedPrincipalId = hostedPrincipal?.id || null; activeApiKey = "browser-session"; apiKeyInput.value = ""; connectionStatus = "connected"; void accessRefresh();}
      // A key that did not become a session is never used directly; it stays in the dialog to retry.
      else if (activeApiKey !== "browser-session" && response.status !== 401) {activeApiKey = ""; connectionStatus = "disconnected";}
    } catch { /* The connection dialog remains available offline. */ }
    showPage(initialEntry.url); renderConnection();
    if (inviteProblem) showInviteProblem(inviteProblem);
    // The invite is done: one way on to using this brain from Claude.
    else if (invited && connectionStatus === "connected") systemMessages.dispatch({ source: "invite", text: "Signed in" + (hostedPrincipal?.name ? " as “" + hostedPrincipal.name + "”" : "") + ".", severity: "success", revision: "invite-done", duration: 12000, action: { label: "Connect Claude", run: () => { location.href = appUrl("/claude"); } } });
    else if (signedInAs) systemMessages.dispatch({ source: "invite", text: "This browser is already signed in" + (hostedPrincipal?.name || signedInAs.name ? " as “" + (hostedPrincipal?.name || signedInAs.name) + "”" : "") + ", so the invite link was not used. To use it instead, sign out first, then open the link again.", severity: "info", revision: "invite", duration: 12000 });
  })();
  // An invite link opened in a tab already showing this brain changes only the fragment: reload to use it.
  window.addEventListener("hashchange", () => { if (new URLSearchParams(location.hash.replace(/^#/, "")).has("invite")) location.reload(); });
}
${companion ? String.raw`
function syncCompanionExtensions() {
  if (!extensionUI) {
    if (!companionRegistered || !companionState?.extensions?.revision) return;
    extensionUI = JumpyBrainExtensionBrowser.installExtensionsBrowser({
      document, window, nonce: browserScriptNonce, commands: browserCommands,
      request: graphJson,
      scope: () => companionRegistered && !companionFrozen && !companionSessionFailed && companionState?.activeId
        ? JSON.stringify([companionState.generation, companionState.activeId, companionTabId]) : null,
      currentDocument: () => state.view === "note" && state.editor?.state.loaded
        ? { id: state.editor.state.documentId, title: (state.editor.state.title || state.editor.state.savedTitle || "Untitled").slice(0, 512) } : null,
      writable: () => !companionReadOnly(),
      readOnlyReason: () => accessBlocked() ? accessExplanationInline("This extension command") : "",
      openNote: async id => {
        if (!isValidMemoryDocumentId(id) || companionFrozen || companionSessionFailed) return false;
        return navigation.navigate(companionScopeUrl("/?note=" + encodeURIComponent(id)));
      },
      restoreTheme: () => colorTheme.syncControl(),
      redrawGraph: () => { if (state.view === "graph") queueGraphLayout(0, true); },
      report: message => toast.show("extensions", message),
    });
  }
  extensionUI.sync(companionState?.extensions?.revision);
}
` : ""}
${companion ? companionScript : ""}
</script>
</body>
</html>`;
}
