// Shared hosted/companion presentation over canonical drawings/<Name>.excalidraw files.
// The Excalidraw editor runs in an isolated same-origin frame; this shell owns
// authentication, the live drawing connection, navigation guards and the sidebar list.
import { media } from "./browser-design-system.js";
import { browserIcons } from "./browser-icons.js";
import { copyLinkButton } from "./browser-copy-link.js";

export const drawingIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="12" width="8" height="8" rx="1.5"/><circle cx="17" cy="16" r="4"/><path d="m7 9 5-6 5 6Z"/></svg>';
// Double brackets: the [[Name.excalidraw]] mention typed into a note, distinct from Copy link.
const mentionIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4H2v16h3M9 4H6v16h3M15 4h3v16h-3M19 4h3v16h-3"/></svg>';
const trashIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3"/></svg>';

export const drawingsStyles = String.raw`
#drawing-view { flex: 1; min-width: 0; min-height: 0; width: 100%; display: flex; flex-direction: column; }
.drawing-header { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-4); border-bottom: 1px solid var(--line); flex: none; }
#drawing-name { flex: 1; min-width: 0; border: 0; background: transparent; color: var(--ink); font: var(--weight-semibold) var(--text-ui)/var(--leading-ui) var(--font-ui); padding: var(--space-1) var(--space-2); border-radius: var(--radius-sm); }
#drawing-name:hover:not(:read-only), #drawing-name:focus { background: var(--hover-fill); }
.drawing-people { display: flex; flex: none; gap: var(--space-1); min-width: 0; overflow: hidden; }
.drawing-people[hidden] { display: none; }
#drawing-state { flex: none; color: var(--ink-faint); font-size: var(--text-caption); white-space: nowrap; }
#drawing-state[data-error="true"] { color: var(--error-ink); }
.drawing-notice { flex: none; }
#drawing-stage { flex: 1; min-height: 0; position: relative; }
#drawing-stage iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; display: block; }
/* Drawings mode replaces the Pages library; the header mirrors the quiet shelf header. */
#drawing-navigation { margin-bottom: var(--space-4); }
.drawings-head { display: flex; align-items: center; min-height: var(--control-compact); padding-inline: var(--space-5) var(--space-2); color: var(--ink-faint); font-size: var(--text-caption); }
.drawings-head > .list-row-label { flex: 1; min-width: 0; }
.drawings-head > .list-meta { padding-right: var(--space-2); }
#new-drawing svg { width: var(--icon-size); height: var(--icon-size); }
#sidebar-drawings:empty { margin: 0; }
@media ${media.narrow} { #sidebar-drawings { display: block; overflow: visible; } .drawings-head { padding-inline: var(--space-3) 0; } }
.search-result[data-kind="drawing"] .search-result-preview { color: var(--ink-faint); }
`;

// A sidebar mode, not a disclosure: pressed, the library region lists drawings instead of pages.
export const drawingsNavigationControl = `<button id="open-drawings" type="button" class="icon-button sidebar-icon" aria-label="Drawings" title="Drawings" aria-pressed="false" aria-controls="drawing-navigation">${drawingIcon}</button>`;
export const drawingsSidebarMarkup = `<div id="drawing-navigation" hidden>
  <div class="drawings-head">
    <span class="list-row-label">Drawings</span><span id="drawings-count" class="list-meta" hidden></span>
    <button id="new-drawing" type="button" class="icon-button" aria-label="New drawing" title="New drawing" aria-describedby="drawing-create-reason">${browserIcons.plus}</button>
  </div>
  <p id="drawing-create-reason" class="list-status" hidden></p>
  <p id="drawings-list-state" class="list-status" role="status" aria-live="polite"></p>
  <button id="drawings-list-retry" type="button" class="quiet-button quiet-button--plain list-more" hidden>Retry</button>
  <ul id="sidebar-drawings" class="list-reset" aria-label="Drawings"></ul>
</div>`;

export const drawingsMarkup = `
  <section id="drawing-view" aria-label="Drawing" hidden>
    <div class="drawing-header">
      <input id="drawing-name" aria-label="Drawing name" maxlength="100" autocomplete="off" spellcheck="false" />
      <span id="drawing-people" class="drawing-people" aria-label="Also in this drawing" hidden></span>
      <span id="drawing-state" role="status" aria-live="polite"></span>
      ${copyLinkButton("drawing-copy-link")}
      <button id="drawing-copy-mention" type="button" class="icon-button" aria-label="Copy mention" title="Copy a mention to paste into a note">${mentionIcon}</button>
      <button id="drawing-delete" type="button" class="icon-button" aria-label="Delete drawing" title="Delete drawing">${trashIcon}</button>
    </div>
    <div id="drawing-notice" class="drawing-notice callout callout--strip" role="alert" hidden>
      <span id="drawing-notice-text"></span>
      <button id="drawing-retry" type="button" class="quiet-button" hidden>Retry</button>
    </div>
    <div id="drawing-stage"><p id="drawing-empty" class="empty-state" hidden></p></div>
  </section>`;

export const drawingsDialogMarkup = `
<dialog id="drawing-delete-dialog" class="document-dialog dialog--sm" aria-labelledby="drawing-delete-title">
  <h2 id="drawing-delete-title" class="dialog-title">Delete drawing?</h2>
  <p id="drawing-delete-name"></p>
  <p>Deleting this drawing cannot be undone. Notes that mention it are kept.</p>
  <p id="drawing-delete-message" role="status" aria-live="polite"></p>
  <div class="dialog-actions"><button id="drawing-delete-cancel" type="button" class="quiet-button">Cancel</button><button id="drawing-delete-confirm" type="button" class="button button-primary button--danger">Delete</button></div>
</dialog>`;

/** Browser script; composed into the shell after its transport and navigation exist. */
export const drawingsScript = String.raw`
function createDrawingsUI(host) {
  const extension = ".excalidraw", route = "/memories/all/drawings";
  const validName = (value) => typeof value === "string" && value.length > 0 && value.length <= 100 && value === value.trim()
    && !/[\x00-\x1f\x7f\[\]|#\\/:]/.test(value) && !value.startsWith(".") && !value.endsWith(".");
  const path = (name) => route + "/" + encodeURIComponent(name);
  const href = (name) => host.scopeUrl("/?drawing=" + encodeURIComponent(name));
  const element = (id) => document.getElementById(id);
  const view = element("drawing-view"), stage = element("drawing-stage"), nameInput = element("drawing-name"), stateLabel = element("drawing-state");
  const notice = element("drawing-notice"), noticeText = element("drawing-notice-text"), empty = element("drawing-empty"), people = element("drawing-people");
  const deleteDialog = element("drawing-delete-dialog");
  let list = [], listScope = null, listAt = 0, listRequest = null, listStatus = "idle", listVersion = 0, listLoaded = false, creating = false, reader = false;
  // "pages" or "drawings": which list the sidebar library shows. Tab-local; a new scope starts on pages.
  let mode = "pages", renderedRows = "";
  function syncScope() {
    const scope = host.scope();
    if (scope !== listScope) {
      listScope = scope; list = []; reader = false; listAt = 0; listRequest = null; listStatus = "idle"; listVersion++; listLoaded = false;
      if (!current) mode = "pages";
    }
    return scope;
  }
  let token = 0, current = null, frame = null, frameReady = null;
  let sceneStatus = "", sceneStatusIsError = false;

  function referenceName(target) {
    if (typeof target !== "string" || !target.toLowerCase().endsWith(extension)) return null;
    const name = target.slice(0, -extension.length);
    return validName(name) ? name : null;
  }
  function renderState() {
    stateLabel.textContent = current?.renaming ? "Saving title…" : current?.titleFailed ? "Title not saved" : sceneStatus;
    if (current?.titleFailed || (!current?.renaming && sceneStatusIsError)) stateLabel.dataset.error = "true";
    else delete stateLabel.dataset.error;
  }
  function setState(text, tone) {
    sceneStatus = text;
    sceneStatusIsError = tone === "error";
    renderState();
  }
  function setNotice(text, actions) {
    noticeText.textContent = text || "";
    notice.hidden = !text;
    element("drawing-retry").hidden = !(actions || []).includes("drawing-retry");
  }
  function setEmpty(text) { empty.textContent = text || ""; empty.hidden = !text; if (frame) frame.hidden = Boolean(text); }
  function readOnly() { return reader || host.readOnly(); }
  function writable() { return Boolean(current) && !current.readOnly && !readOnly(); }
  function syncControls() {
    const open = Boolean(current);
    nameInput.readOnly = !current?.opened || !writable() || Boolean(current.renaming);
    // Stays available when the connection is read only and the host can say why.
    element("drawing-delete").disabled = !open || (!writable() && !(readOnly() && host.explainReadOnly));
    element("drawing-copy-mention").disabled = !open;
    element("drawing-copy-link").disabled = !open || !host.copyLink;
  }

  // ---- sidebar list -------------------------------------------------------
  // Same recency captions/age lane as pages; the host supplies them (absent in isolated proofs).
  function recency(drawing) {
    try { return host.recency ? host.recency(drawing.updatedAt) : { group: "", age: null }; } catch { return { group: "", age: null }; }
  }
  function renderList() {
    syncScope();
    const items = element("sidebar-drawings"), connected = host.connected(), shown = mode === "drawings";
    document.documentElement.dataset.sidebarMode = mode;
    element("drawing-navigation").hidden = !shown;
    element("open-drawings").setAttribute("aria-pressed", String(shown));
    const status = !connected ? "Connect to browse drawings." : listStatus === "loading" ? "Loading drawings…"
      : listStatus === "error" ? "Could not load drawings." : listStatus === "ready" && !list.length ? "No drawings yet" : "";
    element("drawings-list-state").textContent = status;
    element("drawings-list-state").hidden = !status;
    element("drawings-list-retry").hidden = !connected || listStatus !== "error";
    const explains = connected && readOnly() && Boolean(host.explainReadOnly);
    const reason = !connected ? "Connect to create a drawing." : readOnly() && !explains ? "This connection is read only." : "";
    element("new-drawing").disabled = Boolean(reason) || creating || listStatus === "loading";
    element("new-drawing").title = reason ? "New drawing · " + reason : "New drawing";
    const count = element("drawings-count"), counted = connected && listLoaded && listStatus !== "error";
    count.hidden = !counted; count.textContent = counted ? String(list.length) : "";
    if (shown && connected && listStatus === "idle") queueMicrotask(() => { if (listStatus === "idle" && host.connected()) refreshList(false); });
    element("drawing-create-reason").textContent = reason;
    element("drawing-create-reason").hidden = !reason;
    // Every drawing, newest edit first (server order); the region scrolls like the pages list.
    const visible = connected ? list.map((drawing) => ({ drawing, ...recency(drawing) })) : [];
    const rows = JSON.stringify([listScope, visible.map(item => [item.drawing.name, item.group]), current?.name]);
    if (rows !== renderedRows) {
      renderedRows = rows;
      let group = "";
      items.replaceChildren(...visible.map(({ drawing, group: rowGroup }) => {
        const row = document.createElement("li"); row.className = "drawing-row list-row list-row--edge list-row--page";
        // A decorative caption opens each time group, as in the pages list.
        if (rowGroup && rowGroup !== group) row.dataset.group = rowGroup;
        group = rowGroup;
        const link = document.createElement("a"); link.className = "list-row-target"; link.href = href(drawing.name); link.title = drawing.name;
        link.dataset.drawing = drawing.name;
        if (current && current.name === drawing.name) link.setAttribute("aria-current", "page");
        const glyph = document.createElement("span"); glyph.className = "list-row-lead"; glyph.innerHTML = host.icon;
        const label = document.createElement("span"); label.className = "list-row-title"; label.textContent = drawing.name;
        const age = document.createElement("span"); age.className = "list-row-meta";
        link.append(glyph, label, age);
        link.addEventListener("click", (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault(); host.navigate("/?drawing=" + encodeURIComponent(drawing.name));
        });
        row.append(link); return row;
      }));
    }
    // Ages change with time alone; update them in place so row focus survives.
    for (const { drawing, age } of visible) {
      const meta = items.querySelector('[data-drawing="' + CSS.escape(drawing.name) + '"] .list-row-meta');
      if (!meta) continue;
      meta.textContent = age?.label || "";
      if (age?.details) { meta.title = age.details; meta.setAttribute("aria-label", age.details); } else { meta.removeAttribute("title"); meta.removeAttribute("aria-label"); }
    }
  }
  function setMode(next) {
    syncScope();
    if (mode === next) return false;
    mode = next; renderList();
    return true;
  }
  /** The Drawings control: show the drawings list without navigating; pressed again, back to pages. */
  function browse() {
    if (mode === "drawings") { setMode("pages"); return; }
    setMode("drawings");
    host.revealSidebar();
    element("drawing-navigation").scrollIntoView({ block: "nearest" });
    refreshList(false);
  }
  async function refreshList(force) {
    const scope = syncScope(), version = listVersion;
    if (!host.connected()) { list = []; listAt = 0; listStatus = "idle"; renderList(); return list; }
    if (!force && listStatus === "ready" && Date.now() - listAt < 5000) return list;
    if (listRequest) return listRequest.promise;
    listStatus = "loading"; renderList();
    const request = { promise: null };
    request.promise = (async () => {
      try {
        const [packet, capabilities] = await Promise.all([host.json(route), host.json("/capabilities").catch(() => null)]);
        if (host.scope() !== scope || version !== listVersion || !host.connected()) return [];
        list = Array.isArray(packet && packet.drawings) ? packet.drawings.filter((item) => item && validName(item.name)) : [];
        reader = capabilities?.principal?.role === "reader";
        listAt = Date.now(); listStatus = "ready"; listLoaded = true; syncControls();
        const api = frameApi(); if (api && current?.opened) api.setReadOnly(!editable(current));
      } catch {
        if (host.scope() !== scope || version !== listVersion) return [];
        listStatus = "error";
      } finally {
        if (listRequest === request) { listRequest = null; renderList(); }
      }
      return host.scope() === scope && version === listVersion ? list : [];
    })();
    listRequest = request;
    return request.promise;
  }
  /** File-name matches for the shared search dialog; never throws. */
  async function match(query) {
    const needle = String(query || "").trim().toLocaleLowerCase();
    if (!needle || !host.connected()) return [];
    const drawings = await refreshList(false).catch(() => []);
    return drawings.filter((drawing) => drawing.name.toLocaleLowerCase().includes(needle)).slice(0, 5)
      .map((drawing) => ({ documentId: null, drawing: drawing.name, file: "drawings/" + drawing.name + extension, title: drawing.name, referenceTitle: null, snippet: "Drawing" }));
  }

  // ---- frame --------------------------------------------------------------
  function ensureFrame() {
    if (frameReady) return frameReady;
    frame = document.createElement("iframe");
    frame.id = "drawing-frame"; frame.title = "Drawing canvas"; frame.src = appUrl("/drawing-frame");
    frameReady = new Promise((resolve, reject) => {
      frame.addEventListener("load", () => {
        let api = null;
        try { api = frame.contentWindow.jumpyBrainDrawing; } catch { /* Not this origin. */ }
        if (api) resolve(api); else reject(new Error("The drawing editor did not load."));
      }, { once: true });
      frame.addEventListener("error", () => reject(new Error("The drawing editor did not load.")), { once: true });
    });
    frameReady.catch(() => { if (host.failed) host.failed("drawing_open", "load_failed"); });
    stage.append(frame);
    return frameReady;
  }
  function dropFrame() {
    if (frame) frame.remove();
    frame = null; frameReady = null;
  }
  function frameApi() {
    try { return frame && frame.contentWindow && frame.contentWindow.jumpyBrainDrawing || null; } catch { return null; }
  }

  // ---- live session --------------------------------------------------------
  // Edits travel as element changes over the shared live connection; the server
  // merges them and writes the canonical file. Nothing is kept locally: offline,
  // the canvas pauses instead of collecting edits to reconcile later.
  function editable(session) { return current === session && writable() && session.live?.opened && session.connection === "ready" && !session.gone; }
  function liveStatus(session, status) {
    if (current !== session) return;
    session.connection = status.connection; session.status = status;
    const api = frameApi();
    if (api && session.opened) api.setReadOnly(!editable(session));
    if (session.gone) return;
    const failure = status.error;
    if (status.connection === "blocked") {
      setState("Not connected", "error");
      setNotice((failure && failure.message) || "Live editing is unavailable for this drawing.", ["drawing-retry"]);
    } else if (status.connection !== "ready" || !status.opened) {
      // Presence is only known while connected; the next snapshot lists who is here.
      if (session.peers.size) { session.peers.clear(); renderPeers(session); }
      if (failure && status.connection === "ready") { setState("Not opened", "error"); setNotice(failure.message, ["drawing-retry"]); }
      else if (session.opened) { setState("Reconnecting…"); setNotice("Reconnecting… Edits are paused until the connection is back."); }
      else setState("Connecting…");
    } else if (failure) {
      setState("Not saved", "error");
      setNotice(failure.code === "drawing_too_large" ? "This drawing is larger than 4 MB and cannot be saved. Remove or shrink embedded images." : failure.message, []);
    } else {
      setNotice("");
      setState(!writable() || session.readOnly ? "Read only" : status.pending ? "Syncing…" : status.saved ? "Saved" : "Synced");
    }
    syncControls();
  }
  function renderPeers(session) {
    if (current !== session) return;
    const peers = [...session.peers.values()];
    const signature = JSON.stringify(peers.map((peer) => [peer.clientId, peer.displayName, peer.role]));
    if (signature !== session.peersRendered) {
      session.peersRendered = signature;
      people.replaceChildren(...peers.map((peer) => {
        const chip = document.createElement("span"), appearance = host.participantAppearance
          ? host.participantAppearance({ actor: peer.clientId, principalId: peer.principalId, clientId: peer.clientId, name: peer.displayName, kind: "human", activity: peer.role === "reader" ? "viewing" : "editing" })
          : { label: peer.displayName, description: peer.displayName, color: "" };
        chip.className = "note-participant"; chip.dataset.client = peer.clientId; chip.textContent = appearance.label;
        if (appearance.color) chip.style.setProperty("--participant-color", appearance.color);
        chip.title = appearance.description; chip.setAttribute("aria-label", appearance.description);
        return chip;
      }));
      people.hidden = !peers.length;
    }
    const api = frameApi(); if (api && session.opened) api.setCollaborators(peers.map((peer) => ({ ...peer, name: peer.displayName })));
  }
  function startLive(session, api) {
    session.live = host.createLiveSession({
      name: session.name,
      connection: host.liveConnection,
      onStatus: (status) => liveStatus(session, status),
      onSnapshot: (snapshot, reopened) => {
        if (current !== session) return;
        // The server names the drawing as its file does; later actions use that spelling.
        if (snapshot.name !== session.name) { session.name = snapshot.name; nameInput.value = snapshot.name; host.replaceUrl("/?drawing=" + encodeURIComponent(snapshot.name)); }
        session.hash = snapshot.contentHash;
        session.peers = new Map(snapshot.collaborators.filter((peer) => peer.clientId !== session.live.clientId).map((peer) => [peer.clientId, { ...peer }]));
        if (!session.opened) {
          session.opened = true; setEmpty("");
          api.open({ scene: { elements: snapshot.elements, appState: snapshot.appState, files: {} }, theme: host.theme(), readOnly: true,
            onElements: (elements, appState) => { if (current === session) session.live.send(elements, appState); },
            onFiles: (files) => { if (current === session) session.live.sendFiles(files); },
            onPointer: (payload) => { if (current === session) session.live.pointer(payload); } });
          host.ready(true);
        } else if (reopened) api.applySnapshot(snapshot.elements, snapshot.appState);
        // The session reports its opened status right after this.
        renderPeers(session);
      },
      onRemote: (elements, appState) => { const api = frameApi(); if (current === session && api) api.applyRemote(elements, appState); },
      onFilesRefused: (ids) => { const api = frameApi(); if (current === session && api) api.dropFiles(ids); },
      onAcknowledged: (elements) => { const api = frameApi(); if (current === session && api) api.acknowledge(elements); },
      onFiles: (files) => { const api = frameApi(); if (current === session && api) api.addFiles(files); },
      onPresence: (event) => {
        if (current !== session) return;
        if (event.state === "left") session.peers.delete(event.clientId);
        else session.peers.set(event.clientId, { ...session.peers.get(event.clientId), ...event });
        renderPeers(session);
      },
      onSaved: (hash) => { session.hash = hash; listAt = 0; },
      onRenamed: (next) => {
        if (current !== session || session.name === next) return;
        session.name = next; nameInput.value = next;
        host.replaceUrl("/?drawing=" + encodeURIComponent(next));
        host.message("This drawing was renamed to " + next + ".", false);
        refreshList(true);
      },
      onDeleted: () => {
        if (current !== session || session.gone) return;
        session.gone = true;
        const api = frameApi(); if (api) api.close();
        setState(""); setNotice("");
        setEmpty(session.deleting ? "" : "This drawing was deleted somewhere else.");
        people.hidden = true; syncControls(); refreshList(true);
      },
      onError: (error) => {
        if (current !== session) return;
        if (error.code === "read_only") {
          session.readOnly = true;
          const api = frameApi(); if (api) api.setReadOnly(true);
        }
        if (!session.opened && error.code !== "read_only") {
          setEmpty(error.code === "invalid_drawing" || error.code === "drawing_unsafe" ? "This file is not a drawing jumpyBrain can open."
            : "Could not open this drawing. " + (error.message || "Check the connection and try again."));
          host.ready(false);
        }
      },
    });
  }
  /** Navigation barrier: true once every local change reached the server. */
  async function flush() {
    const session = current;
    if (!session) return true;
    if (session.renaming) await session.renaming;
    if (!session.live || !session.opened || session.gone) return true;
    const api = frameApi();
    if (api) api.flush();
    const settled = await session.live.settled(5000);
    if (current !== session || (settled && !(api && api.dirty()))) return true;
    // Unsynced edits cannot be kept: the second attempt leaves anyway.
    if (session.leaveAnyway) return true;
    session.leaveAnyway = true;
    host.message("Some changes have not reached the server yet. Wait for the connection, or leave again to discard them.", true);
    return false;
  }
  function hasPending() {
    if (!current) return false;
    const api = frameApi();
    return Boolean(current.renaming || (current.live && current.live.pending()) || (current.opened && !current.gone && api && api.dirty()));
  }
  function closeSession(session) {
    if (!session) return;
    if (session.live) session.live.close();
    session.live = null;
  }

  // ---- open / close -------------------------------------------------------
  async function load(session) {
    setState("Connecting…"); setNotice(""); setEmpty("");
    people.hidden = true; people.replaceChildren();
    let api;
    try { api = await ensureFrame(); }
    catch {
      if (current !== session) return;
      setState(""); setEmpty("Could not load the drawing editor. Check the connection and try again."); host.ready(false); return;
    }
    if (current !== session) return;
    startLive(session, api);
  }
  function show(name) {
    token++;
    if (deleteDialog.open) deleteDialog.close();
    host.ready(false);
    closeSession(current);
    // Opening a drawing shows the drawings list; any other destination returns to pages.
    if (name === null || name === undefined) {
      current = null; view.hidden = true; dropFrame(); syncScope(); mode = "pages"; renderList(); return;
    }
    view.hidden = false;
    const session = { name, hash: null, readOnly: false, opened: false, renaming: null, titleFailed: false, token, live: null, connection: "connecting",
      status: null, peers: new Map(), peersRendered: "", gone: false, deleting: false, leaveAnyway: false };
    current = session;
    { const api = frameApi(); if (api) api.close(); }
    syncScope(); mode = "drawings";
    nameInput.value = name;
    syncControls(); renderList(); refreshList(false);
    if (!validName(name)) { setState(""); setEmpty("This drawing link is not valid."); return; }
    load(session);
  }
  function retry() {
    const session = current;
    if (!session) return;
    closeSession(session);
    session.opened = false; session.gone = false; session.status = null;
    { const api = frameApi(); if (api) api.close(); }
    load(session);
  }

  // ---- create / rename / delete -------------------------------------------
  async function create() {
    if (creating) return;
    if (!host.connected()) { host.message("Connect before creating a drawing.", true); return; }
    if (readOnly()) { if (!host.explainReadOnly?.("Creating a drawing")) host.message("This brain is read only.", true); return; }
    const scope = host.scope();
    creating = true; renderList();
    try {
      await host.navigate(async () => {
        const names = new Set((await refreshList(true)).map((drawing) => drawing.name.toLocaleLowerCase()));
        if (host.scope() !== scope || !host.connected() || readOnly()) throw new Error("Connection changed.");
        let number = 1, name = "Untitled drawing";
        for (let attempt = 0; attempt < 20; attempt++) {
          while (names.has(name.toLocaleLowerCase())) name = "Untitled drawing " + (++number);
          try {
            await host.json(route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
            listAt = 0;
            return "/?drawing=" + encodeURIComponent(name);
          } catch (error) {
            if (error.code !== "drawing_conflict") throw error;
            names.add(name.toLocaleLowerCase());
          }
        }
        throw new Error("Could not choose a free drawing name.");
      });
    } catch (error) {
      host.message(Number(error && error.status) === 403 ? "This connection cannot create drawings." : "Could not create a drawing. Check the connection and try again.", true);
    } finally { creating = false; renderList(); }
  }
  function rename() {
    const session = current, next = nameInput.value.trim();
    if (!session || session.renaming) return;
    if (next === session.name) {
      nameInput.value = session.name;
      session.titleFailed = false;
      renderState();
      return;
    }
    if (!writable() || !session.opened) return;
    if (!validName(next)) {
      nameInput.value = session.name;
      session.titleFailed = true;
      renderState();
      host.message("Use 1–100 characters without slashes, brackets, colons, # or |, and no leading or trailing dot.", true);
      return;
    }
    session.titleFailed = false;
    session.renaming = Promise.resolve().then(async () => {
      try {
        const api = frameApi(); if (api) api.flush();
        if (session.live && !await session.live.settled(5000)) throw Object.assign(new Error("unsaved"), { code: "unsaved" });
        const record = await host.json(path(session.name), { method: "PATCH", headers: { "Content-Type": "application/json", "If-Match": session.hash }, body: JSON.stringify({ name: next }) });
        if (current !== session) return;
        session.name = record.name; session.hash = record.contentHash;
        if (session.live) session.live.renamed(record.name);
        nameInput.value = record.name;
        host.replaceUrl("/?drawing=" + encodeURIComponent(record.name));
        const updated = record.mentions?.updated.length ?? 0, failed = record.mentions?.failed ?? [];
        if (updated && host.notesChanged) host.notesChanged();
        const plural = (count) => count === 1 ? "1 note" : count + " notes";
        if (failed.length) {
          const named = failed.map((note) => note.title).filter(Boolean).slice(0, 3).join(", ");
          host.message("Renamed" + (updated ? " and updated " + plural(updated) : "") + ". " + plural(failed.length) + " still mention the old name"
            + (named ? " (" + named + ")" : "") + ". Update them by hand.", true);
        } else host.message(updated ? "Renamed. Updated mentions in " + plural(updated) + "." : "Renamed.", false);
      } catch (error) {
        if (current !== session) return;
        session.titleFailed = true;
        if (error.code === "unsaved" && host.failed) host.failed("drawing_rename", "unsaved");
        host.message(error.code === "drawing_conflict" ? "A drawing with this name already exists, or this one changed. Try another name."
          : error.code === "unsaved" ? "Wait until this drawing is synced, then rename it." : "Could not rename this drawing.", true);
      } finally {
        session.renaming = null;
        if (current === session) { renderState(); syncControls(); }
        await refreshList(true);
      }
    });
    renderState();
    syncControls();
  }
  async function remove() {
    const session = current;
    if (!session || !session.hash) return;
    const confirm = element("drawing-delete-confirm"), message = element("drawing-delete-message");
    confirm.disabled = true; message.textContent = "Deleting…";
    try {
      session.deleting = true;
      await host.json(path(session.name), { method: "DELETE", headers: { "If-Match": session.hash } });
      deleteDialog.close(); listAt = 0;
      await host.navigate("/");
      refreshList(true);
    } catch (error) {
      session.deleting = false;
      message.textContent = error.code === "drawing_conflict" ? "This drawing changed. Close this dialog and review it before deleting." : "Could not delete this drawing.";
    } finally { confirm.disabled = false; }
  }

  nameInput.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); nameInput.blur(); }
    if (event.key === "Escape" && current && !current.renaming) { event.preventDefault(); nameInput.value = current.name; nameInput.blur(); }
  });
  nameInput.addEventListener("blur", rename);
  nameInput.addEventListener("keydown", (event) => {
    if (current && nameInput.readOnly && readOnly() && event.key.length === 1 && !event.metaKey && !event.ctrlKey) host.explainReadOnly?.("Renaming this drawing");
  });
  element("drawing-retry").addEventListener("click", retry);
  element("drawing-copy-link").addEventListener("click", () => { if (current && host.copyLink) host.copyLink("/?drawing=" + encodeURIComponent(current.name)); });
  element("drawing-copy-mention").addEventListener("click", async () => {
    if (!current) return;
    const mention = "[[" + current.name + extension + "]]";
    try { await navigator.clipboard.writeText(mention); host.message("Mention copied. Paste it into a note.", false); }
    catch { host.message("Could not copy. Type " + mention + " in a note.", true); }
  });
  element("drawing-delete").addEventListener("click", () => {
    if (!current || !current.hash) return;
    if (!writable()) { if (readOnly()) host.explainReadOnly?.("Deleting this drawing"); return; }
    element("drawing-delete-name").textContent = current.name;
    element("drawing-delete-message").textContent = "";
    deleteDialog.showModal(); element("drawing-delete-cancel").focus();
  });
  element("drawing-delete-cancel").addEventListener("click", () => deleteDialog.close());
  element("drawing-delete-confirm").addEventListener("click", remove);
  element("open-drawings").addEventListener("click", browse);
  element("drawings-list-retry").addEventListener("click", () => refreshList(true));
  element("new-drawing").addEventListener("click", create);
  // Picks up drawings made elsewhere and refreshes ages while the list is showing.
  window.addEventListener("focus", () => { if (mode === "drawings" && host.connected()) refreshList(false); });
  new MutationObserver(() => { const api = frameApi(); if (api && current && current.opened) api.setTheme(host.theme()); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  return { show, flush, hasPending, refreshList, match, referenceName, create, browse,
    mode: () => mode,
    connectionChanged() { listVersion++; listRequest = null; listAt = 0; refreshList(true); if (current) { const api = frameApi(); if (api && current.opened) api.setReadOnly(!editable(current)); syncControls(); } },
    current: () => current ? current.name : null };
}
`;
