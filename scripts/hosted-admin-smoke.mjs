// Hosted brain admin flow in Chromium against a disposable brain, at the root and under a
// path prefix: find and sign in to /admin, invite a reader, accept in a clean browser, see last
// use, change role, sign out, remove; reader denial, clipboard denial, keyboard, narrow width;
// Mac app handoff over HTTP. Screenshots: .local-pack/hosted-admin/ (or the first argument).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { initializeMemoryRoot } from "../dist/runtime/index.js";
import { startJumpyBrainHttpServer } from "../dist/server/index.js";
import { AccessStore } from "../dist/adapters/access-control/index.js";
import { loadPlaywrightChromium, launchPlaywrightChromium } from "./playwright-runtime.mjs";

const shots = path.resolve(process.argv[2] || ".local-pack/hosted-admin");
await mkdir(shots, { recursive: true });
const OPERATOR = "operator-setup-key-for-smoke";
const results = [];
const step = (name) => { results.push(name); console.log("ok -", name); };

// A reverse proxy that serves the brain under /team and strips the prefix, like docs/vps-deploy.md.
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

async function scenario(browser, { prefix, capture }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-hosted-admin-"));
  let server, proxy;
  try {
    await initializeMemoryRoot(root);
    const access = new AccessStore(root, { bootstrapKeys: [OPERATOR] });
    const admin = await access.issue({ name: "Niko", role: "admin" });
    if (prefix) {
      // The public base path is the proxy's; the server only learns it to build links and cookie paths.
      server = await startJumpyBrainHttpServer({ root, apiKeys: [OPERATOR], accessStore: access, port: 0, autoIndex: false, basePath: prefix });
      proxy = await prefixProxy(server.url, prefix);
    } else server = await startJumpyBrainHttpServer({ root, apiKeys: [OPERATOR], accessStore: access, port: 0, autoIndex: false });
    const base = prefix ? "http://127.0.0.1:" + proxy.address().port + prefix : server.url;
    const label = prefix ? "prefixed" : "root";
    const shot = async (page, name) => { if (capture) await page.screenshot({ path: path.join(shots, name + ".png") }); };

    // 1. Admin finds the page from the app, signs in on the bookmark, reloads.
    const adminContext = await browser.newContext({ viewport: { width: 1280, height: 820 }, permissions: ["clipboard-read", "clipboard-write"] });
    const page = await adminContext.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(base + "/admin");
    await page.locator("#signin-key").waitFor();
    assert.equal(await page.locator("#brain").textContent(), new URL(base).host + (prefix || ""));
    await shot(page, "01-admin-sign-in");
    await page.fill("#signin-key", "wrong-key");
    await page.press("#signin-key", "Enter");
    await page.locator("#signin-status", { hasText: "didn’t work" }).waitFor();
    await page.fill("#signin-key", admin.token);
    await page.press("#signin-key", "Enter");
    await page.locator("#manage").waitFor();
    await page.reload();
    await page.locator("#people .person").first().waitFor();
    assert.match(await page.locator("#you").textContent(), /Niko · Admin/);
    await page.goto(base + "/");
    await page.locator("#open-connection").click();
    const entry = page.locator("#open-admin");
    await entry.waitFor({ state: "visible" });
    assert.equal(await entry.getAttribute("href"), (prefix || "") + "/admin");
    assert.equal(await page.locator("#open-access-keys").isVisible(), true, "agent setup and per-device sign-out stay reachable");
    if (capture) await page.locator("#connection").screenshot({ path: path.join(shots, "02-app-manage-access-entry.png") });
    await entry.click();
    await page.waitForURL(base + "/admin");
    await page.locator("#people .person").first().waitFor();
    step(label + ": admin page found from the app, signed in, reloaded");

    // 2. Invite a reader with the keyboard: one action creates and copies the link.
    await page.focus("#invite-name");
    await page.keyboard.type("alice@example.com");
    await page.keyboard.press("Enter");
    await page.locator("#invite-result-title", { hasText: "Link copied" }).waitFor();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(link, await page.locator("#invite-link").inputValue());
    assert.match(link, new RegExp("^" + base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/invite#jbi_[A-Za-z0-9_-]{43}$"));
    assert.match(await page.locator("#invite-result-meta").textContent(), /alice@example.com · Can view · expires/);
    const alice = page.locator(".person", { hasText: "alice@example.com" });
    assert.match(await alice.locator(".person-state").textContent(), /Invited · expires/);
    await shot(page, "03-admin-invited");
    step(label + ": invite created and copied in one action");

    // 3. The recipient opens the link in a clean browser and continues in the browser.
    const guest = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const guestPage = await guest.newPage();
    guestPage.setDefaultTimeout(15000);
    const requests = [];
    guestPage.on("request", (request) => requests.push(request.url()));
    await guestPage.goto(link);
    await guestPage.locator("#open-app").waitFor();
    await shot(guestPage, "04-invite-landing");
    await guestPage.locator("#open-browser").click();
    await guestPage.waitForFunction(() => typeof hostedPrincipal !== "undefined" && hostedPrincipal?.name === "alice@example.com");
    assert.ok(!requests.some((url) => url.includes("jbi_") && !url.includes("#")), "invite code never in a request URL");
    step(label + ": recipient accepted in a clean browser");

    // 4. Reader opening the bookmark is denied.
    await guestPage.goto(base + "/admin");
    await guestPage.locator("#denied").waitFor({ state: "visible" });
    await shot(guestPage, "05-reader-denied");
    const denied = await guestPage.evaluate(async (url) => (await fetch(url + "/access/people")).status, base);
    assert.equal(denied, 403);
    step(label + ": reader denied on page and API");

    // 5. Admin sees last use, then changes the role in place.
    await page.reload();
    await alice.locator(".person-state", { hasText: "Active today" }).waitFor();
    await shot(page, "06-admin-active");
    await alice.locator("select.person-role").selectOption("writer");
    await page.locator("#confirm[open]").waitFor();
    assert.match(await page.locator("#confirm-text").textContent(), /can view and edit\. Applies now on every device\./);
    if (capture) await page.screenshot({ path: path.join(shots, "07-admin-confirm-role.png") });
    await page.locator("#confirm-ok").click();
    await page.locator("#status", { hasText: "alice@example.com · Can edit" }).waitFor();
    const role = await guestPage.evaluate(async (url) => (await (await fetch(url + "/capabilities")).json()).principal.role, base);
    assert.equal(role, "writer");
    step(label + ": role changed in place and applied to the live session");

    // 6. Menu: copy again, sign out devices.
    await alice.locator(".person-menu > summary").click();
    await alice.locator(".popover").waitFor();
    if (capture) await page.screenshot({ path: path.join(shots, "08-admin-person-menu.png") });
    await page.keyboard.press("Escape");
    await alice.locator(".person-menu > summary").click();
    await alice.locator(".menu-item", { hasText: "Sign out 1 device" }).click();
    await page.locator("#confirm-ok").click();
    await page.locator("#status", { hasText: "Signed out" }).waitFor();
    assert.equal(await guestPage.evaluate(async (url) => (await fetch(url + "/capabilities")).status, base), 401);
    step(label + ": browser sign-out ends the recipient's session");

    // 7. Mac app handoff: landing page code -> handoff -> app session, invite left usable until then.
    await page.fill("#invite-name", "Carol");
    await page.selectOption("#invite-role", "writer");
    await page.click("#invite-submit");
    await page.locator("#invite-result-meta", { hasText: "Carol · Can edit" }).waitFor();
    const carolLink = await page.locator("#invite-link").inputValue(), code = carolLink.split("#")[1];
    const handoffs = [];
    for (let i = 0; i < 2; i++) {
      const response = await fetch(base + "/session/invite/handoff", { method: "POST", headers: { "Content-Type": "application/json", Origin: new URL(base).origin }, body: JSON.stringify({ code }) });
      assert.equal(response.status, 200); handoffs.push((await response.json()).handoff);
    }
    const fromPage = await fetch(base + "/session/app", { method: "POST", headers: { "Content-Type": "application/json", Origin: new URL(base).origin }, body: JSON.stringify({ handoff: handoffs[0] }) });
    assert.equal(fromPage.status, 403, "a web page cannot redeem a handoff");
    const app = await fetch(base + "/session/app", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handoff: handoffs[0] }) });
    assert.equal(app.status, 200);
    const { secret, principal } = await app.json();
    assert.equal(principal.name, "Carol"); assert.equal(principal.role, "writer"); assert.match(secret, /^jbs_/);
    const asApp = await fetch(base + "/capabilities", { headers: { Authorization: "Bearer " + secret } });
    assert.equal((await asApp.json()).principal.role, "writer");
    assert.equal((await fetch(base + "/session/app", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handoff: handoffs[1] }) })).status, 410, "invite spent by the app");
    await page.reload();
    const carol = page.locator(".person", { hasText: "Carol" });
    await carol.locator(".person-state", { hasText: "Active today" }).waitFor();
    step(label + ": Mac app handoff redeemed once, app session authorizes");

    // 8. Remove: every client loses access, including the app session.
    await carol.locator(".person-menu > summary").click();
    await carol.locator(".menu-item", { hasText: "Remove access" }).click();
    await page.locator("#confirm-ok").click();
    await page.locator("#status", { hasText: "Carol removed" }).waitFor();
    assert.equal((await fetch(base + "/capabilities", { headers: { Authorization: "Bearer " + secret } })).status, 401);
    await page.locator("#removed").waitFor({ state: "visible" });
    step(label + ": removal ends app access");

    // 8b. A cancelled invite takes its shown link with it.
    await page.fill("#invite-name", "Dave");
    await page.click("#invite-submit");
    await page.locator("#invite-result-meta", { hasText: "Dave · Can view" }).waitFor();
    const dave = page.locator(".person", { hasText: "Dave" });
    await dave.locator(".person-menu > summary").click();
    await dave.locator(".menu-item", { hasText: "Cancel invite" }).click();
    await page.locator("#confirm-ok").click();
    await page.locator("#status", { hasText: "Invite cancelled" }).waitFor();
    await page.locator("#invite-result").waitFor({ state: "hidden" });
    step(label + ": cancelled invite hides its link");

    // 9. Own row is protected; replacing a key keeps devices signed in.
    const own = page.locator(".person", { hasText: "Niko" });
    assert.equal(await own.locator("select.person-role").isDisabled(), true);
    const replaced = await fetch(base + "/access/" + (await access.list()).find((item) => item.name === "Niko").id, { method: "PATCH", headers: { Authorization: "Bearer " + admin.token, "Content-Type": "application/json" }, body: JSON.stringify({ role: "reader" }) });
    assert.equal(replaced.status, 409);
    step(label + ": own access protected");

    // 10. Clipboard blocked: the link stays beside the action, selected.
    const blocked = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    await blocked.addInitScript(() => { Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("denied")), readText: () => Promise.reject(new Error("denied")) } }); });
    const blockedPage = await blocked.newPage();
    await blockedPage.goto(base + "/admin");
    await blockedPage.fill("#signin-key", admin.token);
    await blockedPage.press("#signin-key", "Enter");
    await blockedPage.fill("#invite-name", "Bob");
    await blockedPage.click("#invite-submit");
    await blockedPage.locator("#invite-result-title", { hasText: "Copy this link" }).waitFor();
    assert.equal(await blockedPage.evaluate(() => document.activeElement?.id), "invite-link");
    await shot(blockedPage, "09-admin-clipboard-blocked");
    step(label + ": clipboard denial keeps the link in place");

    // 11. Narrow width.
    if (capture) {
      const narrow = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
      const narrowPage = await narrow.newPage();
      await narrowPage.goto(base + "/admin");
      await narrowPage.fill("#signin-key", admin.token);
      await narrowPage.press("#signin-key", "Enter");
      await narrowPage.locator("#people .person").first().waitFor();
      await shot(narrowPage, "10-admin-narrow");
      const width = await narrowPage.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(width <= 390, "no horizontal overflow at 390px (" + width + ")");
      await narrowPage.goto(link);
      await shot(narrowPage, "11-invite-landing-narrow");
      await narrow.close();
      const dark = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: "dark" });
      const darkPage = await dark.newPage();
      await darkPage.goto(base + "/admin");
      await darkPage.fill("#signin-key", admin.token);
      await darkPage.press("#signin-key", "Enter");
      await darkPage.locator("#people .person").first().waitFor();
      await shot(darkPage, "12-admin-dark");
      await dark.close();
      step(label + ": narrow and dark layouts");
    }

    // 12. Used link explains itself.
    const used = await browser.newContext();
    const usedPage = await used.newPage();
    await usedPage.goto(carolLink);
    await usedPage.locator("#open-app").click();
    await usedPage.locator("#gone").waitFor({ state: "visible" });
    if (capture) await usedPage.screenshot({ path: path.join(shots, "13-invite-used.png") });
    step(label + ": used link explains next step");

    // 13. Operator setup key sees the deployment-managed row.
    const operator = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const operatorPage = await operator.newPage();
    await operatorPage.goto(base + "/admin");
    await operatorPage.fill("#signin-key", OPERATOR);
    await operatorPage.press("#signin-key", "Enter");
    await operatorPage.locator(".person", { hasText: "Setup key" }).waitFor();
    step(label + ": operator row shown separately");

    for (const context of [adminContext, guest, blocked, used, operator]) await context.close();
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
