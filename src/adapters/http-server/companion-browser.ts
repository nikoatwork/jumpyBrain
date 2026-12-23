import { boardsStyles, boardsMarkup, boardsScript } from './boards-view.js';
import { extensionSettingsMarkup } from "./extensions-view.js";
import { browserIcons } from "./browser-icons.js";
import { appearanceMarkup } from "./browser-appearance.js";
import { accessKeysMarkup } from "./access-keys-view.js";
import { mcpSettingsMarkup, settingsNavigationMarkup, settingsStyles, settingsScript } from "./browser-settings.js";
import { media } from "./browser-design-system.js";

// Companion-only loopback control UI. No target credential is ever read into this shell.
export const companionStyles = String.raw`
  .companion-column { max-width: var(--measure); margin: auto; }
  #companion-settings h2 { font-size: var(--text-section); margin: 0; }
  .settings-heading { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); }
  .companion-header { margin-bottom: var(--space-8); }
  .companion-header h1 { margin: 0; }
  #companion-profiles { list-style: none; padding: 0; margin: var(--space-5) 0 0; display: grid; gap: var(--space-3); }
  .companion-profile { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: var(--space-4); align-items: center; }
  .companion-profile p { grid-column: 1; margin: var(--space-1) 0 0; font-size: var(--text-caption); color: var(--ink-soft); display: flex; gap: var(--space-2); }
  .companion-path { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .companion-profile-status { flex-shrink: 0; max-width: 50%; overflow-wrap: anywhere; }
  .companion-profile > .companion-actions { grid-column: 2; grid-row: 1 / 3; gap: var(--space-1); }
  .companion-profile strong { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; font-size: var(--text-body); overflow-wrap: anywhere; }
  .companion-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
  #companion-fields { border: 0; padding: 0; margin: 0; }
  /* Footer brain switcher: one full-row target. The status dot overlays the select's leading
     padding (--switcher-lead) and ignores the pointer, so a single hover wash covers dot, label and chevron. */
  #companion-active { --switcher-lead: calc(var(--space-2) + var(--dot-size) + var(--space-2)); position: relative; display: grid; grid-template-columns: minmax(0, 1fr); row-gap: var(--space-1); min-width: 0; color: var(--ink-soft); font: var(--weight-regular) var(--text-ui)/var(--leading-ui) var(--font-ui); }
  #companion-active > .status-dot { position: absolute; z-index: 1; left: var(--space-2); top: calc((var(--switcher-height) - var(--dot-size)) / 2); pointer-events: none; }
  #companion-active > .brain-name { display: block; min-width: 0; height: var(--switcher-height); padding: 0 var(--space-3) 0 var(--switcher-lead); overflow: hidden; line-height: var(--switcher-height); white-space: nowrap; text-overflow: ellipsis; cursor: default; }
  #companion-active > .brain-health { margin: 0; padding-inline-start: var(--switcher-lead); }
  #companion-active > :is(.brain-name, .brain-health) { border-inline-start: 1px solid transparent; } /* matches the select's hairline so text aligns */
  #companion-active > [hidden] { display: none; }
  #settings-panel-brains { position: relative; }
  .connections-intro { padding-right: var(--space-12); }
  .connections-intro p { margin: var(--space-2) 0 0; color: var(--ink-soft); font-size: var(--text-ui); }
  .companion-add > summary { position: absolute; top: 0; right: 0; }
  #companion-form { margin-top: var(--space-4); }
  #companion-form h3 { margin: 0; font-size: var(--text-body); }
  .companion-access-notice { margin: var(--space-4) var(--space-6) 0; }
  .companion-access-notice[hidden] { display: none; }
  @media ${media.narrow} { .companion-access-notice { margin-inline: var(--space-4); } }
  @media ${media.compact} { .companion-profile { grid-template-columns: minmax(0, 1fr); } .companion-profile > .companion-actions { grid-column: 1; grid-row: 3; margin-top: var(--space-2); } }
${settingsStyles}
${boardsStyles}
`;

export const companionMarkup = String.raw`
${boardsMarkup}
<section id="companion-settings" class="settings-overlay" hidden>
  <div class="settings-backdrop" data-settings-dismiss aria-hidden="true"></div>
  <div class="settings-window" role="dialog" aria-modal="true" aria-labelledby="companion-heading">
  ${settingsNavigationMarkup}
  <div class="settings-content">
  <div class="companion-column">
    <header class="settings-heading companion-header">
      <h1 id="companion-heading" class="settings-breadcrumb" tabindex="-1"><span>Settings</span><span aria-hidden="true">/</span><span id="settings-section-title">Brains</span></h1>
      <div class="settings-header-actions">
        <button id="companion-refresh-index" class="icon-button" type="button" aria-label="Refresh search index" title="Refresh search index" disabled>${browserIcons.refresh}</button>
        <a id="settings-back" class="icon-button" href="/" aria-label="Close settings" title="Close settings (Esc)" aria-keyshortcuts="Escape">${browserIcons.close}</a>
      </div>
    </header>
    <button id="companion-reconnect" class="quiet-button" type="button" hidden>Retry companion session</button>
    <section class="settings-panel card card--roomy" data-settings-panel="boards" data-settings-keywords="kanban columns cards settle restore rename delete" hidden><div class="settings-row"><h2>Boards</h2><button id="settings-new-board" class="quiet-button" type="button">${browserIcons.plus}<span>New board</span></button></div><div id="settings-boards-list"></div></section>
    <section id="settings-panel-brains" class="settings-panel" data-settings-panel="brains" data-settings-keywords="connections connect folder memory server remote local access key keychain editing permissions index refresh switch" aria-label="Brain connections">
    <div class="connections-intro"><h2>Connections</h2><p>Choose the brain you want to work with, or connect another folder or server.</p></div>
    <ul id="companion-profiles" aria-label="Saved brains"></ul>
    <details id="companion-add" class="companion-add">
    <summary id="companion-form-heading" class="icon-button button--toggle" title="Add connection" aria-label="Add connection">${browserIcons.plus}</summary>
    <form id="companion-form" class="card card--roomy">
      <fieldset id="companion-fields">
        <h3 id="companion-editor-heading">Add connection</h3>
        <div class="field"><label class="field-label" for="companion-kind">Type</label><select id="companion-kind" class="dropdown"><option value="local">Local folder</option><option value="remote">Remote server</option></select></div>
        <div id="companion-local-fields">
          <div class="field"><label class="field-label" for="companion-root">Existing memory folder</label><input id="companion-root" required autocomplete="off" placeholder="/path/to/brain" /></div>
          <button id="companion-folder" class="quiet-button" type="button">Choose folder…</button>
        </div>
        <div id="companion-remote-fields" hidden>
          <div class="field"><label class="field-label" for="companion-url">Memory server URL</label><input id="companion-url" type="url" disabled placeholder="https://memory.example.com" autocomplete="off" /></div>
          <div class="field"><label class="field-label" for="companion-key">Access key</label><input id="companion-key" type="password" disabled autocomplete="new-password" aria-describedby="companion-key-help" />
          <p id="companion-key-help" class="field-help">Saved in ~/.config/jumpybrain/.env (private to you) and shared with the jumpyBrain CLI.</p></div>
          <p id="companion-role-help" class="field-help">What you can do on this brain is set by the key’s role on the server: reader, writer or admin. After connecting, see Settings → Access keys.</p>
        </div>
        <div class="field"><label class="field-label" for="companion-name">Name (optional)</label><input id="companion-name" maxlength="120" autocomplete="off" placeholder="Use the folder or server name" /></div>
        <p id="companion-form-error" class="status-text" data-error="true" role="alert" tabindex="-1" hidden></p>
        <div class="companion-actions dialog-actions">
          <button id="companion-cancel" class="quiet-button" type="button">Cancel</button>
          <button class="button button-primary" type="submit">Save connection</button>
        </div>
      </fieldset>
    </form>
    </details>
    </section>
    <section class="settings-panel card card--roomy" data-settings-panel="mcp" data-settings-keywords="Claude connector model context protocol apps OAuth" aria-label="MCP" hidden>
      ${mcpSettingsMarkup("")}
      <p id="mcp-local" class="field-help" hidden>Claude connects to a hosted brain. Choose a server in Settings → Brains to use MCP.</p>
    </section>
    <section id="settings-panel-access" class="settings-panel card card--roomy" data-settings-panel="access" data-settings-keywords="api keys tokens credentials team share invite users people agents admin reader writer roles revoke permissions server" aria-label="Access keys" hidden>${accessKeysMarkup}</section>
    <section class="settings-panel card card--roomy" data-settings-panel="identity" data-settings-keywords="display name author attribution identity profile agents" aria-label="Your name" hidden>
      <h2>Your name</h2>
      <form id="identity-form">
        <div class="field"><label class="field-label" for="identity-name">Display name</label><input id="identity-name" maxlength="48" autocomplete="name" aria-describedby="identity-help" />
        <p id="identity-help" class="field-help">Used for future edits from this Mac. Agents using the CLI on this Mac add your name to their client label, for example Alex · Codex. Existing edits keep their recorded names.</p></div>
        <button class="button button-primary" type="submit">Save name</button>
        <p id="identity-message" class="status-text" role="status"></p>
      </form>
    </section>
    <section id="settings-panel-appearance" class="settings-panel" data-settings-panel="appearance" data-settings-keywords="theme color colour scheme dark light system mode palette" aria-label="Appearance" hidden>
      ${appearanceMarkup}
    </section>
    <section id="settings-panel-extensions" class="settings-panel card card--roomy" data-settings-panel="extensions" data-settings-keywords="plugins add-ons reload panels commands" aria-label="Extensions" hidden>${extensionSettingsMarkup}</section>
    <p id="settings-search-empty" class="empty-state" role="status" hidden></p>
  </div>
  </div>
  </div>
</section>
`;

export const companionPrelude = String.raw`
let companionState = null;
let companionRegistered = false;
let companionFrozen = true;
let companionSessionFailed = false;
let companionNoteLoading = 0;
let companionRefused = false; // This tab refused the current save barrier.
const companionTabId = crypto.randomUUID(); // Deliberately not persisted or shared with other tabs.
let companionResolveReady;
const companionReady = new Promise((resolve) => { companionResolveReady = resolve; });
let companionToken = new URLSearchParams(location.hash.replace(/^#/, "")).get("companion");
if (location.hash) history.replaceState(history.state, "", location.pathname + location.search);
try { localStorage.removeItem("jumpybrain.graph.apiKey"); } catch { /* Forget legacy local-server browser credentials; never persist the control token. */ }
let companionPollTimer = null;
let companionRecoveryTimer = null;
let companionRecoveryDelay = 0;
let companionAutoRecovery = false;
let companionPolling = false;
let companionStopped = false;
let companionStarting = false;
let companionRendered = false;
let companionEditId = null;
let companionEditRevision = null;
let companionActionBusy = false;
let companionIndexRefreshing = false;
const companionHealth = new Map();
const companionTestedAccess = new Map();
const companionAcknowledged = new Set();
`;

export const companionScript = String.raw`
${settingsScript}
JumpyBrainBrowser.prepareDropdown($("companion-kind"));
const companionRecovery = document.createElement("div");
companionRecovery.id = "companion-recovery";
companionRecovery.className = "companion-actions";
companionRecovery.hidden = true;
const sessionRetry = document.createElement("button");
sessionRetry.className = "quiet-button"; sessionRetry.textContent = "Retry companion session";
sessionRetry.title = "Retry if the app is still connected; otherwise reopen the editor from the app menu.";
sessionRetry.addEventListener("click", () => startCompanion());
const sessionCopy = document.createElement("button");
sessionCopy.className = "quiet-button"; sessionCopy.textContent = "Recover draft";
sessionCopy.addEventListener("click", () => documentActions.openRecovery());
companionRecovery.append(sessionRetry, sessionCopy);
document.querySelector(".app-workspace").prepend(companionRecovery);
const companionAccessNotice = document.createElement("div");
companionAccessNotice.id = "companion-access-notice"; companionAccessNotice.className = "companion-access-notice callout"; companionAccessNotice.hidden = true;
const companionAccessText = document.createElement("p");
companionAccessText.setAttribute("role", "status"); companionAccessText.setAttribute("aria-live", "polite");
const companionAccessAction = document.createElement("button");
companionAccessAction.className = "quiet-button"; companionAccessAction.type = "button";
companionAccessNotice.append(companionAccessText, companionAccessAction);
document.querySelector(".app-workspace").prepend(companionAccessNotice);
companionAccessAction.addEventListener("click", () => {
  const profile = companionState?.active;
  if (profile) companionEditConnection(profile.id, companionConnectionNotice(profile, companionState.health).field);
});
const companionActiveLabel = document.createElement("div");
companionActiveLabel.id = "companion-active";
companionActiveLabel.setAttribute("role", "group");
// The dot is a decorative overlay; the name (one brain) or the select (two or more) owns the row and its tooltip.
const companionActiveDot = document.createElement("span"); companionActiveDot.className = "status-dot"; companionActiveDot.setAttribute("aria-hidden", "true");
const companionActiveName = document.createElement("span"); companionActiveName.className = "brain-name";
const companionBrainSelect = document.createElement("select");
companionBrainSelect.id = "companion-brain-switch"; companionBrainSelect.className = "dropdown dropdown--switcher";
companionBrainSelect.setAttribute("aria-label", "Switch brain"); companionBrainSelect.title = "Switch brain"; companionBrainSelect.hidden = true;
const companionActiveHealth = document.createElement("span");
companionActiveHealth.id = "companion-active-health"; companionActiveHealth.className = "brain-health status-text status-text--caption";
companionBrainSelect.setAttribute("aria-describedby", companionActiveHealth.id);
companionActiveLabel.append(companionActiveDot, companionActiveName, companionBrainSelect, companionActiveHealth);
companionBrainSelect.addEventListener("change", () => {
  const id = companionBrainSelect.value;
  companionBrainSelect.value = companionState?.activeId || "";
  companionSwitchBrain(id);
});
document.querySelector(".nav-footer").prepend(companionActiveLabel);
$("open-connection").removeAttribute("aria-haspopup");
$("open-connection").querySelector(".connection-dot")?.remove();
$("connection").hidden = true;

function companionMessage(text, error = false) {
  if (text) systemMessages.dispatch({ source: "companion", text, severity: error ? "error" : "info", duration: companionSessionFailed ? 0 : undefined });
  else systemMessages.clear("companion");
  companionRecovery.hidden = !companionSessionFailed;
  sessionCopy.hidden = !state.editor?.state.loaded;
  sessionRetry.disabled = companionStarting;
}
// What the active brain's role permits, as last reported by the app. A remote role is
// the server's; unknown, offline or unrecognized roles grant nothing. This only drives
// presentation: the server authorizes every request again.
function companionCan(capability) {
  const access = companionState?.access;
  return Boolean(companionState?.active) && Array.isArray(access?.capabilities) && access.capabilities.includes(capability);
}
function companionReadOnly() {
  const active = companionState?.active;
  return companionFrozen || companionSessionFailed || !companionRegistered || !active
    || !companionCan("write");
}
// True when the session itself is usable and only the key's role withholds the capability.
function companionAccessBlocked(capability = "write") {
  return Boolean(companionState?.active) && companionRegistered && !companionFrozen && !companionSessionFailed && !companionCan(capability);
}
function companionRoleLabel(access) {
  return ({ reader: "Reader", writer: "Writer", admin: "Admin" })[access?.role] || "";
}
function companionAccessLabel(access) {
  if (!access) return "";
  if (access.source === "local") return "Full access";
  return access.role ? companionRoleLabel(access) + " access" : access.reason === "checking" ? "Checking access…" : "Access not confirmed";
}
function companionScopeUrl(value) {
  const url = new URL(value, location.origin);
  if (url.origin !== location.origin) throw new Error("Invalid companion navigation.");
  const brain = url.searchParams.get("brain");
  if ((url.searchParams.has("note") || url.searchParams.has("board") || url.searchParams.has("drawing")) && brain && brain !== companionState?.activeId) {
    throw new Error("This note belongs to another brain.");
  }
  if (companionState?.activeId) url.searchParams.set("brain", companionState.activeId);
  return url.pathname + url.search;
}
function companionHealthText(health) {
  if (!health) return "Not tested";
  if (typeof health === "string") return health;
  return String(health.status || health.phase || (health.ok === true ? "connected" : health.ok === false ? "offline" : "unknown"));
}
function companionHealthLabel(health) {
  const value = companionHealthText(health);
  return ({ connected: "connected", available: "available", credential_unavailable: "Access key needs attention",
    backend_version_mismatch: "Software update needed",
    authentication_failed: "Access key rejected", offline: "Connection unavailable", disconnected: "Disconnected",
    unavailable: "Connection unavailable", "session unavailable": "App connection interrupted", checking: "Checking connection…",
    starting: "Connecting…", unknown: "Checking connection…", "Not tested": "Not tested" })[value] || "Connection unavailable";
}
function companionConnectionNotice(profile, health) {
  if (!profile) return { text: "", action: "", field: "companion-name" };
  const value = companionHealthText(health);
  if (value === "backend_version_mismatch") return {
    text: "This brain is running another software version. Update jumpyBrain and the CLI, then retry.",
    action: "Connection settings", field: profile.kind === "remote" ? "companion-url" : "companion-root",
  };
  if (profile.kind === "remote" && value === "credential_unavailable") return {
    text: "The app has no readable access key for “" + profile.name + "”. Re-enter the key in this connection’s settings. If you edited ~/.config/jumpybrain/.env by hand, keep it private to you (chmod 600).",
    action: "Re-enter access key", field: "companion-key",
  };
  if (profile.kind === "remote" && value === "authentication_failed") return {
    text: "The server rejected the access key for “" + profile.name + "”. Update the saved key in this connection’s settings.",
    action: "Update access key", field: "companion-key",
  };
  if (["offline", "unavailable", "disconnected"].includes(value)) return {
    text: profile.kind === "remote" ? "Cannot reach “" + profile.name + "”. Check your internet connection and server address, then test the connection in Settings."
      : "Cannot open “" + profile.name + "”. Check that its memory folder is available, then test the connection in Settings.",
    action: "Connection settings", field: profile.kind === "remote" ? "companion-url" : "companion-root",
  };
  return { text: "", action: "", field: "companion-name" };
}
function renderCompanionAccess() {
  // Shared shell startup can render connection state before this optional
  // companion script has constructed its notice.
  if (!document.getElementById("companion-access-notice")) return;
  const notice = companionConnectionNotice(companionState?.active, companionState?.health);
  companionAccessNotice.hidden = !notice.text || companionSessionFailed || !companionRegistered;
  if (companionAccessText.textContent !== notice.text) companionAccessText.textContent = notice.text;
  companionAccessAction.textContent = notice.action;
  companionAccessAction.disabled = companionActionBusy || companionFrozen || companionSessionFailed;
}
function renderCompanionConnection() {
  $("open-connection").title = "Settings";
  $("open-connection").setAttribute("aria-label", "Settings");
  const active = companionState?.active;
  const health = companionSessionFailed ? "session unavailable"
    : ["disconnected", "unavailable"].includes(connectionStatus) ? connectionStatus : companionHealthText(companionState?.health);
  const displayState = health === "connected" ? "connected"
    : ["Not tested", "unknown", "checking", "starting"].includes(health) ? "checking" : "unavailable";
  if ($("companion-active")) {
    const status = $("companion-active");
    const label = (active?.name || "Companion session") + " · " + companionHealthLabel(health);
    const profiles = companionState?.profiles || [];
    const signature = JSON.stringify(profiles.map(profile => [profile.id, profile.name]));
    if (companionBrainSelect.dataset.signature !== signature) {
      companionBrainSelect.dataset.signature = signature;
      companionBrainSelect.replaceChildren(...profiles.map(profile => {
        const option = document.createElement("option"); option.value = profile.id; option.textContent = profile.name; return option;
      }));
      JumpyBrainBrowser.prepareDropdown(companionBrainSelect);
    }
    companionBrainSelect.value = companionState?.activeId || "";
    companionBrainSelect.hidden = profiles.length < 2;
    companionBrainSelect.disabled = companionActionBusy || companionFrozen || companionSessionFailed || !companionRegistered;
    companionActiveName.textContent = active?.name || "Companion session";
    companionActiveName.hidden = profiles.length > 1;
    companionActiveHealth.textContent = health === "connected" ? "" : companionHealthLabel(health);
    companionActiveHealth.hidden = !companionActiveHealth.textContent;
    status.dataset.state = displayState;
    status.setAttribute("aria-label", label);
    // One tooltip source per row; only write on change so an open control label is not churned by polls.
    const tooltipTarget = profiles.length > 1 ? companionBrainSelect : companionActiveName;
    if (tooltipTarget.dataset.tooltip !== label) { tooltipTarget.dataset.tooltip = label; tooltipTarget.title = label; }
  }
  renderCompanionAccess();
}
function companionLock(value) {
  const enteringFrozen = value && !companionFrozen;
  const leavingFrozen = !value && companionFrozen;
  companionFrozen = value;
  navigation.sync();
  syncCompanionExtensions();
  if (!value && state.editor?.state.navigationPending && !navigation.isBusy() && !documentActions.isBusy()) state.editor.setNavigationPending(false);
  // Healthy polls still sync permissions, but must not dismiss live interactions.
  if (enteringFrozen) {
    if (typeof boardsUI !== "undefined") boardsUI.fence();
    $("note-board-dialog")?.close();
    feedback.close(false);
    documentActions.close();
    cancelReferenceInteraction();
    if (searchDialog.open) closeSearch(false);
  }
  if (leavingFrozen && typeof boardsUI !== "undefined") boardsUI.refresh();
  const preparing = companionState?.phase === "preparing" && !companionSessionFailed;
  document.querySelector("main").inert = preparing;
  // The settings card is modal; keep the app behind it inert while it is open.
  document.querySelector(".app-nav").inert = preparing || state.view === "settings";
  $("graph-header").inert = preparing;
  for (const id of ["new-note", "home-new"]) $(id).disabled = creatingNote || !accessOffered();
  $("companion-fields").disabled = companionActionBusy || companionFrozen;
  if (state.editor) syncEditorUi(state.editor.state);
  else richEditor.setReadOnly(companionReadOnly());
  sidebarPages.sync();
  folderExplorer.sync();
  noteAttention.sync();
  for (const [id, path] of [["home-link", "/"], ["notes-link", "/"], ["graph-link", "/graph"]]) $(id).href = companionScopeUrl(path);
}
async function companionControl(route, body, options = {}) {
  const url = "/companion/" + route, method = body === undefined ? "GET" : "POST";
  const probe = feedbackDiagnostics.begin();
  let response;
  try {
    response = await fetch(url, {
      method, credentials: "same-origin", cache: "no-store",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...options,
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...options.headers, "X-JumpyBrain-Request": probe.id },
    });
    feedbackDiagnostics.finish(url, method, probe, response);
  } catch (error) {
    feedbackDiagnostics.finish(url, method, probe, undefined, error.name === "AbortError");
    throw error;
  }
  const packet = await response.json().catch(() => null);
  feedbackDiagnostics.result(url, method, response, packet);
  if (!response.ok) {
    const error = new Error(packet?.error?.message || "Companion request failed (HTTP " + response.status + ").");
    error.status = response.status;
    error.code = packet?.error?.code;
    throw error;
  }
  if (!packet && ["state", "register", "poll", "test", "select-folder"].includes(route)) throw new Error("Invalid companion response.");
  return packet || {};
}
function companionSessionText(recoverable) {
  return recoverable ? "Reconnecting to the app… Editing resumes automatically; any draft is kept."
    : "Your session ended; use Recover draft to copy your work before reopening the editor from the app menu.";
}
// A dropped request (sleep/wake, suspended network, restarting host) or a
// server error is not an authoritative rejection: the coordinator can still
// accept this tab. Missing/invalid browser authorization cannot self-heal.
function companionRecoverable(error) {
  return Boolean(error) && ![401, 403].includes(error.status);
}
function companionScheduleRecovery(immediate = false) {
  clearTimeout(companionRecoveryTimer);
  if (!companionSessionFailed || !companionAutoRecovery || companionStopped) return;
  companionRecoveryDelay = immediate ? 0 : Math.min(30000, Math.max(1000, companionRecoveryDelay * 2));
  companionRecoveryTimer = setTimeout(() => { if (companionSessionFailed && !companionStarting) startCompanion(true); }, companionRecoveryDelay);
}
function companionFence(error) {
  const recoverable = companionRecoverable(error);
  companionAutoRecovery = recoverable;
  companionSessionFailed = true;
  companionLock(true);
  companionMessage(companionSessionText(recoverable), !recoverable);
  $("companion-reconnect").hidden = false;
  renderCompanionConnection();
  renderCompanionSettings();
  if (recoverable) companionScheduleRecovery();
}
function companionApplyState(next) {
  if (!next || !Array.isArray(next.profiles) || !Number.isSafeInteger(next.generation)
      || !["idle", "preparing"].includes(next.phase)) throw new Error("Invalid companion state.");
  if (companionState && next.generation !== companionState.generation) {
    companionLock(true);
    companionStopped = true;
    // Never apply new credentials/generation to the old editor, retry, or cache.
    const path = state.view === "settings" ? "/settings" : "/";
    location.replace(path + "?brain=" + encodeURIComponent(next.activeId || ""));
    return;
  }
  const wasPreparing = companionState?.phase === "preparing";
  companionState = next;
  const identity = next.identity;
  if (identity?.unavailable) { $("identity-message").textContent = "Could not read your saved name. Save it again here."; $("identity-message").dataset.error = "true"; }
  browserActor = { kind: "human", ...(browserActor.id ? { id: browserActor.id } : {}), ...(identity?.name ? { name: identity.name } : {}) };
  if (document.activeElement !== $("identity-name") && !identityNameDirty) $("identity-name").value = identity?.name || "";
  renderCompanionConnection();
  if (next.phase === "preparing") {
    companionLock(true);
    companionMessage("Preparing brain switch. Saving all tabs against the current brain…");
    if (next.switchId && !companionAcknowledged.has(next.switchId)) {
      companionAcknowledged.add(next.switchId);
      companionBarrier(next.switchId).catch(() => companionFence());
    }
  } else {
    companionLock(companionSessionFailed);
    // A tab that refused keeps its own reason on screen; others learn nothing changed.
    if (wasPreparing && !companionRefused) companionMessage("The change did not complete. Your current brain and any draft are retained.", true);
    companionRefused = false;
  }
  renderCompanionSettings();
  if (!companionRendered && next.phase === "idle" && companionRegistered && !companionSessionFailed) companionInitialRoute();
}
function companionInitialRoute() {
  companionRendered = true;
  const requested = new URL(location.href);
  const mismatch = (requested.searchParams.has("note") || requested.searchParams.has("board") || requested.searchParams.has("drawing")) && requested.searchParams.get("brain") !== companionState.activeId;
  const url = mismatch ? companionScopeUrl("/") : companionScopeUrl(shellUrl());
  history.replaceState({ jumpyBrainIndex: 0 }, "", url);
  navigation.reset({ url, index: 0 });
  showPage(url);
  if (mismatch) companionMessage("This note link is not scoped to the active brain. Choose a note from this brain instead.", true);
}
// Why this tab cannot confirm the barrier, as a fixed code (never note content).
// The first applicable blocker is reported, with the open note's identity for the app's dialog.
function companionBarrierBlocker(drawingSaved) {
  if (!drawingSaved) return "drawing_unsaved";
  if (typeof boardsUI !== "undefined" && boardsUI.pending()) return "board_pending";
  if (documentActions.isBusy()) return "action_busy";
  if (creatingNote || noteCapture.hasPending()) return "note_creating";
  if (companionNoteLoading) return "note_loading";
  if (navigation.isBusy()) return "navigation_busy";
  if (referenceCreation.hasRequestInFlight()) return "reference_pending";
  return "";
}
function companionBarrierNote() {
  const editor = state.editor;
  if (!editor?.state.loaded) return {};
  const title = String(editor.state.title || editor.state.savedTitle || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120);
  return { ...(title ? { title } : {}), ...(isValidMemoryDocumentId(editor.state.documentId) ? { documentId: editor.state.documentId } : {}) };
}
async function companionBarrier(switchId) {
  // An already-started create/navigation/load must settle first. Never abandon
  // its result or acknowledge a lost-response idempotent capture.
  const deadline = Date.now() + 10000;
  while ((typeof boardsUI !== "undefined" && boardsUI.pending()) || documentActions.isBusy() || creatingNote || navigation.isBusy() || companionNoteLoading || noteCapture.isInFlight() || referenceCreation.hasRequestInFlight()) {
    if (companionState?.switchId !== switchId || companionState.phase !== "preparing") return;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  // Flush an open drawing against the old brain; an unconfirmed save refuses the switch.
  const drawingSaved = typeof drawingsUI === "undefined" || await drawingsUI.flush();
  let reason = companionBarrierBlocker(drawingSaved);
  if (!reason && state.editor) {
    const editor = state.editor;
    editor.setNavigationPending(true);
    let saved;
    try { saved = await editor.flush(); } catch { saved = false; }
    if (!saved || state.editor !== editor || editor.hasPending()) reason = "unsaved";
    // Newly linked pages get one more chance against the old brain. A refused or
    // failed creation is not unsaved work: the saved note keeps its link.
    else await referenceCreation.saved(editor.state.savedBody, editor.state.draft);
    if (!reason && referenceCreation.hasRequestInFlight()) reason = "reference_pending";
  }
  if (companionState?.switchId !== switchId || companionState.phase !== "preparing") return;
  const ok = !reason;
  companionRefused = !ok;
  if (!ok) {
    feedbackDiagnostics.event("ack", { severity: "warn", outcome: "failed", code: reason });
    companionMessage(reason === "unsaved" ? "This note has changes that are not saved yet. Your draft is retained."
      : reason === "drawing_unsaved" ? "The open drawing is not saved yet. Your drawing is retained."
      : "This tab is still finishing an action. Your draft is retained.", true);
  }
  await companionControl("ack", { tabId: companionTabId, switchId, ok, ...(ok ? {} : { blocker: { reason, ...companionBarrierNote() } }) });
  // Keep frozen after either acknowledgement until authoritative idle state.
}
// Unsaved note text for the app's "Quit anyway": called by the native host only when
// the save barrier could not confirm this tab. Read-only; it changes nothing.
function companionUnsavedDrafts() {
  const editor = state.editor;
  if (!editor?.state.loaded || !(editor.hasPending() || editor.state.saveStatus === "failed")) return [];
  return [{ ...companionBarrierNote(), title: String(editor.state.title || ""), savedTitle: String(editor.state.savedTitle || ""),
    body: String(editor.state.draft || ""), brain: String(companionState?.active?.name || "") }];
}
async function companionPoll() {
  if (companionStopped || companionPolling || !companionRegistered) return;
  companionPolling = true;
  try {
    const next = await companionControl("poll", { tabId: companionTabId, generation: companionState.generation });
    companionApplyState(next);
  } catch (error) {
    // No optimistic unfreeze on a lost coordinator response: stay frozen until
    // a fresh state/register round trip re-establishes this tab.
    companionFence(error);
  } finally {
    companionPolling = false;
    if (!companionStopped && !companionSessionFailed) companionPollTimer = setTimeout(companionPoll, 750);
  }
}
async function startCompanion(automatic = false) {
  if (companionStarting) return;
  companionStarting = true;
  clearTimeout(companionRecoveryTimer);
  $("companion-reconnect").disabled = true;
  if (!automatic) companionMessage("Connecting to the companion session…");
  if (!companionRegistered && /^\/settings\/?$/.test(location.pathname)) {
    state.view = "settings";
    document.body.dataset.view = "settings";
    $("home").hidden = true;
    $("companion-settings").hidden = false;
    syncSettingsNavigation(shellUrl());
    $("companion-fields").disabled = true;
  }
  try {
    if (companionToken) {
      const token = companionToken;
      companionToken = null;
      await companionControl("session", { token });
    }
    const snapshot = await companionControl("state");
    if (companionState && snapshot.generation !== companionState.generation) {
      if (state.editor?.hasPending() || noteCapture.hasPending() || referenceCreation.hasRequestInFlight()) {
        throw new Error("The companion restarted while this tab held an unsaved draft. Copy your draft before reopening; it cannot be moved to the newly selected brain.");
      }
      // Reload a clean old page BEFORE registering in the new generation.
      // Otherwise pagehide would unregister its old generation and leave a
      // ghost registration that could block every subsequent switch.
      companionStopped = true;
      const path = state.view === "settings" ? "/settings" : "/";
      location.replace(path + "?brain=" + encodeURIComponent(snapshot.activeId || ""));
      return;
    }
    const registered = await companionControl("register", { tabId: companionTabId, generation: snapshot.generation });
    companionRegistered = true;
    companionSessionFailed = false;
    companionAutoRecovery = false;
    companionRecoveryDelay = 0;
    companionMessage("");
    companionApplyState(registered);
    companionResolveReady();
    $("companion-reconnect").hidden = true;
    if (!companionStopped && !companionPolling) {
      clearTimeout(companionPollTimer);
      companionPoll();
    }
  } catch (error) {
    companionSessionFailed = true;
    companionLock(true);
    renderCompanionConnection();
    renderCompanionSettings();
    const restartedWithDraft = !error?.status && /^The companion restarted/.test(error?.message || "");
    const recoverable = companionRegistered && !restartedWithDraft && companionRecoverable(error);
    companionAutoRecovery = recoverable;
    companionMessage(restartedWithDraft ? error.message : companionSessionText(recoverable), !recoverable);
    $("companion-reconnect").hidden = false;
    if (recoverable) companionScheduleRecovery();
    // Settings remain available even without a target/session; no initial memory request.
    if (!state.editor) {
      state.view = "settings";
      document.body.dataset.view = "settings";
      $("home").hidden = true;
      $("note-panel").hidden = true;
      $("companion-settings").hidden = false;
      syncSettingsNavigation(shellUrl());
      document.title = "Settings · jumpyBrain";
    }
  } finally {
    companionStarting = false;
    $("companion-reconnect").disabled = false;
    sessionRetry.disabled = false;
  }
}
function companionFormKind() {
  const remote = $("companion-kind").value === "remote";
  $("companion-local-fields").hidden = remote;
  $("companion-remote-fields").hidden = !remote;
  $("companion-root").disabled = remote; $("companion-root").required = !remote;
  $("companion-url").disabled = !remote; $("companion-url").required = remote;
  $("companion-key").disabled = !remote; $("companion-key").required = remote && !companionEditId;
  const profile = companionState?.profiles.find(item => item.id === companionEditId);
  const health = profile?.id === companionState?.activeId ? companionState.health : companionHealth.get(profile?.id);
  const repair = ["credential_unavailable", "authentication_failed"].includes(companionHealthText(health));
  $("companion-key-help").textContent = !companionEditId ? "Saved in ~/.config/jumpybrain/.env (private to you) and shared with the jumpyBrain CLI."
    : repair ? "Enter the current server access key to repair this connection. It will be saved in ~/.config/jumpybrain/.env."
    : "Saved in ~/.config/jumpybrain/.env. Leave blank to keep the saved key.";
  companionFormError("");
}
function companionFormError(message) {
  $("companion-form-error").textContent = message;
  $("companion-form-error").hidden = !message;
}
function companionSaveError(error) {
  if (["CREDENTIALS_UNAVAILABLE", "MISSING_CREDENTIAL", "credential_unavailable"].includes(error?.code)) {
    return "jumpyBrain could not read or save this connection’s access key in ~/.config/jumpybrain/.env. Re-enter the current server key and save again. If that still fails, check that the file belongs to you and is private (chmod 600). Your connection has not changed.";
  }
  return error?.message || "Could not save this connection. Check the details and try again.";
}
function companionProfileName(kind) {
  const name = $("companion-name").value.trim();
  if (name) return name;
  if (kind === "local") return $("companion-root").value.trim().replace(/\/+$/, "").split("/").pop()?.slice(0, 120) || "Local brain";
  try { return new URL($("companion-url").value.trim()).hostname.slice(0, 120) || "Remote brain"; }
  catch { return "Remote brain"; }
}
function companionClearForm() {
  $("companion-key").value = "";
  $("companion-form").reset();
  companionEditId = null;
  companionEditRevision = null;
  $("companion-kind").disabled = false;
  $("companion-editor-heading").textContent = "Add connection";
  $("companion-add").open = false;
  companionFormKind();
  $("companion-form-heading").focus();
}
async function companionAction(work) {
  if (companionActionBusy || companionFrozen || !companionRegistered || companionSessionFailed) return;
  const origin = document.activeElement;
  const originRow = origin?.closest?.(".companion-profile");
  const originForm = origin?.closest?.("#companion-form");
  const originId = originRow?.dataset.profileId;
  const originAction = origin?.getAttribute?.("aria-label");
  let focusMoved = false;
  const observeFocus = (event) => {
    if (event.target !== origin && event.target !== document.body && event.target !== document.documentElement) focusMoved = true;
  };
  if (originId || originForm) document.addEventListener?.("focusin", observeFocus);
  companionActionBusy = true;
  $("companion-fields").disabled = true;
  renderCompanionSettings();
  try { await work(); }
  catch (error) { companionMessage(error.message + " The active brain and draft are retained.", true); }
  finally {
    companionActionBusy = false;
    $("companion-fields").disabled = companionFrozen;
    if (state.editor && !companionFrozen) state.editor.setNavigationPending(false);
    renderCompanionSettings();
    if (originId || originForm) {
      document.removeEventListener?.("focusin", observeFocus);
      const focus = document.activeElement;
      if (!focusMoved && (!focus || focus === origin || focus === document.body || focus === document.documentElement)) {
        if (originForm && !$("companion-form-error").hidden) $("companion-form-error").focus();
        else if (originId) {
          const row = [...document.querySelectorAll(".companion-profile")].find(item => item.dataset.profileId === originId);
          const button = row && [...row.querySelectorAll("button")].find(item => item.getAttribute("aria-label") === originAction);
          if (button && !button.disabled) button.focus();
        }
      }
    }
  }
}
function companionCanRefreshIndex() {
  return !companionReadOnly() && !companionActionBusy && companionState?.phase === "idle"
    && companionHealthText(companionState.health) === "connected";
}
// A role restriction keeps the control available so it can say why.
function companionIndexExplains() {
  return companionAccessBlocked() && !companionActionBusy && companionState?.phase === "idle";
}
function renderCompanionIndex() {
  const active = companionState?.active;
  $("companion-refresh-index").disabled = !companionCanRefreshIndex() && !companionIndexExplains();
  $("companion-refresh-index").setAttribute("aria-label", companionIndexRefreshing ? "Refreshing search index…" : "Refresh search index");
  $("companion-refresh-index").setAttribute("aria-busy", String(companionIndexRefreshing));
  const label = companionIndexRefreshing ? "Refreshing search index…" : "Refresh search index";
  const reason = !active ? "Connect to a brain first."
    : companionSessionFailed ? "Reconnect the companion session first."
    : companionHealthText(companionState.health) !== "connected" ? "Connect to this brain first."
    : !companionCan("write") ? accessExplanation("Refreshing the search index") : "";
  $("companion-refresh-index").setAttribute("aria-description", (active?.name || "") + (reason ? " · " + reason : ""));
  $("companion-refresh-index").title = label + (active ? " · " + active.name : "") + (reason ? " · " + reason : "");
}
async function companionRefreshIndex() {
  if (companionIndexExplains()) { accessExplain("Refreshing the search index"); return; }
  if (!companionCanRefreshIndex()) return;
  await companionAction(async () => {
    companionIndexRefreshing = true;
    renderCompanionIndex();
    systemMessages.dispatch({ source: "search-index", text: "Refreshing the selected brain’s search index…", duration: 0 });
    try {
      await graphJson("/memories/all/index", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      systemMessages.dispatch({ source: "search-index", text: "Search index refreshed. Edits made during the refresh may need another refresh.", severity: "success" });
    } catch {
      systemMessages.dispatch({ source: "search-index", text: "Search refresh could not be confirmed. Check this brain’s connection and your access in Settings before trying again.", severity: "error" });
    } finally {
      companionIndexRefreshing = false;
    }
  });
}
function renderCompanionSettings() {
  renderCompanionIndex();
  const remote = companionState?.active?.kind === "remote";
  $("mcp-settings").hidden = !remote;
  $("mcp-local").hidden = remote;
  // Loads once the session is usable; a loaded or failed scope is not refetched by polling.
  if (state.view === "settings" && document.body.dataset.settingsPage === "access") void accessKeys.refresh();
  renderCompanionConnection();
  if (!companionState) return;
  const list = $("companion-profiles");
  // Avoid destroying focused profile buttons on every background poll.
  const signature = JSON.stringify([companionState.profiles, companionState.activeId, companionState.health, companionState.access,
    companionState.phase, companionActionBusy, companionSessionFailed, [...companionHealth], [...companionTestedAccess]]);
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  list.replaceChildren();
  for (const profile of companionState.profiles) {
    const row = document.createElement("li"); row.className = "companion-profile card card--roomy"; row.dataset.profileId = profile.id;
    const name = document.createElement("strong");
    name.textContent = profile.name;
    const isActive = profile.id === companionState.activeId;
    if (isActive) row.setAttribute("aria-current", "true");
    const health = isActive ? companionSessionFailed ? "session unavailable" : companionHealthText(companionState.health)
      : companionHealthText(companionHealth.get(profile.id));
    const status = document.createElement("span"); status.className = "status-dot";
    status.setAttribute("role", "img");
    status.setAttribute("aria-label", (isActive ? "Active brain · " : "") + companionHealthLabel(health));
    status.title = status.getAttribute("aria-label");
    name.dataset.state = health === "connected" ? "connected"
      : ["Not tested", "unknown", "checking", "starting"].includes(health) ? "checking" : "unavailable";
    name.prepend(status);
    const badge = document.createElement("span"); badge.className = "badge";
    badge.textContent = (profile.kind === "local" ? "Local" : "Remote") + (isActive ? " · Active" : "");
    name.append(badge);
    const detail = document.createElement("p");
    const destination = document.createElement("span"); destination.className = "companion-path";
    destination.textContent = profile.kind === "local" ? profile.root : profile.url;
    destination.title = destination.textContent;
    detail.append(destination);
    // Effective access is shown here, in Settings, and nowhere else in the app.
    const profileAccess = profile.kind !== "remote" ? null : isActive ? (companionSessionFailed ? null : companionState.access) : companionTestedAccess.get(profile.id);
    const statusText = [!["connected", "Not tested"].includes(health) ? companionHealthLabel(health) : "",
      profileAccess && (profileAccess.role || health === "connected") ? companionAccessLabel(profileAccess) : ""].filter(Boolean).join(" · ");
    if (statusText) {
      const caption = document.createElement("span"); caption.className = "companion-profile-status";
      caption.textContent = statusText; detail.append(caption);
    }
    const actions = document.createElement("div"); actions.className = "companion-actions";
    const button = (label, glyph, action, disabled = false, danger = false) => {
      const control = document.createElement("button"); control.type = "button";
      control.className = danger ? "icon-button button--danger" : "icon-button"; control.innerHTML = glyph;
      control.setAttribute("aria-label", label); control.title = label;
      control.disabled = disabled || companionActionBusy || companionFrozen || companionSessionFailed;
      control.addEventListener("click", action); actions.append(control);
    };
    button("Use this brain", '${browserIcons.check}', () => companionSwitchBrain(profile.id), isActive);
    button("Edit", '${browserIcons.edit}', () => companionEditConnection(profile.id));
    button("Test connection", '${browserIcons.connect}', () => companionAction(async () => {
      companionMessage("Checking " + profile.name + "…");
      const result = await companionControl("test", { id: profile.id });
      companionHealth.set(profile.id, result.health);
      if (result.access) companionTestedAccess.set(profile.id, result.access); else companionTestedAccess.delete(profile.id);
      companionMessage(profile.name + ": " + companionHealthLabel(result.health) + (result.access?.role && profile.kind === "remote" ? " · " + companionAccessLabel(result.access) : ""));
    }));
    button("Remove", '${browserIcons.remove}', () => companionAction(async () => {
      if (!confirm("Remove connection “" + profile.name + "”? Memory files and server authorization are not deleted.")) return;
      companionApplyState(await companionControl("remove", { id: profile.id, revision: companionState.revision }));
      companionClearForm(); companionMessage("Connection removed. Memory was not deleted.");
    }), isActive, true);
    if (isActive) actions.lastElementChild.title = "Switch to another brain before removing this connection.";
    row.append(name, detail, actions); list.append(row);
  }
}
async function companionEditConnection(id, field = null) {
  if (companionActionBusy || companionFrozen || companionSessionFailed || !companionRegistered) return;
  if (state.view !== "settings" || document.body.dataset.settingsPage !== "brains") {
    if (!await navigation.navigate("/settings")) return;
  }
  const profile = companionState.profiles.find(item => item.id === id);
  if (!profile) return;
  const health = profile.id === companionState.activeId ? companionState.health : companionHealth.get(profile.id);
  if (!field) field = ["credential_unavailable", "authentication_failed"].includes(companionHealthText(health)) ? "companion-key" : "companion-name";
  companionClearForm(); companionEditId = profile.id; companionEditRevision = companionState.revision;
  $("companion-name").value = profile.name;
  $("companion-kind").value = profile.kind; $("companion-kind").disabled = true;
  $("companion-root").value = profile.root || ""; $("companion-url").value = profile.url || "";
  $("companion-editor-heading").textContent = "Edit connection"; $("companion-add").open = true; companionFormKind();
  $("companion-form").scrollIntoView({ block: "nearest" });
  $(field).focus();
}
async function companionSwitchBrain(id) {
  if (id === companionState?.activeId || !companionState?.profiles.some(profile => profile.id === id)) return;
  await companionAction(async () => {
    companionMessage("Switching brain…");
    companionApplyState(await companionControl("switch", { id }));
  });
}
$("companion-kind").addEventListener("change", companionFormKind);
$("companion-cancel").addEventListener("click", companionClearForm);
$("companion-folder").addEventListener("click", () => companionAction(async () => {
  const result = await companionControl("select-folder", {});
  if (typeof result.path === "string") $("companion-root").value = result.path;
}));
$("companion-form").addEventListener("submit", (event) => {
  event.preventDefault();
  companionAction(async () => {
    const kind = $("companion-kind").value;
    companionFormError("");
    const profile = { name: companionProfileName(kind), kind };
    if (companionEditId) profile.id = companionEditId;
    if (kind === "local") profile.root = $("companion-root").value.trim();
    else {
      profile.url = $("companion-url").value.trim();
      const key = $("companion-key").value;
      if (key) profile.key = key; // Blank edits keep the saved key; never echo a key back.
    }
    const previousIds = new Set(companionState.profiles.map(item => item.id));
    try {
      const next = await companionControl("profiles", { profile, revision: companionEditRevision ?? companionState.revision });
      companionApplyState(next);
      const saved = next.profiles.find(item => !previousIds.has(item.id)) || next.profiles.find(item => item.id === profile.id);
      companionClearForm();
      systemMessages.dispatch({ source: "companion", text: "Connection saved.", severity: "success", revision: String(next.revision),
        ...(saved && saved.id !== companionState.activeId ? { action: { label: "Switch", run: () => companionSwitchBrain(saved.id) } } : {}) });
    } catch (error) {
      companionFormError(companionSaveError(error));
    }
  });
});
$("companion-refresh-index").addEventListener("click", companionRefreshIndex);
$("companion-reconnect").addEventListener("click", () => startCompanion());
// Wake, refocus or regained network retries a recoverable session at once
// instead of waiting for the backoff timer.
function companionResumeNow() {
  if (companionSessionFailed && companionAutoRecovery && !companionStarting && document.visibilityState === "visible") companionScheduleRecovery(true);
}
document.addEventListener("visibilitychange", companionResumeNow);
window.addEventListener("focus", companionResumeNow);
window.addEventListener("online", companionResumeNow);
window.addEventListener("pagehide", () => {
  $("companion-key").value = "";
  companionToken = null;
  companionStopped = true;
  clearTimeout(companionPollTimer);
  clearTimeout(companionRecoveryTimer);
  if (companionRegistered) companionControl("unregister", {
    tabId: companionTabId, generation: companionState.generation,
  }, { keepalive: true }).catch(() => {});
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) { companionStopped = false; companionLock(true); startCompanion(); }
});
${boardsScript}
startCompanion();
`;
