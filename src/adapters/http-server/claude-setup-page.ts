// Claude setup pages for a hosted brain: `/admin/claude` (admins: the connector URL and short
// steps per Claude surface, to send to people) and `/claude` (any signed-in person: their role,
// what Claude can do for them, their steps and their connected Claude apps). Content-free like
// `/admin`: the shared page frame, one small inline script, no editor bundle; the server
// authorizes every request. Contract: admin.docs.md#claude-setup-pages.
import { media } from "./browser-design-system.js";
import { accountPageShell } from "./admin-page.js";

/** Name Claude Code gives the server in `claude mcp add`; people can pick another. */
export const CLAUDE_CODE_SERVER_NAME = "jumpybrain";
const ORG_CONNECTORS_URL = "https://claude.ai/admin-settings/connectors";
const CONNECTORS_URL = "https://claude.ai/customize/connectors";
const external = (href: string, label: string) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;

const styles = String.raw`
  .claude-page { width: min(var(--measure), calc(100vw - 2 * var(--space-6))); margin: var(--space-8) auto var(--space-16); }
  .eyebrow { margin: 0 0 var(--space-1); color: var(--ink-soft); font-size: var(--text-ui); }
  .page-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; }
  .page-meta { display: inline-flex; align-items: baseline; gap: var(--space-2); font-size: var(--text-ui); }
  .gate { margin-top: var(--space-6); max-width: var(--width-dialog-sm); }
  .gate form { display: flex; gap: var(--space-2); }
  .gate input { flex: 1 1 auto; min-width: 0; }
  .lead { margin: var(--space-4) 0 0; }
  .block { margin-top: var(--space-8); }
  .block h2 { margin: 0; font-size: var(--text-section); font-weight: var(--weight-semibold); }
  .copy-row { display: flex; gap: var(--space-2); margin-top: var(--space-2); }
  .copy-row input { flex: 1 1 auto; min-width: 0; }
  .callout { margin-top: var(--space-3); }
  .steps { display: grid; gap: var(--space-1); margin: var(--space-2) 0 0; padding-left: var(--space-5); color: var(--ink-soft); font-size: var(--text-ui); }
  .steps strong, .steps a { color: var(--ink); }
  .note { margin: var(--space-2) 0 0; color: var(--ink-soft); font-size: var(--text-ui); }
  .share-label { display: block; margin-top: var(--space-4); }
  code { font: var(--text-caption)/var(--leading-code) var(--font-mono); }
  .more { margin-top: var(--space-3); color: var(--ink-soft); font-size: var(--text-ui); }
  .more summary { cursor: pointer; width: max-content; }
  .grants { list-style: none; margin: var(--space-3) 0 0; padding: 0; border-top: 1px solid var(--line); }
  .grant { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); min-height: 52px; padding: var(--space-2) 0; border-bottom: 1px solid var(--line); }
  .grant-who { display: grid; min-width: 0; }
  .grant-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--weight-semibold); }
  .grant-meta { color: var(--ink-soft); font-size: var(--text-ui); }
  .grant .button--danger { color: var(--error-ink); }
  .grants .empty { padding: var(--space-4) 0; color: var(--ink-soft); font-size: var(--text-ui); border-bottom: 1px solid var(--line); }
  dialog p { margin: 0; color: var(--ink-soft); font-size: var(--text-ui); }
  dialog h2 { margin: 0 0 var(--space-2); font-size: var(--text-section); font-weight: var(--weight-semibold); }
  @media ${media.narrow} {
    .claude-page { width: calc(100vw - 2 * var(--space-4)); margin-top: var(--space-4); }
    .top { padding: 0 var(--space-4); }
  }
`;

const copyRow = (id: string, label: string) => `<div class="copy-row">
      <input id="${id}" class="input--mono" type="text" readonly aria-label="${label}" spellcheck="false" />
      <button class="quiet-button" type="button" data-copy="${id}">Copy</button>
    </div>`;

function body(kind: "admin" | "person"): string {
  const admin = kind === "admin";
  const desktopSteps = admin
    ? `<li><strong>Team or Enterprise:</strong> an owner adds it once under ${external(ORG_CONNECTORS_URL, "Organization settings → Connectors")} → <strong>Add</strong> → <strong>Custom</strong> → <strong>Web</strong>. Paste the URL, keep OAuth, <strong>Add</strong>.</li>
      <li><strong>Pro or Max:</strong> each person adds it under ${external(CONNECTORS_URL, "Connectors")} → <strong>Add</strong> → <strong>Add custom connector</strong>.</li>
      <li>Each person clicks <strong>Connect</strong> and signs in to this brain.</li>`
    : `<li>Open ${external(CONNECTORS_URL, "Connectors")}. If your organization added this brain, find it under <strong>Custom</strong>. Otherwise <strong>Add</strong> → <strong>Add custom connector</strong>, paste the URL, <strong>Add</strong>.</li>
      <li>Click <strong>Connect</strong> and sign in here.</li>`;
  return String.raw`
<main class="claude-page">
  <p class="eyebrow">${admin ? "Admin · Claude" : "Claude"}</p>
  <div class="page-head"><h1 id="brain"></h1><span class="page-meta"><span id="you" class="muted"></span><a id="other-page" class="quiet-button quiet-button--plain button--sm" hidden>${admin ? "Your setup" : "Set up for everyone"}</a></span></div>
  <section id="signin" class="gate" hidden>
    <form id="signin-form">
      <input id="signin-key" type="password" autocomplete="current-password" placeholder="${admin ? "Admin key" : "Access key"}" aria-label="${admin ? "Admin key" : "Access key"}" />
      <button class="button button-primary" type="submit">Sign in</button>
    </form>
    <p id="signin-status" class="status-text" role="status" hidden></p>
  </section>
  <section id="denied" class="gate" hidden>
    <p id="denied-text" class="muted"></p>
    <a class="quiet-button" id="denied-link"></a>
  </section>
  <section id="setup" hidden>
    ${admin ? "" : '<p id="can" class="lead"></p>'}
    <div class="block">
      <label class="field-label" for="connector-url">Connector URL</label>
      ${copyRow("connector-url", "Connector URL")}
      <p id="reach" class="callout callout--warning" hidden><span>claude.ai and Claude Desktop connect from Anthropic’s cloud: they need this brain at a public HTTPS address without a port. Claude Code works wherever this address does.</span></p>
    </div>
    <div class="block">
      <h2>claude.ai and Claude Desktop</h2>
      <ol class="steps">
      ${desktopSteps}
      </ol>
    </div>
    <div class="block">
      <h2>Claude Code</h2>
      ${copyRow("code-command", "Claude Code command")}
      <p class="note">Then sign in from a Claude Code session: run <code>/mcp</code>.</p>
      ${admin ? `<details class="more"><summary>With an API key instead</summary>${copyRow("header-command", "Claude Code command with an API key")}</details>` : ""}
    </div>
    ${admin ? String.raw`<div class="block">
      <p class="note">Claude can do what each person’s role allows: Can view searches and reads, Can edit and Admin also save notes.</p>
      <label class="field-label share-label" for="personal-url">Personal setup page · send to people</label>
      ${copyRow("personal-url", "Personal setup page")}
    </div>` : String.raw`<div class="block">
      <h2>Connected Claude apps</h2>
      <ul id="grants" class="grants" aria-label="Connected Claude apps"></ul>
      <p id="grants-status" class="status-text" role="status" aria-live="polite" hidden></p>
    </div>`}
  </section>
</main>
${admin ? "" : String.raw`<dialog id="confirm" class="dialog--sm" aria-labelledby="confirm-title">
  <h2 id="confirm-title"></h2>
  <p>Claude loses access to this brain until you connect it again.</p>
  <div class="dialog-actions">
    <button id="confirm-cancel" class="quiet-button" type="button">Cancel</button>
    <button id="confirm-ok" class="button button-primary button--danger" type="button">Disconnect</button>
  </div>
</dialog>`}`;
}

// Plain script, no template literals: it is embedded in a String.raw template.
const commonScript = String.raw`
const $ = (id) => document.getElementById(id);
const ROLE = { reader: "Can view", writer: "Can edit", admin: "Admin" };
// Only put the brain's own HTTP(S) address into links and commands. The gateway is never a connector.
function showAddress(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return false;
  const address = (url.origin + url.pathname).replace(/\/+$/, "");
  const brain = address.replace(/^https?:\/\//, ""), connector = address + "/mcp";
  $("brain").textContent = brain; document.title = PAGE.title + " · " + brain;
  // A path prefix may include shell metacharacters. Keep the URL a single literal argument.
  const argument = /^[a-zA-Z0-9._~:/@%+=,-]+$/.test(connector) ? connector : "'" + connector.replaceAll("'", "'\\''") + "'";
  const command = "claude mcp add --transport http --scope user " + PAGE.serverName + " " + argument;
  const fills = { "connector-url": connector, "code-command": command, "header-command": command + ' --header "Authorization: Bearer <your access key>"', "personal-url": address + "/claude" };
  for (const id in fills) if ($(id)) $(id).value = fills[id];
  $("reach").hidden = publicHttps(connector);
  return true;
}
// claude.ai and Desktop reach the brain from Anthropic's cloud over HTTPS on the standard port.
function publicHttps(url) {
  try { const u = new URL(url), host = u.hostname; return u.protocol === "https:" && !u.port && host.includes(".") && !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)|\.(local|internal|lan|localhost)$/.test(host); }
  catch { return false; }
}
async function copyText(text) { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } }
for (const button of document.querySelectorAll("[data-copy]")) button.addEventListener("click", async () => {
  const field = $(button.dataset.copy), copied = await copyText(field.value);
  button.textContent = copied ? "Copied" : "Select and copy";
  if (!copied) { field.focus(); field.select(); }
  setTimeout(() => { button.textContent = "Copy"; }, 1600);
});
for (const field of document.querySelectorAll(".copy-row input")) field.addEventListener("focus", () => field.select());
function view(name) { for (const id of ["signin", "denied", "setup"]) $(id).hidden = id !== name; }
function explain(text, label = "Back to notes", href = appUrl("/")) { $("denied-text").textContent = text; $("denied-link").textContent = label; $("denied-link").href = href; view("denied"); }
let loads = 0, busy = false;
function forget() {
  loads++;
  $("you").textContent = ""; $("other-page").hidden = true; view("none");
  if ($("confirm")?.open) $("confirm-cancel").click();
  $("grants")?.replaceChildren();
  if ($("grants-status")) $("grants-status").hidden = true;
}
async function load(profile) {
  // Only the latest load renders: an older reply could belong to someone who signed out meanwhile.
  const run = ++loads, latest = () => run === loads;
  let who;
  try { who = await api("/capabilities"); }
  catch (error) {
    if (!latest()) return;
    forget();
    if (companion && (error.status === 401 || error.code === "credential_unavailable")) explain("This Mac’s access no longer works.", "Open Settings", "/settings");
    else if (error.status === 401) { view("signin"); $("signin-key").focus(); }
    else explain("Couldn’t reach the brain. Reload to try again.");
    return;
  }
  if (!latest()) return;
  const principal = who && who.principal, capabilities = (who && who.capabilities) || [];
  if (companion) {
    if (!who?.mcp) { explain("Update jumpyBrain on this server to connect Claude.", "Open Settings", "/settings?section=mcp"); return; }
    if (!principal) { explain("This Mac’s access no longer works.", "Open Settings", "/settings"); return; }
    if (!showAddress(who.mcp.publicBaseUrl ?? profile.url)) { explain("Check the public address on this server."); return; }
  }
  if (!principal) { forget(); view("signin"); return; }
  $("you").textContent = principal.name + " · " + (ROLE[principal.role] || principal.role);
  ready(principal, capabilities, latest);
}
if (!companion) $("signin-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const key = $("signin-key").value.trim(), status = $("signin-status");
  if (!key) return;
  status.hidden = true;
  try {
    // The same exchange as Connect: the browser keeps a session, never the key.
    const response = await fetch(appUrl("/session"), { headers: { Authorization: "Bearer " + key }, credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error();
    const principal = (await response.json().catch(() => null))?.principal || null;
    $("signin-key").value = ""; identity?.postMessage({ principalId: principal?.id || null, principal }); await load();
  } catch { status.textContent = "That key didn’t work."; status.dataset.error = "true"; status.hidden = false; }
});
// Signing in or out in another tab of this brain re-checks who this page is for.
if (identity) identity.onmessage = () => { forget(); void load(); };
`;

const startScript = String.raw`
if (companion) {
  void companion.ready.then((profile) => {
    if (profile?.kind === "remote") { void load(profile); return; }
    $("brain").textContent = profile?.name || "";
    explain(profile ? "Claude connects to a hosted brain. This brain is a folder on this Mac." : "Choose a brain first.", "Open Settings", "/settings");
  });
  void companion.start();
} else if (showAddress(PAGE.address || location.origin + appBasePath)) void load();
else explain("Check the public address on this server.");
`;

const adminScript = String.raw`
function ready(principal, capabilities) {
  $("other-page").href = appUrl("/claude"); $("other-page").hidden = false;
  if (!capabilities.includes("manage_access")) { $("other-page").hidden = true; explain("Admins only.", "Your Claude setup", appUrl("/claude")); return; }
  view("setup");
}
`;

const personScript = String.raw`
const CAN = { reader: "Claude can search and read this brain for you.", writer: "Claude can search, read and save notes to this brain for you." };
const day = 86400000;
function shortDate(value) { return new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short" }); }
function ago(value) {
  const time = Date.parse(value); if (!Number.isFinite(time)) return "";
  const days = Math.floor((Date.now() - time) / day);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : days < 7 ? days + " days ago" : shortDate(value);
}
function ready(principal, capabilities, latest) {
  $("can").textContent = capabilities.includes("write") ? CAN.writer : CAN.reader;
  $("other-page").href = appUrl("/admin/claude"); $("other-page").hidden = !capabilities.includes("manage_access");
  view("setup");
  void loadGrants(latest);
}
function grantsSay(text, error) { const status = $("grants-status"); status.textContent = text || ""; status.dataset.error = String(Boolean(error)); status.hidden = !text; }
async function loadGrants(latest) {
  let packet;
  try { packet = await api("/oauth/grants"); }
  catch (error) {
    if (latest && !latest()) return;
    $("grants").replaceChildren();
    // Brains without Claude sign-in yet answer 404: say so quietly, the rest of the page still works.
    if (error.status === 404) grantsSay("Not available on this brain yet.");
    else grantsSay(error.status === 401 ? "Signed out. Reload to sign in." : "Couldn’t load. Reload to try again.", true);
    return;
  }
  if (latest && !latest()) return;
  grantsSay("");
  const grants = Array.isArray(packet && packet.grants) ? packet.grants.filter((grant) => grant && typeof grant.id === "string") : [];
  const rows = grants.map(row);
  if (!rows.length) { const empty = document.createElement("li"); empty.className = "empty"; empty.textContent = "None yet."; rows.push(empty); }
  $("grants").replaceChildren(...rows);
}
function row(grant) {
  const item = document.createElement("li"); item.className = "grant";
  const who = document.createElement("div"); who.className = "grant-who";
  const name = document.createElement("span"); name.className = "grant-name";
  name.textContent = name.title = typeof grant.clientName === "string" && grant.clientName.trim() ? grant.clientName.trim().slice(0, 100) : "Claude";
  const meta = document.createElement("span"); meta.className = "grant-meta";
  const parts = [];
  if (grant.createdAt && Number.isFinite(Date.parse(grant.createdAt))) parts.push("Connected " + shortDate(grant.createdAt));
  if (grant.lastUsedAt && ago(grant.lastUsedAt)) parts.push("used " + ago(grant.lastUsedAt));
  meta.textContent = parts.join(" · ");
  who.append(name, meta);
  const button = document.createElement("button"); button.type = "button"; button.className = "quiet-button button--sm button--danger"; button.textContent = "Disconnect";
  button.setAttribute("aria-label", "Disconnect " + name.textContent);
  button.addEventListener("click", () => void disconnect(grant, name.textContent, button));
  item.append(who, button);
  return item;
}
function confirmDisconnect(label) {
  return new Promise((resolve) => {
    const dialog = $("confirm");
    $("confirm-title").textContent = "Disconnect " + label + "?";
    const done = (value) => { dialog.close(); $("confirm-ok").onclick = null; $("confirm-cancel").onclick = null; dialog.oncancel = null; resolve(value); };
    $("confirm-ok").onclick = () => done(true); $("confirm-cancel").onclick = () => done(false); dialog.oncancel = (event) => { event.preventDefault(); done(false); };
    dialog.showModal(); $("confirm-cancel").focus();
  });
}
async function disconnect(grant, label, button) {
  const run = loads, latest = () => run === loads;
  if (busy || !(await confirmDisconnect(label)) || !latest() || document.querySelector("main").inert) return;
  busy = true; button.disabled = true;
  try {
    await api("/oauth/grants/" + encodeURIComponent(grant.id), { method: "DELETE" });
    if (!latest()) return;
    await loadGrants(latest);
    if (latest()) grantsSay(label + " disconnected");
  }
  catch (error) {
    if (!latest()) return;
    // Already gone counts as done.
    if (error.status === 404) { await loadGrants(latest); return; }
    button.disabled = false;
    grantsSay(error.status === 401 ? "Signed out. Reload to sign in." : "That didn’t work. Check the connection and try again.", true);
  } finally { busy = false; }
}
`;

function pageScript(kind: "admin" | "person", address: string | undefined): string {
  const config = { address: address ?? "", title: kind === "admin" ? "Claude setup" : "Claude", serverName: CLAUDE_CODE_SERVER_NAME };
  // JSON in a script element: `<` escaped so no value can close the element.
  return "const PAGE = " + JSON.stringify(config).replace(/</g, "\\u003c") + ";\n" + commonScript + (kind === "admin" ? adminScript : personScript) + startScript;
}

/**
 * `address` is the configured public address (`--public-base-url`), when there is one; otherwise
 * the page uses its own origin and path prefix, like `/admin`. The app uses the selected
 * brain's advertised public address or the saved remote URL.
 */
type ClaudePageOptions = { basePath?: string; address?: string; companion?: boolean };

export function adminClaudePageHtml(nonce: string, options: ClaudePageOptions = {}): string {
  return accountPageShell(nonce, options, "mcp", "Claude setup", styles, body("admin"), pageScript("admin", options.address));
}

export function claudePageHtml(nonce: string, options: ClaudePageOptions = {}): string {
  return accountPageShell(nonce, options, "mcp", "Claude", styles, body("person"), pageScript("person", options.address));
}
