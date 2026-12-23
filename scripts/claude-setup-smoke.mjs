// Claude setup pages in Chromium against a disposable brain, at the root and under a path prefix:
// the admin finds /admin/claude from /admin and copies the connector URL; an invited reader
// lands on /claude from the invite toast, sees their role and connected apps (the real
// /oauth/grants when present, then a routed list to exercise Disconnect); a reader is denied
// /admin/claude; no console errors; narrow layout. Screenshots: .local-pack/claude-setup/.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { initializeMemoryRoot } from "../dist/runtime/index.js";
import { startJumpyBrainHttpServer } from "../dist/server/index.js";
import { AccessStore } from "../dist/adapters/access-control/index.js";
import { createHash, randomBytes } from "node:crypto";
import { loadPlaywrightChromium, launchPlaywrightChromium } from "./playwright-runtime.mjs";

const shots = path.resolve(process.argv[2] || ".local-pack/claude-setup");
await mkdir(shots, { recursive: true });
const results = [];
const step = (name) => { results.push(name); console.log("ok -", name); };

// Same reverse proxy as hosted-admin-smoke.mjs: serves the brain under a prefix and strips it.
function prefixProxy(target, prefix) {
  const upstream = new URL(target);
  const proxy = http.createServer((request, response) => {
    if (!request.url.startsWith(prefix + "/") && request.url !== prefix) { response.writeHead(404); response.end(); return; }
    const forwarded = http.request({ host: upstream.hostname, port: upstream.port, method: request.method, path: request.url.slice(prefix.length) || "/",
      headers: { ...request.headers, host: request.headers.host } }, (reply) => { response.writeHead(reply.statusCode, reply.headers); reply.pipe(response); });
    forwarded.on("error", () => { response.writeHead(502); response.end(); });
    request.pipe(forwarded);
  });
  return new Promise((resolve) => proxy.listen(0, "127.0.0.1", () => resolve(proxy)));
}

// A real Claude grant through the OAuth flow, as test/mcp-oauth.test.js does: register, approve while
// signed in with the person's key, exchange the code. Returns the access token.
async function connectClaude(base, key) {
  const redirect = "https://claude.ai/api/mcp/auth_callback", origin = new URL(base).origin;
  const registered = await (await fetch(base + "/oauth/register", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirect], token_endpoint_auth_method: "none" }) })).json();
  const verifier = randomBytes(32).toString("base64url"), challenge = createHash("sha256").update(verifier).digest("base64url");
  const session = await fetch(base + "/session", { headers: { Authorization: "Bearer " + key } });
  const cookie = session.headers.get("set-cookie").split(";")[0], { principal } = await session.json();
  const decided = await fetch(base + "/oauth/authorize", { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie, Origin: origin },
    body: JSON.stringify({ client_id: registered.client_id, redirect_uri: redirect, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "smoke", resource: base + "/mcp", decision: "approve", key_id: principal.id, role: principal.role }) });
  assert.equal(decided.status, 200, "consent approved");
  const code = new URL((await decided.json()).redirect).searchParams.get("code");
  const tokens = await (await fetch(base + "/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier, client_id: registered.client_id, resource: base + "/mcp" }).toString() })).json();
  assert.ok(tokens.access_token, "token issued");
  return tokens.access_token;
}
const mcpPing = async (base, bearer) => (await fetch(base + "/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer " + bearer },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) })).status;

// Script errors and console errors fail the run; expected HTTP refusals (401 signed out, 404 without OAuth) are resource noise.
function watch(page, errors) {
  page.on("pageerror", (error) => errors.push("pageerror: " + error.message));
  page.on("console", (message) => { if (message.type() === "error" && !/Failed to load resource/.test(message.text())) errors.push("console: " + message.text()); });
}

async function scenario(browser, { prefix, capture }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-claude-setup-"));
  let server, proxy;
  const errors = [];
  try {
    await initializeMemoryRoot(root);
    const access = new AccessStore(root, { bootstrapKeys: ["operator-setup-key-for-smoke"] });
    const admin = await access.issue({ name: "Niko", role: "admin" });
    server = await startJumpyBrainHttpServer({ root, apiKeys: ["operator-setup-key-for-smoke"], accessStore: access, port: 0, autoIndex: false, ...(prefix ? { basePath: prefix } : {}) });
    if (prefix) proxy = await prefixProxy(server.url, prefix);
    const base = prefix ? "http://127.0.0.1:" + proxy.address().port + prefix : server.url;
    const label = prefix ? "prefixed" : "root";
    const shot = async (page, name) => { if (capture) await page.screenshot({ path: path.join(shots, name + ".png"), fullPage: true }); };

    // 1. Admin: /admin carries one quiet entry to /admin/claude; the connector URL copies.
    const adminContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
    const page = await adminContext.newPage(); watch(page, errors);
    page.setDefaultTimeout(15000);
    await page.goto(base + "/admin");
    await page.fill("#signin-key", admin.token);
    await page.press("#signin-key", "Enter");
    const entry = page.locator("#claude-setup");
    await entry.waitFor({ state: "visible" });
    assert.equal(await entry.getAttribute("href"), (prefix || "") + "/admin/claude");
    await entry.click();
    await page.waitForURL(base + "/admin/claude");
    await page.locator("#setup").waitFor({ state: "visible" });
    assert.equal(await page.locator("#connector-url").inputValue(), base + "/mcp");
    assert.equal(await page.locator("#code-command").inputValue(), "claude mcp add --transport http --scope user jumpybrain " + base + "/mcp");
    assert.equal(await page.locator("#personal-url").inputValue(), base + "/claude");
    assert.equal(await page.locator("#reach").isVisible(), true, "a local http address warns that claude.ai cannot reach it");
    await page.locator('[data-copy="connector-url"]').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), base + "/mcp");
    await page.locator("details.more summary").click();
    assert.match(await page.locator("#header-command").inputValue(), /--header "Authorization: Bearer <your access key>"$/);
    await shot(page, "01-admin-claude");
    step(label + ": admin finds /admin/claude from /admin and copies the connector URL");

    // 2. An invited reader: the invite toast offers Connect Claude, which opens /claude.
    const invited = await (await fetch(base + "/access/people", { method: "POST", headers: { Authorization: "Bearer " + admin.token, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Rae", role: "reader", requestId: crypto.randomUUID() }) })).json();
    const guest = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const guestPage = await guest.newPage(); watch(guestPage, errors);
    guestPage.setDefaultTimeout(15000);
    await guestPage.goto(base + "/#invite=" + invited.invite.code);
    const toastAction = guestPage.locator("#toast-action", { hasText: "Connect Claude" });
    await toastAction.waitFor({ state: "visible" });
    assert.match(await guestPage.locator("#toast-message").textContent(), /Signed in as “Rae”/);
    await toastAction.click();
    await guestPage.waitForURL(base + "/claude");
    await guestPage.locator("#setup").waitFor({ state: "visible" });
    assert.match(await guestPage.locator("#you").textContent(), /Rae · Can view/);
    assert.equal(await guestPage.locator("#can").textContent(), "Claude can search and read this brain for you.");
    assert.equal(await guestPage.locator("#connector-url").inputValue(), base + "/mcp");
    assert.equal(await guestPage.locator("#other-page").isVisible(), false, "no admin entry for a reader");
    // Real grants route: absent until OAuth lands (quiet note), otherwise an empty list.
    const real = await guestPage.evaluate(async (url) => (await fetch(url + "/oauth/grants")).status, base);
    if (real === 404) await guestPage.locator("#grants-status", { hasText: "Not available on this brain yet." }).waitFor();
    else { assert.equal(real, 200); await guestPage.locator("#grants .empty, #grants .grant").first().waitFor(); }
    step(label + ": invite toast leads to /claude; role, connector URL and grants state" + (real === 404 ? " (OAuth absent)" : ""));

    // 3a. A real grant: /claude lists it, Disconnect ends it on /mcp at once; the admin counts it as a device.
    const raeKey = invited.token;
    const raeToken = await connectClaude(base, raeKey);
    assert.equal(await mcpPing(base, raeToken), 200);
    const raeRow = () => page.locator(".person", { hasText: "Rae" });
    await page.goto(base + "/admin");
    await raeRow().locator(".person-menu > summary").click();
    const raePacket = (await (await fetch(base + "/access/people", { headers: { Authorization: "Bearer " + admin.token } })).json()).people.find((item) => item.name === "Rae");
    assert.equal(raePacket.claudeApps, 1);
    // Browser sessions (the guest and the consent sign-in) plus the Claude app.
    await raeRow().locator(".menu-item", { hasText: "Sign out " + (raePacket.devices.length + 1) + " devices" }).waitFor();
    await page.keyboard.press("Escape");
    await guestPage.reload();
    const realGrant = guestPage.locator("#grants .grant");
    await realGrant.first().waitFor();
    assert.equal(await realGrant.count(), 1);
    assert.equal(await realGrant.locator(".grant-name").textContent(), "Claude");
    await realGrant.getByRole("button", { name: "Disconnect Claude" }).click();
    await guestPage.locator("#confirm-ok").click();
    await guestPage.locator("#grants-status", { hasText: "Claude disconnected" }).waitFor();
    await guestPage.locator("#grants .empty", { hasText: "None yet." }).waitFor();
    assert.equal(await mcpPing(base, raeToken), 401, "the disconnected grant no longer reaches /mcp");
    step(label + ": real grant listed, disconnected, and counted on /admin");

    // 3. Connected apps against the grant contract: list, confirm, DELETE, refetch.
    let grants = [
      { id: "g-1", clientName: "Claude", createdAt: new Date(Date.now() - 3 * 86400000).toISOString(), lastUsedAt: new Date().toISOString() },
      { id: "g-2", clientName: "Claude Code <b>bold</b>", createdAt: new Date().toISOString(), lastUsedAt: null },
    ];
    const deletes = [];
    await guestPage.route("**/oauth/grants**", async (route) => {
      const request = route.request();
      if (request.method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ grants }) });
      if (request.method() === "DELETE") {
        deletes.push({ url: request.url(), origin: request.headers().origin });
        grants = grants.filter((grant) => !request.url().endsWith("/oauth/grants/" + grant.id));
        return route.fulfill({ status: 204, body: "" });
      }
      return route.fallback();
    });
    await guestPage.reload();
    await guestPage.locator("#grants .grant").nth(1).waitFor();
    assert.equal(await guestPage.locator("#grants .grant-name").nth(1).textContent(), "Claude Code <b>bold</b>", "client names are text");
    assert.match(await guestPage.locator("#grants .grant-meta").first().textContent(), /^Connected .+ · used today$/);
    await shot(guestPage, "02-claude-personal");
    await guestPage.locator("#grants .grant").first().getByRole("button", { name: "Disconnect Claude" }).click();
    await guestPage.locator("#confirm[open]").waitFor();
    assert.equal(await guestPage.locator("#confirm-title").textContent(), "Disconnect Claude?");
    if (capture) await guestPage.screenshot({ path: path.join(shots, "03-claude-disconnect-confirm.png") });
    await guestPage.locator("#confirm-ok").click();
    await guestPage.locator("#grants-status", { hasText: "Claude disconnected" }).waitFor();
    assert.equal(await guestPage.locator("#grants .grant").count(), 1);
    assert.equal(deletes.length, 1); assert.equal(deletes[0].url, base + "/oauth/grants/g-1");
    assert.equal(deletes[0].origin, new URL(base).origin, "same-origin DELETE carries Origin for the CSRF check");
    await guestPage.unroute("**/oauth/grants**");
    step(label + ": connected apps list and disconnect after one confirmation");

    // 4. A reader opening the admin page is sent to their own.
    await guestPage.goto(base + "/admin/claude");
    await guestPage.locator("#denied", { hasText: "Admins only." }).waitFor({ state: "visible" });
    assert.equal(await guestPage.locator("#denied-link").getAttribute("href"), (prefix || "") + "/claude");
    step(label + ": reader denied /admin/claude with a way to /claude");

    // 5. The app's connection settings carry one entry to /claude.
    await guestPage.goto(base + "/");
    await guestPage.locator("#open-connection").click();
    assert.equal(await guestPage.locator("#note-editor").evaluate(element => element.spellcheck), true, "browser spellcheck remains available");
    const appEntry = guestPage.locator("#open-claude");
    await appEntry.waitFor({ state: "visible" });
    assert.equal(await guestPage.locator("#mcp-settings strong").textContent(), "MCP");
    assert.equal(await appEntry.getAttribute("href"), (prefix || "") + "/claude");
    if (capture) await guestPage.locator("#connection").screenshot({ path: path.join(shots, "04-app-connect-claude-entry.png") });
    step(label + ": connection settings link to /claude");

    // 6. Signed out: the key sign-in, then the page.
    const fresh = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    const freshPage = await fresh.newPage(); watch(freshPage, errors);
    await freshPage.goto(base + "/claude");
    await freshPage.locator("#signin-key").waitFor();
    await freshPage.fill("#signin-key", admin.token);
    await freshPage.press("#signin-key", "Enter");
    await freshPage.locator("#setup").waitFor({ state: "visible" });
    assert.equal(await freshPage.locator("#can").textContent(), "Claude can search, read and save notes to this brain for you.");
    assert.equal(await freshPage.locator("#other-page").getAttribute("href"), (prefix || "") + "/admin/claude");
    for (const route of ["/claude", "/admin/claude"]) {
      await freshPage.goto(base + route);
      await freshPage.locator("#setup").waitFor({ state: "visible" });
      const width = await freshPage.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(width <= 390, route + ": no horizontal overflow at 390px (" + width + ")");
      await shot(freshPage, "05-narrow" + route.replace(/\//g, "-"));
    }
    if (capture) {
      const dark = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" });
      const darkPage = await dark.newPage(); watch(darkPage, errors);
      await darkPage.goto(base + "/admin/claude");
      await darkPage.fill("#signin-key", admin.token);
      await darkPage.press("#signin-key", "Enter");
      await darkPage.locator("#setup").waitFor({ state: "visible" });
      await shot(darkPage, "06-admin-claude-dark");
      await dark.close();
    }
    step(label + ": signed-out sign-in, admin entry, narrow" + (capture ? " and dark" : ""));

    assert.deepEqual(errors, [], "no script or console errors");
    step(label + ": no console errors");
    for (const context of [adminContext, guest, fresh]) await context.close();
  } finally {
    await new Promise((resolve) => proxy ? proxy.close(resolve) : resolve());
    await server?.close();
    await rm(root, { recursive: true, force: true });
  }
}

const browser = await launchPlaywrightChromium({ chromium: await loadPlaywrightChromium() });
try {
  await scenario(browser, { prefix: "", capture: true });
  await scenario(browser, { prefix: "/team", capture: false });
} finally { await browser.close(); }
console.log(JSON.stringify({ ok: true, steps: results.length, screenshots: shots }));
