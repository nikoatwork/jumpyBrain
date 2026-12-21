// Claude sign-in (OAuth consent) page at `<address>/oauth/authorize`. Standalone and small like the
// admin page: shared tokens and primitives, one inline script, no editor bundle. The server validates
// the request and authorizes the approval; this page only presents. Contract: access-control.docs.md
// (Claude OAuth grants).
import { designSystemStyles } from "./browser-design-system.js";
import { themeBootstrap, themeStyles } from "./browser-theme.js";
import { buttonStyles } from "./browser-button.js";
import { componentStyles } from "./browser-components.js";
import { appUrlScript, browserBasePath } from "./browser-app-url.js";

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
/** JSON for an inline `<script type="application/json">`: nothing can close the element. */
const inlineJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

function page(nonce: string, basePath: string, title: string, body: string, script = ""): string {
  if (!/^[A-Za-z0-9_-]+$/.test(nonce)) throw new Error("page nonce must be base64url-safe");
  const base = browserBasePath(basePath);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>${escapeHtml(title)} · jumpyBrain</title>
  <link rel="icon" type="image/svg+xml" sizes="any" href="${base}/favicon.svg" />
  <script nonce="${nonce}">${themeBootstrap}</script>
  <style nonce="${nonce}">
    ${designSystemStyles}
    ${themeStyles}
    ${buttonStyles}
    ${componentStyles}
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100dvh; font: var(--text-body)/var(--leading-ui) var(--font-ui); background: var(--surface); color: var(--ink); -webkit-font-smoothing: antialiased; }
    :where(button, input) { font: inherit; }
    strong { font-weight: var(--weight-semibold); }
    :is(button, a, input):focus-visible { outline: var(--focus-outline); outline-offset: var(--focus-offset); }
    [hidden] { display: none !important; }
    h1 { margin: 0; font-size: var(--text-heading); line-height: var(--leading-heading); letter-spacing: var(--tracking-tight); font-weight: var(--weight-semibold); overflow-wrap: anywhere; }
    .top { display: flex; align-items: center; min-height: var(--header-height); padding: 0 var(--space-6); }
    .home-link { color: var(--ink); text-decoration: none; font: var(--weight-regular) var(--text-body)/var(--leading-ui) var(--font-writing); letter-spacing: var(--tracking-brand); padding: var(--space-2) var(--space-1); border-radius: var(--radius-sm); }
    .home-link:hover { background: var(--hover-fill); }
    .brand-jumpy { font-style: italic; } .brand-brain { font-weight: var(--weight-writing-bold); }
    .muted { color: var(--ink-soft); }
    .consent { width: min(var(--width-dialog-sm), calc(100vw - 2 * var(--space-6))); margin: var(--space-8) auto var(--space-16); }
    .eyebrow { margin: 0 0 var(--space-1); color: var(--ink-soft); font-size: var(--text-ui); }
    .consent p { margin: var(--space-3) 0 0; overflow-wrap: anywhere; }
    .consent .note { font-size: var(--text-ui); }
    .consent .warn { color: var(--error-ink); font-size: var(--text-ui); }
    .actions { display: flex; gap: var(--space-2); margin-top: var(--space-6); }
    .gate form { display: flex; gap: var(--space-2); margin-top: var(--space-4); }
    .gate input { flex: 1 1 auto; min-width: 0; }
    #status { margin-top: var(--space-3); }
  </style>
</head>
<body>
<header class="top"><a class="home-link" href="${base}/"><span class="brand-jumpy">jumpy</span><span class="brand-brain">Brain</span></a></header>
${body}
<script nonce="${nonce}">
${appUrlScript(base)}
${script}
</script>
</body>
</html>`;
}

export interface OAuthConsentView {
  /** Untrusted, from the app's registration; escaped here. */
  clientName: string;
  /** The brain as people know it, e.g. `brain.example.com/team`. */
  brain: string;
  /** Host the browser returns to after the decision, e.g. `claude.ai` or `localhost`. */
  redirectHost: string;
  /** Every registered redirect is on this computer: any local program could have registered it. */
  loopbackOnly: boolean;
  /** The validated authorization request, posted back with the decision. */
  request: Record<string, string>;
}

/** The consent page. Who is signed in is learned from `GET /session` (same-origin fetch), because
 * the SameSite=Strict session cookie is not sent on the cross-site navigation that opens this page. */
export function oauthConsentPageHtml(nonce: string, options: { basePath?: string } & OAuthConsentView): string {
  const body = String.raw`
<main class="consent">
  <p class="eyebrow">Allow access to ${escapeHtml(options.brain)}</p>
  <h1>${escapeHtml(options.clientName)}</h1>
  <p class="muted note">Returns to <strong>${escapeHtml(options.redirectHost)}</strong></p>
  ${options.loopbackOnly ? '<p class="warn">Only continue if you just started this on this computer.</p>' : ""}
  <section id="consent" hidden>
    <p><span id="person"></span> · <strong id="role"></strong></p>
    <p id="can"></p>
    <div class="actions">
      <button id="approve" class="button button-primary" type="button">Allow</button>
      <button id="deny" class="quiet-button" type="button">Cancel</button>
    </div>
  </section>
  <section id="signin" class="gate" hidden>
    <p>Sign in to this brain first.</p>
    <form id="signin-form">
      <input id="signin-key" type="password" autocomplete="current-password" placeholder="Your access key" aria-label="Your access key" />
      <button class="button button-primary" type="submit">Sign in</button>
    </form>
  </section>
  <p id="status" class="status-text" role="status" hidden></p>
</main>
<script id="oauth-request" type="application/json">${inlineJson(options.request)}</script>`;
  const script = String.raw`
const $ = (id) => document.getElementById(id);
const request = JSON.parse($("oauth-request").textContent);
const roles = { reader: ["Can view", "It will be able to search and read notes."], writer: ["Can edit", "It will be able to search, read and save notes."], admin: ["Admin", "It will be able to search, read and save notes."] };
function say(text, error) { const status = $("status"); status.textContent = text; status.dataset.error = error ? "true" : "false"; status.hidden = !text; }
// Who the page shows; the decision names them, and the server refuses it if someone else is signed in now.
let shown = null;
async function load() {
  say("");
  let principal = null;
  try {
    const response = await fetch(appUrl("/session"), { credentials: "same-origin", cache: "no-store" });
    if (response.ok) principal = (await response.json().catch(() => null))?.principal || null;
  } catch { say("This brain can’t be reached right now.", true); return; }
  const role = principal && roles[principal.role];
  shown = role ? principal : null;
  $("consent").hidden = !role; $("signin").hidden = Boolean(role);
  if (!role) return;
  $("person").textContent = principal.name; $("role").textContent = role[0]; $("can").textContent = role[1];
}
async function decide(decision) {
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  try {
    const response = await fetch(appUrl("/oauth/authorize"), { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...request, decision, key_id: shown?.id, role: shown?.role }) });
    const body = await response.json().catch(() => null);
    if (response.ok && body && typeof body.redirect === "string") { location.assign(body.redirect); return; }
    if (response.status === 401 || response.status === 409) { await load(); say(response.status === 401 ? "Sign in again to continue." : body?.error?.message, true); }
    else say(body?.error?.message || "That didn’t work. Start again from Claude.", true);
  } catch { say("This brain can’t be reached right now.", true); }
  for (const button of document.querySelectorAll("button")) button.disabled = false;
}
$("approve").addEventListener("click", () => decide("approve"));
$("deny").addEventListener("click", () => decide("deny"));
$("signin-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const key = $("signin-key").value.trim();
  if (!key) return;
  try {
    const response = await fetch(appUrl("/session"), { headers: { Authorization: "Bearer " + key }, credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error();
    $("signin-key").value = ""; await load();
  } catch { say("That key didn’t work.", true); }
});
void load();
`;
  return page(nonce, options.basePath ?? "", "Allow access", body, script);
}

/** An authorization request this brain refuses: one line on its own page, never a redirect back to the app. */
export function oauthErrorPageHtml(nonce: string, options: { basePath?: string; message: string }): string {
  return page(nonce, options.basePath ?? "", "Can’t connect", `
<main class="consent">
  <h1>Can’t connect</h1>
  <p class="muted">${escapeHtml(options.message)}</p>
</main>`);
}
