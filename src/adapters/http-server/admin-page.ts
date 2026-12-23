// Hosted brain admin page (`/admin`) and invite landing page (`/invite`). Standalone,
// server-rendered and small: shared tokens and primitives, one inline script each, no
// editor bundle. The server authorizes every request; these pages only present.
// Contract: admin.docs.md.
import { designSystemStyles, media } from "./browser-design-system.js";
import { themeBootstrap, themeStyles } from "./browser-theme.js";
import { buttonStyles } from "./browser-button.js";
import { componentStyles } from "./browser-components.js";
import { dropdownGlyphsMarkup, dropdownStyles } from "./browser-dropdown.js";
import { browserChevronDownIcon, browserChevronsUpDownIcon, browserIcons } from "./browser-icons.js";
import { appUrlScript, browserBasePath } from "./browser-app-url.js";

/** Supported Mac app install command (docs/install.md). */
export const MAC_INSTALL_COMMAND = "curl -fsSL https://raw.githubusercontent.com/nikoatwork/jumpyBrain/master/install.sh | bash -s -- --with-app";
const moreIcon = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>';

/** The standalone page frame shared with the Claude setup pages: tokens, primitives, brand header, nonce CSP-safe scripts. */
export function standalonePageShell(nonce: string, basePath: string, title: string, styles: string, body: string, script: string, headerExtra = ""): string {
  if (!/^[A-Za-z0-9_-]+$/.test(nonce)) throw new Error("page nonce must be base64url-safe");
  const base = browserBasePath(basePath);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>${title} · jumpyBrain</title>
  <link rel="icon" type="image/svg+xml" sizes="any" href="${base}/favicon.svg" />
  <script nonce="${nonce}">${themeBootstrap}</script>
  <style nonce="${nonce}">
    ${designSystemStyles}
    ${themeStyles}
    ${buttonStyles}
    ${componentStyles}
    ${dropdownStyles}
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100dvh; font: var(--text-body)/var(--leading-ui) var(--font-ui); background: var(--surface); color: var(--ink); -webkit-font-smoothing: antialiased; }
    :where(button, input, select) { font: inherit; }
    strong { font-weight: var(--weight-semibold); }
    :is(button, a, summary, input, select):focus-visible { outline: var(--focus-outline); outline-offset: var(--focus-offset); }
    [hidden] { display: none !important; }
    h1 { margin: 0; font-size: var(--text-heading); line-height: var(--leading-heading); letter-spacing: var(--tracking-tight); font-weight: var(--weight-semibold); overflow-wrap: anywhere; }
    .top { display: flex; align-items: center; min-height: var(--header-height); padding: 0 var(--space-6); }
    .home-link { color: var(--ink); text-decoration: none; font: var(--weight-regular) var(--text-body)/var(--leading-ui) var(--font-writing); letter-spacing: var(--tracking-brand); padding: var(--space-2) var(--space-1); border-radius: var(--radius-sm); }
    .home-link:hover { background: var(--hover-fill); }
    .brand-jumpy { font-style: italic; }
    .brand-brain { font-weight: var(--weight-writing-bold); }
    .muted { color: var(--ink-soft); }
    ${styles}
  </style>
</head>
<body>
<header class="top"><a class="home-link" href="${base}/"><span class="brand-jumpy">jumpy</span><span class="brand-brain">Brain</span></a>${headerExtra}</header>
${body}
${dropdownGlyphsMarkup(browserChevronDownIcon, browserChevronsUpDownIcon)}
<script nonce="${nonce}">
${appUrlScript(base)}
// The shared dropdown chevron (browser-dropdown.ts prepareDropdown), without the editor bundle.
function prepareDropdown(select) {
  if (!window.CSS?.supports("appearance", "base-select") || select.querySelector(":scope > button")) return;
  const button = document.createElement("button"); button.type = "button"; button.append(document.createElement("selectedcontent"));
  const glyph = document.getElementById("dropdown-glyphs")?.content.querySelector('[data-glyph="down"] > svg');
  if (glyph) button.append(glyph.cloneNode(true));
  select.prepend(button);
}
for (const select of document.querySelectorAll("select.dropdown")) prepareDropdown(select);
${script}
</script>
</body>
</html>`;
}

const adminStyles = String.raw`
  .admin { width: min(var(--measure), calc(100vw - 2 * var(--space-6))); margin: var(--space-8) auto var(--space-16); }
  .admin-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; }
  .eyebrow { margin: 0 0 var(--space-1); color: var(--ink-soft); font-size: var(--text-ui); }
  .admin-head .muted { font-size: var(--text-ui); }
  .admin-meta { display: inline-flex; align-items: baseline; gap: var(--space-2); }
  .gate { margin-top: var(--space-6); max-width: var(--width-dialog-sm); }
  .gate form { display: flex; gap: var(--space-2); }
  .gate input { flex: 1 1 auto; min-width: 0; }
  .invite { display: flex; gap: var(--space-2); margin-top: var(--space-6); }
  .invite input { flex: 1 1 auto; min-width: 0; }
  .invite .dropdown { flex: 0 0 132px; width: 132px; }
  .invite-result { margin-top: var(--space-3); border-color: var(--accent); }
  .invite-result-head { display: flex; align-items: baseline; gap: var(--space-2); flex-wrap: wrap; font-size: var(--text-ui); }
  .invite-result-head .muted { overflow-wrap: anywhere; }
  .invite-result-link { display: flex; gap: var(--space-2); margin-top: var(--space-2); }
  .invite-result-link input { flex: 1 1 auto; min-width: 0; }
  .invite-result[data-blocked="true"] #invite-result-title { color: var(--error-ink); }
  #status { margin-top: var(--space-3); }
  .people { list-style: none; margin: var(--space-6) 0 0; padding: 0; border-top: 1px solid var(--line); }
  .person { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 13rem) 8.5rem var(--control-compact); align-items: center; gap: var(--space-3); min-height: 52px; padding: var(--space-2) 0; border-bottom: 1px solid var(--line); }
  .person-who { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
  .person-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--weight-semibold); }
  .person-state { display: flex; align-items: center; gap: var(--space-2); min-width: 0; color: var(--ink-soft); font-size: var(--text-ui); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .person-state .status-dot { --status-dot-color: var(--ink-faint); }
  .person[data-state="active"] .status-dot { --status-dot-color: var(--status-connected); }
  .person[data-state="pending"] .status-dot { background: transparent; box-shadow: inset 0 0 0 1.5px var(--ink-soft); }
  .person-role { width: 100%; }
  .person-fixed { color: var(--ink-soft); font-size: var(--text-ui); padding: 0 var(--space-2); }
  .person-menu { position: relative; justify-self: end; }
  .person-menu > summary { color: var(--ink-soft); }
  .person-menu .popover { position: absolute; top: calc(100% + var(--space-1)); right: 0; width: max-content; min-width: 200px; }
  .menu-item.button--danger { color: var(--error-ink); }
  .removed { margin-top: var(--space-6); color: var(--ink-soft); font-size: var(--text-ui); }
  .removed summary { cursor: pointer; width: max-content; }
  .removed .person { opacity: var(--opacity-muted); }
  .empty { padding: var(--space-6) 0; color: var(--ink-soft); font-size: var(--text-ui); border-bottom: 1px solid var(--line); }
  dialog p { margin: 0; color: var(--ink-soft); font-size: var(--text-ui); }
  dialog h2 { margin: 0 0 var(--space-2); font-size: var(--text-section); font-weight: var(--weight-semibold); }
  #key-dialog input { width: 100%; margin-top: var(--space-3); }
  @media ${media.narrow} {
    .admin { width: calc(100vw - 2 * var(--space-4)); margin-top: var(--space-4); }
    .top { padding: 0 var(--space-4); }
    .invite { flex-wrap: wrap; }
    .invite input { flex-basis: 100%; }
    .invite .dropdown { flex: 1 1 auto; width: auto; }
    .person { grid-template-columns: minmax(0, 1fr) 8.5rem var(--control-touch); grid-template-areas: "who role menu" "state role menu"; row-gap: 0; }
    .person-who { grid-area: who; } .person-state { grid-area: state; } .person-role, .person-fixed { grid-area: role; } .person-menu { grid-area: menu; }
  }
`;

const adminBody = String.raw`
<main class="admin">
  <p class="eyebrow">Admin</p>
  <div class="admin-head"><h1 id="brain"></h1><span class="admin-meta"><span id="you" class="muted"></span><a id="claude-setup" class="quiet-button quiet-button--plain button--sm" hidden>Connect Claude</a></span></div>
  <section id="signin" class="gate" hidden>
    <form id="signin-form">
      <input id="signin-key" type="password" autocomplete="current-password" placeholder="Admin key" aria-label="Admin key" />
      <button class="button button-primary" type="submit">Sign in</button>
    </form>
    <p id="signin-status" class="status-text" role="status" hidden></p>
  </section>
  <section id="denied" class="gate" hidden>
    <p id="denied-text" class="muted">Admins only.</p>
    <a class="quiet-button" id="denied-back">Back to notes</a>
  </section>
  <section id="manage" hidden>
    <form id="invite" class="invite">
      <input id="invite-name" type="text" maxlength="100" autocomplete="off" placeholder="Name or email" aria-label="Name or email" />
      <select id="invite-role" class="dropdown" aria-label="Access">
        <option value="reader" selected>Can view</option>
        <option value="writer">Can edit</option>
        <option value="admin">Admin</option>
      </select>
      <button id="invite-submit" class="button button-primary" type="submit">Invite</button>
    </form>
    <div id="invite-result" class="invite-result card card--compact" hidden>
      <div class="invite-result-head"><strong id="invite-result-title"></strong><span id="invite-result-meta" class="muted"></span></div>
      <div class="invite-result-link">
        <input id="invite-link" class="input--mono" type="text" readonly aria-label="Invite link" spellcheck="false" />
        <button id="invite-copy" class="quiet-button" type="button">Copy</button>
        <button id="invite-close" class="icon-button" type="button" aria-label="Done" title="Done">${browserIcons.close}</button>
      </div>
    </div>
    <p id="status" class="status-text" role="status" aria-live="polite" hidden></p>
    <ul id="people" class="people" aria-label="People with access"></ul>
    <details id="removed" class="removed" hidden><summary id="removed-label"></summary><ul id="removed-list" class="people" aria-label="Removed"></ul></details>
  </section>
</main>
<dialog id="confirm" class="dialog--sm" aria-labelledby="confirm-title">
  <h2 id="confirm-title"></h2>
  <p id="confirm-text"></p>
  <div class="dialog-actions">
    <button id="confirm-cancel" class="quiet-button" type="button">Cancel</button>
    <button id="confirm-ok" class="button button-primary" type="button"></button>
  </div>
</dialog>
<dialog id="key-dialog" class="dialog--sm" aria-labelledby="key-title">
  <h2 id="key-title"></h2>
  <p>Shown once. For the CLI and agents.</p>
  <input id="key-value" class="input--mono" type="password" readonly aria-label="API key" spellcheck="false" />
  <div class="dialog-actions">
    <button id="key-show" class="quiet-button" type="button">Show</button>
    <button id="key-copy" class="quiet-button" type="button">Copy</button>
    <button id="key-done" class="button button-primary" type="button">Done</button>
  </div>
</dialog>`;

// Mac app only: the local gateway serves this page and forwards its calls to the selected brain with
// this Mac's saved access. Like every app page it registers as a tab, sends its generation with each
// request and confirms brain switches and quitting. Contract: gateway.docs.md (companion control).
const companionStyles = String.raw`
  .top { position: sticky; top: 0; z-index: 1; justify-content: space-between; background: var(--surface); }
  :root[data-native-mac="true"] .top { padding-left: calc((var(--space-16) + var(--space-3)) / var(--native-zoom, 1)); -webkit-app-region: drag; user-select: none; }
  :root[data-native-mac="true"] .top a { -webkit-app-region: no-drag; }
`;
// The native Settings… menu item clicks #open-connection on whichever app page is showing.
const companionHeader = (section: "access" | "mcp") => `<a id="open-connection" class="quiet-button" href="/settings?section=${section}">Settings</a>`;
const companionScript = String.raw`
// The app's Back gesture, mouse button and shortcut call navigation.back() on every page.
const navigation = { back() { document.getElementById("open-connection").click(); } };
const companion = (() => {
  const tabId = crypto.randomUUID(), acknowledged = new Set();
  let current = null, registered = false, stopped = false, timer = 0, settle;
  const ready = new Promise((resolve) => { settle = resolve; });
  async function control(route, body, options) {
    const response = await fetch("/companion/" + route, Object.assign({ method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store" },
      body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}, options || {}));
    const packet = await response.json().catch(() => null);
    if (!response.ok || !packet) { const error = new Error("App session unavailable."); error.status = response.status; throw error; }
    return packet;
  }
  // Another brain was selected: show it. Otherwise (new key, restarted service) this page starts over.
  function leave(next) {
    stopped = true; forget(null);
    location.replace(next.activeId === current.activeId ? location.pathname : "/?brain=" + encodeURIComponent(next.activeId || ""));
  }
  async function confirmSwitch(switchId) {
    // A change already sent settles first, so its answer is not lost.
    for (const end = Date.now() + 10000; busy && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 25));
    await control("ack", { tabId, switchId, ok: !busy });
  }
  function apply(next) {
    if (current && next.generation !== current.generation) { leave(next); return; }
    current = next;
    document.querySelector("main").inert = next.phase === "preparing";
    if (next.phase === "preparing" && next.switchId && !acknowledged.has(next.switchId)) {
      acknowledged.add(next.switchId);
      confirmSwitch(next.switchId).catch(() => {});
    }
  }
  async function poll() {
    let delay = 750;
    try {
      if (!registered) {
        const next = await control("state");
        if (current && next.generation !== current.generation) { leave(next); return; }
        const joined = await control("register", { tabId, generation: next.generation });
        registered = true; apply(joined); settle(joined.active);
      } else apply(await control("poll", { tabId, generation: current.generation }));
    } catch (error) {
      if ([401, 403].includes(error.status)) { stopped = true; forget(null); explain("This window’s session ended. Quit and reopen jumpyBrain."); return; }
      // Register again: a restarted service no longer knows this tab.
      if (error.status === 409) registered = false;
      delay = 2000;
    }
    if (!stopped) timer = setTimeout(poll, delay);
  }
  window.addEventListener("pagehide", () => {
    stopped = true; clearTimeout(timer);
    if (registered) control("unregister", { tabId, generation: current.generation }, { keepalive: true }).catch(() => {});
  });
  window.addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
  return { ready, start: poll, headers: () => ({ "X-Companion-Generation": String(current.generation), "X-Companion-Tab": tabId }) };
})();
`;

// Hosted pages use the browser session. In the app the gateway adds the saved credentials.
// Pages provide busy, forget() and explain() for the companion's switch and session lifecycle.
const accountTransport = String.raw`
const identity = !companion && typeof BroadcastChannel === "function" ? new BroadcastChannel("jumpybrain.browser.identity.v2" + appBasePath) : null;

async function api(path, init) {
  const options = Object.assign({ credentials: "same-origin", cache: "no-store" }, init || {});
  if (companion) options.headers = Object.assign({}, options.headers, companion.headers());
  const response = await fetch(appUrl(path), options);
  let body = null; try { body = await response.json(); } catch {}
  if (!response.ok) { const error = new Error(body && body.error && body.error.message || "Request failed."); error.status = response.status; error.code = body && body.error && body.error.code; throw error; }
  return body;
}
`;

export function accountPageShell(nonce: string, options: { basePath?: string; companion?: boolean }, section: "access" | "mcp", title: string, styles: string, body: string, script: string): string {
  return options.companion
    ? standalonePageShell(nonce, "", title, styles + companionStyles, body, companionScript + accountTransport + script, companionHeader(section))
    : standalonePageShell(nonce, options.basePath ?? "", title, styles, body, "const companion = null;" + accountTransport + script);
}

// Plain script, no template literals: it is embedded in a String.raw template.
// `companion` is the Mac app transport above, or null on a hosted brain's own page.
const adminScript = String.raw`
const $ = (id) => document.getElementById(id);
const ROLE = { reader: "Can view", writer: "Can edit", admin: "Admin" };
const ROLE_EFFECT = { reader: "can only view", writer: "can view and edit", admin: "can edit and manage access" };
// The brain's own address: this page's on a hosted brain, the saved connection's in the Mac app.
let address = "";
function nameBrain(url) { address = url.replace(/\/+$/, ""); const brain = address.replace(/^https?:\/\//, ""); $("brain").textContent = brain; document.title = "Admin · " + brain; }
if (!companion) nameBrain(location.origin + appBasePath);
// Nothing to manage here: one sentence and one way on.
function explain(text, label, href) { $("denied-text").textContent = text; $("denied-back").textContent = label || "Back to notes"; $("denied-back").href = href || appUrl("/"); view("denied"); }
// Secrets live only in this page's memory: an invite link or API key from this visit can be copied again.
const links = new Map(), keys = new Map();
let packet = null, busy = false, pendingInvite = null, shownInvite = null, shownPrincipal = undefined, epoch = 0; // undefined: not checked yet; null: signed out.
// A reply that arrives after the signed-in admin changed is dropped, secrets included.
const still = () => { const at = epoch; return () => at === epoch; };
const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
function say(text, error) { const status = $("status"); status.textContent = text || ""; status.dataset.error = String(Boolean(error)); status.hidden = !text; }
function problem(error) {
  const code = error && error.code;
  if (error && error.status === 401) return "Signed out. Reload to sign in.";
  return ({ admin_required: "Admins only.", cannot_change_current: "You can’t change your own access.", cannot_revoke_current: "You can’t remove yourself.",
    cannot_replace_current: "You’re signed in with this key. Sign in another way to replace it.", credential_limit: "Access limit reached. Remove someone first.",
    invite_limit: "Too many open invites. Cancel some first.", request_used: "Removed meanwhile. Invite again to restore access.", invalid_credential: "Use a name up to 100 characters.", not_found: "Already removed. Reloaded." })[code]
    || "That didn’t work. Check the connection and try again.";
}
const day = 86400000;
function shortDate(value) { return new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short" }); }
function ago(value) {
  const time = Date.parse(value); if (!Number.isFinite(time)) return "";
  const days = Math.floor((Date.now() - time) / day);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : days < 7 ? days + " days ago" : shortDate(value);
}
function inviteUrl(code) { return address + "/invite#" + code; }

function confirmAction(title, text, action, danger) {
  return new Promise((resolve) => {
    const dialog = $("confirm"), ok = $("confirm-ok");
    $("confirm-title").textContent = title; $("confirm-text").textContent = text; ok.textContent = action;
    ok.classList.toggle("button--danger", Boolean(danger));
    const done = (value) => { dialog.close(); ok.onclick = null; $("confirm-cancel").onclick = null; dialog.oncancel = null; resolve(value); };
    ok.onclick = () => done(true); $("confirm-cancel").onclick = () => done(false); dialog.oncancel = (event) => { event.preventDefault(); done(false); };
    dialog.showModal(); $("confirm-cancel").focus();
  });
}
async function copyText(text) { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } }

function showInvite(person, link, expiresAt, copied) {
  // Shown only while the link still belongs to this visit's admin (the clipboard wait can outlast a sign-in change).
  if (links.get(person.id)?.link !== link) return;
  const result = $("invite-result");
  shownInvite = person.id; result.hidden = false; result.dataset.blocked = String(!copied);
  $("invite-result-title").textContent = copied ? "Link copied" : "Copy this link";
  $("invite-result-meta").textContent = person.name + " · " + ROLE[person.role] + " · expires " + shortDate(expiresAt);
  $("invite-link").value = link;
  if (!copied) { $("invite-link").focus(); $("invite-link").select(); }
}
$("invite-copy").addEventListener("click", async () => {
  const copied = await copyText($("invite-link").value);
  $("invite-result").dataset.blocked = String(!copied);
  $("invite-result-title").textContent = copied ? "Link copied" : "Copy this link";
  if (!copied) { $("invite-link").focus(); $("invite-link").select(); }
});
$("invite-close").addEventListener("click", () => { $("invite-result").hidden = true; $("invite-name").focus(); });
$("invite-link").addEventListener("focus", () => $("invite-link").select());

$("invite").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = $("invite-name").value.trim(), role = $("invite-role").value;
  if (busy || !name) { $("invite-name").focus(); return; }
  // A retry of the same invite (lost response) reuses its request ID, so the server adds no second person.
  if (!pendingInvite || pendingInvite.name !== name || pendingInvite.role !== role) pendingInvite = { name, role, requestId: crypto.randomUUID() };
  busy = true; $("invite-submit").setAttribute("aria-busy", "true"); render(); say("");
  try {
    const fresh = still(), result = await api("/access/people", json("POST", pendingInvite));
    if (!fresh()) return;
    // Keep the request ID until the reply is complete: a cut-off body is a retry, not a new person.
    const link = inviteUrl(result.invite.code);
    pendingInvite = null;
    links.set(result.person.id, { link, expiresAt: result.invite.expiresAt });
    if (result.token) keys.set(result.person.id, result.token);
    $("invite-name").value = ""; $("invite-role").value = "reader";
    showInvite(result.person, link, result.invite.expiresAt, await copyText(link));
  } catch (error) { if (error.code === "request_used") pendingInvite = null; say(problem(error), true); }
  finally { busy = false; $("invite-submit").removeAttribute("aria-busy"); await load(); }
});

function stateOf(person) {
  if (person.revokedAt) return { state: "removed", text: "Removed " + shortDate(person.revokedAt) };
  const used = person.lastUsedAt ? (person.lastUsedApproximate ? "~" : "") + "Active " + ago(person.lastUsedAt) : "";
  if (person.invite && !used) return { state: "pending", text: "Invited · expires " + shortDate(person.invite.expiresAt) };
  if (used) return { state: "active", text: used + (person.invite ? " · link open" : ""), title: person.lastUsedApproximate ? "Browser use only. App and CLI use counts from now on." : "" };
  return { state: "idle", text: "Not used yet" };
}
function menuItem(label, run, danger) {
  const item = document.createElement("button"); item.type = "button"; item.className = "menu-item" + (danger ? " button--danger" : ""); item.textContent = label;
  item.setAttribute("role", "menuitem");
  item.addEventListener("click", (event) => { event.currentTarget.closest("details").open = false; void run(); });
  return item;
}
function row(person, you) {
  const item = document.createElement("li"), info = stateOf(person);
  item.className = "person"; item.dataset.state = info.state; item.dataset.id = person.id;
  const who = document.createElement("div"); who.className = "person-who";
  const name = document.createElement("span"); name.className = "person-name"; name.textContent = person.name; name.title = person.name;
  who.append(name);
  if (you) { const badge = document.createElement("span"); badge.className = "badge"; badge.textContent = "You"; who.append(badge); }
  const state = document.createElement("span"); state.className = "person-state";
  const dot = document.createElement("span"); dot.className = "status-dot"; state.append(dot, info.text);
  if (info.title) state.title = info.title;
  item.append(who, state);
  if (person.revokedAt) { const fixed = document.createElement("span"); fixed.className = "person-fixed"; fixed.textContent = ROLE[person.role]; item.append(fixed); return item; }
  const select = document.createElement("select"); select.className = "dropdown dropdown--quiet person-role"; select.setAttribute("aria-label", "Access for " + person.name);
  for (const value of ["reader", "writer", "admin"]) { const option = document.createElement("option"); option.value = value; option.textContent = ROLE[value]; select.append(option); }
  prepareDropdown(select);
  select.value = person.role; select.disabled = busy || you;
  if (you) select.title = "You can’t change your own access.";
  select.addEventListener("change", () => void changeRole(person, select));
  item.append(select);
  const menu = document.createElement("details"); menu.className = "person-menu";
  const summary = document.createElement("summary"); summary.className = "icon-button"; summary.setAttribute("aria-label", "More for " + person.name); summary.title = "More";
  summary.innerHTML = ${JSON.stringify(moreIcon)};
  const list = document.createElement("div"); list.className = "popover popover--menu"; list.setAttribute("role", "menu");
  const link = links.get(person.id);
  if (person.invite && link) list.append(menuItem("Copy invite link", async () => showInvite(person, link.link, link.expiresAt, await copyText(link.link))));
  list.append(menuItem(person.invite ? "New invite link" : "Invite link", () => newLink(person)));
  if (person.invite) list.append(menuItem("Cancel invite", () => cancelInvite(person)));
  // Devices are browsers and Mac apps plus connected Claude apps (older servers report no claudeApps).
  const signedIn = person.devices.length + (Number.isSafeInteger(person.claudeApps) && person.claudeApps > 0 ? person.claudeApps : 0);
  if (signedIn) list.append(menuItem("Sign out " + (signedIn === 1 ? "1 device" : signedIn + " devices"), () => signOut(person)));
  const separator = () => { const line = document.createElement("hr"); line.className = "menu-separator"; return line; };
  list.append(separator());
  if (keys.has(person.id)) list.append(menuItem("Copy API key", () => showKey(person, keys.get(person.id))));
  list.append(menuItem("Replace API key", () => replaceKey(person)));
  if (!you) { list.append(separator()); list.append(menuItem("Remove access", () => remove(person), true)); }
  menu.append(summary, list);
  menu.addEventListener("toggle", () => { if (menu.open) for (const other of document.querySelectorAll(".person-menu[open]")) if (other !== menu) other.open = false; });
  item.append(menu);
  return item;
}
function operatorRow() {
  const item = document.createElement("li"); item.className = "person"; item.dataset.state = "active";
  const who = document.createElement("div"); who.className = "person-who";
  const name = document.createElement("span"); name.className = "person-name"; name.textContent = "Setup key";
  const badge = document.createElement("span"); badge.className = "badge"; badge.textContent = "You";
  who.append(name, badge);
  const state = document.createElement("span"); state.className = "person-state"; const dot = document.createElement("span"); dot.className = "status-dot"; state.append(dot, "Server config");
  state.title = "Set where the server runs. Not editable here.";
  const fixed = document.createElement("span"); fixed.className = "person-fixed"; fixed.textContent = "Admin";
  item.append(who, state, fixed);
  return item;
}
function render() {
  $("invite-name").disabled = $("invite-role").disabled = $("invite-submit").disabled = busy;
  if (!packet) return;
  // A link from this visit counts only while it is still the person's open invite (another tab may have replaced it).
  for (const person of packet.people) { const link = links.get(person.id); if (link && (person.revokedAt || !person.invite || person.invite.expiresAt !== link.expiresAt)) links.delete(person.id); }
  // The shown invite follows its person: gone once the link is cancelled or the person removed.
  const shown = packet.people.find((person) => person.id === shownInvite && person.invite && !person.revokedAt);
  if (!shown || !links.has(shown.id)) $("invite-result").hidden = true;
  else $("invite-result-meta").textContent = shown.name + " · " + ROLE[shown.role] + " · expires " + shortDate(links.get(shown.id).expiresAt);
  const active = packet.people.filter((person) => !person.revokedAt), removed = packet.people.filter((person) => person.revokedAt);
  active.sort((a, b) => (b.id === packet.you) - (a.id === packet.you) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const rows = active.map((person) => row(person, person.id === packet.you));
  if (packet.operator) rows.unshift(operatorRow());
  if (!rows.length) { const empty = document.createElement("li"); empty.className = "empty"; empty.textContent = "No one yet."; rows.push(empty); }
  $("people").replaceChildren(...rows);
  $("removed").hidden = !removed.length;
  $("removed-label").textContent = "Removed (" + removed.length + ")";
  $("removed-list").replaceChildren(...removed.sort((a, b) => Date.parse(b.revokedAt) - Date.parse(a.revokedAt)).map((person) => row(person, false)));
}
async function mutate(work, done) {
  if (busy) return; busy = true; render(); say("");
  try { await work(); if (done) say(done); } catch (error) { say(problem(error), true); }
  finally { busy = false; await load(); }
}
async function changeRole(person, select) {
  const role = select.value;
  if (!(await confirmAction("Change " + person.name + " to " + ROLE[role] + "?", person.name + " " + ROLE_EFFECT[role] + ". Applies now on every device.", "Change"))) { select.value = person.role; return; }
  await mutate(() => api("/access/" + person.id, json("PATCH", { role })), person.name + " · " + ROLE[role]);
}
async function newLink(person) {
  if (person.invite && !(await confirmAction("Replace invite link?", "The current link stops working.", "Replace"))) return;
  await mutate(async () => {
    const fresh = still(), result = await api("/access/" + person.id + "/invites", { method: "POST" });
    if (!fresh()) return;
    const link = inviteUrl(result.code); links.set(person.id, { link, expiresAt: result.expiresAt });
    showInvite(person, link, result.expiresAt, await copyText(link));
  });
}
async function cancelInvite(person) {
  if (!(await confirmAction("Cancel invite?", "The link stops working.", "Cancel invite", true))) return;
  await mutate(async () => { await api("/access/" + person.id + "/invites", { method: "DELETE" }); links.delete(person.id); }, "Invite cancelled");
}
async function signOut(person) {
  if (!(await confirmAction("Sign out " + person.name + "?", "Browsers and the Mac app sign out, Claude apps disconnect, open invites stop. The API key keeps working.", "Sign out", true))) return;
  await mutate(() => api("/access/" + person.id + "/sessions", { method: "DELETE" }), "Signed out");
}
async function replaceKey(person) {
  if (!(await confirmAction("Replace API key?", "The old key stops working now and Claude apps disconnect. Signed-in browsers and the Mac app stay signed in.", "Replace", true))) return;
  await mutate(async () => { const fresh = still(), result = await api("/access/" + person.id + "/key", { method: "POST" }); if (!fresh()) return; keys.set(person.id, result.token); showKey(person, result.token); });
}
async function remove(person) {
  if (!(await confirmAction("Remove " + person.name + "?", "Access ends now on every device. Open invites stop working.", "Remove", true))) return;
  await mutate(async () => { await api("/access/" + person.id, { method: "DELETE" }); links.delete(person.id); keys.delete(person.id); }, person.name + " removed");
}
function showKey(person, token) {
  $("key-title").textContent = "API key · " + person.name;
  $("key-value").value = token; $("key-value").type = "password"; $("key-show").textContent = "Show";
  $("key-dialog").showModal(); $("key-copy").focus();
}
$("key-show").addEventListener("click", () => { const field = $("key-value"); field.type = field.type === "password" ? "text" : "password"; $("key-show").textContent = field.type === "password" ? "Show" : "Hide"; });
$("key-copy").addEventListener("click", async () => {
  const copied = await copyText($("key-value").value);
  $("key-copy").textContent = copied ? "Copied" : "Select and copy";
  if (!copied) { $("key-value").type = "text"; $("key-show").textContent = "Hide"; $("key-value").select(); }
  setTimeout(() => { $("key-copy").textContent = "Copy"; }, 1600);
});
$("key-done").addEventListener("click", () => { $("key-dialog").close(); $("key-value").value = ""; });
$("key-dialog").addEventListener("close", () => { $("key-value").value = ""; });
document.addEventListener("click", (event) => { for (const menu of document.querySelectorAll(".person-menu[open]")) if (!menu.contains(event.target)) menu.open = false; });
document.addEventListener("keydown", (event) => { if (event.key === "Escape") for (const menu of document.querySelectorAll(".person-menu[open]")) { menu.open = false; menu.querySelector("summary").focus(); } });

function view(name) {
  for (const id of ["signin", "denied", "manage"]) $(id).hidden = id !== name;
  $("claude-setup").hidden = name !== "manage";
  $("claude-setup").href = appUrl("/admin/claude");
}
// Links and keys shown this visit belong to the admin who made them: drop them when the identity changes.
function forget(principalId) {
  if (shownPrincipal === principalId) return;
  shownPrincipal = principalId; epoch++; links.clear(); keys.clear(); pendingInvite = null; shownInvite = null; packet = null;
  $("invite-result").hidden = true; $("invite-link").value = ""; $("people").replaceChildren(); $("removed-list").replaceChildren();
  if ($("key-dialog").open) $("key-dialog").close();
  if ($("confirm").open) $("confirm-cancel").click();
}
let loads = 0;
async function load() {
  // Only the latest load may render: an older reply could belong to the previous admin.
  const run = ++loads, latest = () => run === loads;
  let who;
  try { who = await api("/capabilities"); }
  catch (error) {
    if (!latest()) return;
    if (companion && (error.status === 401 || error.code === "credential_unavailable")) { forget(null); $("you").textContent = ""; explain("This Mac’s access no longer works.", "Open Settings", "/settings"); return; }
    if (error.status === 401) { forget(null); $("you").textContent = ""; view("signin"); $("signin-key").focus(); return; }
    say(problem(error), true); view("manage"); return;
  }
  if (!latest()) return;
  const principal = who && who.principal;
  $("you").textContent = principal ? principal.name + " · " + (ROLE[principal.role] || principal.role) : "";
  if (!principal || !(who.capabilities || []).includes("manage_access")) { forget(null); explain("Admins only."); return; }
  forget(principal.id);
  view("manage");
  try { const people = await api("/access/people"); if (latest()) { packet = people; render(); } }
  catch (error) {
    if (!latest()) return;
    // The app can be newer than the brain's server.
    if (companion && error.status === 404) { explain("Update jumpyBrain on this server to manage people here.", "Access keys", "/settings?section=access"); return; }
    say(problem(error), true);
  }
}
$("signin-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const key = $("signin-key").value.trim(), status = $("signin-status");
  if (!key) return;
  status.hidden = true;
  try {
    const response = await fetch(appUrl("/session"), { headers: { Authorization: "Bearer " + key }, credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error();
    const principal = (await response.json().catch(() => null))?.principal || null;
    $("signin-key").value = ""; identity?.postMessage({ principalId: principal?.id || null, principal }); await load();
  } catch { status.textContent = "That key didn’t work."; status.dataset.error = "true"; status.hidden = false; }
});
// Signing in or out in another tab of this brain re-checks who this page is for.
if (identity) identity.onmessage = (event) => {
  const id = (event.data && event.data.principalId) || null;
  if (id === null || id !== shownPrincipal) { forget(id); view("none"); void load(); }
};
if (companion) {
  void companion.ready.then((profile) => {
    if (profile && profile.kind === "remote") { nameBrain(profile.url); void load(); return; }
    $("brain").textContent = profile ? profile.name : "";
    explain(profile ? "This brain is a folder on this Mac. Only you have access." : "Choose a brain first.", profile ? "" : "Open Settings", profile ? "" : "/settings");
  });
  void companion.start();
} else void load();
`;

/** `companion` renders the page for the Mac app's local gateway, which manages the selected remote brain. */
export function adminPageHtml(nonce: string, options: { basePath?: string; companion?: boolean } = {}): string {
  return accountPageShell(nonce, options, "access", "Admin", adminStyles, adminBody, adminScript);
}

const inviteStyles = String.raw`
  .landing { width: min(var(--width-dialog-sm), calc(100vw - 2 * var(--space-6))); margin: 12vh auto var(--space-16); }
  .landing .eyebrow { margin: 0 0 var(--space-1); color: var(--ink-soft); font-size: var(--text-ui); }
  .landing h1 { font-size: var(--text-display); }
  .actions { display: grid; gap: var(--space-2); margin-top: var(--space-6); }
  .actions .button, .actions .quiet-button { width: 100%; min-height: var(--control-touch); }
  .after { margin-top: var(--space-4); font-size: var(--text-ui); }
  .after p { margin: 0; color: var(--ink-soft); }
  .install { display: flex; gap: var(--space-2); margin-top: var(--space-2); }
  .install input { flex: 1 1 auto; min-width: 0; }
  .more { margin-top: var(--space-6); color: var(--ink-soft); font-size: var(--text-ui); }
  .more summary { cursor: pointer; width: max-content; }
  .more p { margin: var(--space-2) 0 0; }
  .more code { font: var(--text-caption)/var(--leading-code) var(--font-mono); overflow-wrap: anywhere; }
  @media ${media.narrow} { .landing { margin-top: var(--space-8); width: calc(100vw - 2 * var(--space-4)); } }
`;

const inviteBody = String.raw`
<main class="landing">
  <p class="eyebrow">You’re invited to</p>
  <h1 id="brain"></h1>
  <div id="ready">
    <div class="actions">
      <button id="open-app" class="button button-primary" type="button">Open in Mac app</button>
      <button id="open-browser" class="quiet-button quiet-button--plain" type="button">Continue in browser</button>
    </div>
    <div id="after" class="after" hidden>
      <p id="after-text">No app yet? Install it, then open this link again.</p>
      <div class="install">
        <input id="install-command" class="input--mono" type="text" readonly aria-label="Install command" spellcheck="false" value="${MAC_INSTALL_COMMAND}" />
        <button id="install-copy" class="quiet-button" type="button">Copy</button>
      </div>
    </div>
    <details class="more">
      <summary>CLI or agent</summary>
      <p>Ask your admin for an API key, then run:</p>
      <p><code id="cli-command"></code></p>
    </details>
  </div>
  <div id="gone" hidden>
    <p class="status-text" data-error="true" id="gone-text">This link no longer works. Ask for a new one.</p>
    <div class="actions"><a id="gone-home" class="quiet-button">Open brain</a></div>
  </div>
</main>`;

const inviteScript = String.raw`
const $ = (id) => document.getElementById(id);
const brain = location.host + appBasePath, address = location.origin + appBasePath;
$("brain").textContent = brain;
document.title = brain + " · jumpyBrain";
$("cli-command").textContent = "JUMPYBRAIN_API_KEY=<key> jumpybrain status --target-url " + address;
$("gone-home").href = appUrl("/");
// The code stays in the fragment: never sent with a request URL, never in a referrer. It keeps
// the page reusable after installing the app, until the invite is used.
const code = location.hash.replace(/^#/, "");
const valid = /^jbi_[A-Za-z0-9_-]{43}$/.test(code);
const mac = /Mac/.test(navigator.platform || navigator.userAgent) && !/iPhone|iPad/.test(navigator.userAgent);
function gone() { $("ready").hidden = true; $("gone").hidden = false; }
if (!valid) gone();
// Elsewhere the browser comes first; the Mac app stays available.
if (!mac) { const actions = $("open-app").parentElement; actions.prepend($("open-browser")); $("open-browser").className = "button button-primary"; $("open-app").className = "quiet-button quiet-button--plain"; }
$("open-browser").addEventListener("click", () => { location.href = appUrl("/") + "#invite=" + encodeURIComponent(code); });
$("open-app").addEventListener("click", async () => {
  const button = $("open-app");
  button.disabled = true; button.textContent = "Opening…";
  try {
    const response = await fetch(appUrl("/session/invite/handoff"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }), cache: "no-store", credentials: "omit" });
    if (response.status === 410) { gone(); return; }
    if (!response.ok) throw new Error();
    const grant = await response.json();
    location.href = "jumpybrain://invite?server=" + encodeURIComponent(address) + "&handoff=" + encodeURIComponent(grant.handoff);
    $("after").hidden = false;
  } catch { $("after-text").textContent = "Couldn’t reach the brain. Try again."; $("after").hidden = false; }
  finally { setTimeout(() => { button.disabled = false; button.textContent = "Open in Mac app"; }, 1500); }
});
$("install-copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("install-command").value); $("install-copy").textContent = "Copied"; }
  catch { $("install-command").select(); }
  setTimeout(() => { $("install-copy").textContent = "Copy"; }, 1600);
});
$("install-command").addEventListener("focus", () => $("install-command").select());
`;

export function invitePageHtml(nonce: string, options: { basePath?: string } = {}): string {
  return standalonePageShell(nonce, options.basePath ?? "", "Invite", inviteStyles, inviteBody, inviteScript);
}
