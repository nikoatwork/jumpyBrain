// Claude setup pages for a hosted brain: `/admin/claude` (admins) and `/claude` (any signed-in
// person). Served content-free and locked down, root or path-prefixed; the data they read comes
// from `/capabilities` and, once OAuth is present, `/oauth/grants`. Chromium coverage:
// scripts/claude-setup-smoke.mjs. Native: scripts/electron-admin-smoke.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AccessStore } from "../dist/adapters/access-control/index.js";
import { startJumpyBrainHttpServer } from "../dist/server/index.js";
import { initializeMemoryRoot } from "../dist/runtime/index.js";
import { adminPageHtml } from "../dist/adapters/http-server/admin-page.js";
import { adminClaudePageHtml, claudePageHtml } from "../dist/adapters/http-server/claude-setup-page.js";

async function hosted(t, options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jb-claude-pages-"));
  let started;
  t.after(async () => { await started?.close(); await rm(dir, { recursive: true, force: true }); });
  await initializeMemoryRoot(dir);
  const access = new AccessStore(dir, { bootstrapKeys: ["operator-fixture-key"] });
  const admin = await access.issue({ name: "Ada Fixture", role: "admin" });
  const writer = await access.issue({ name: "Wes Fixture", role: "writer" });
  const reader = await access.issue({ name: "Rae Fixture", role: "reader" });
  started = await startJumpyBrainHttpServer({ root: dir, apiKeys: ["operator-fixture-key"], accessStore: access, port: 0, autoIndex: false, ...options });
  return { url: started.url, admin, writer, reader };
}
const page = (html) => /const PAGE = (\{.*\});/.exec(html)?.[1];

test("Claude pages are public, content-free and locked down", async (t) => {
  const { url } = await hosted(t);
  for (const route of ["/admin/claude", "/claude"]) {
    const response = await fetch(url + route);
    assert.equal(response.status, 200, route);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const csp = response.headers.get("content-security-policy");
    assert.match(csp, /script-src 'nonce-[A-Za-z0-9_-]+'/); assert.match(csp, /frame-ancestors 'none'/); assert.doesNotMatch(csp, /unsafe-inline/);
    const html = await response.text();
    assert.ok(!/jb_[A-Za-z0-9]|Fixture/.test(html), "no keys or names in the page");
    assert.ok(!/lexical|editor-bundle/i.test(html), "no editor bundle");
    assert.equal(JSON.parse(page(html)).address, "", "without a configured address the page uses its own origin");
    assert.equal((await fetch(url + route, { method: "POST" })).status, 405);
  }
  // Steps the owner asked for, kept short.
  const admin = adminClaudePageHtml("n");
  assert.match(admin, /Organization settings → Connectors/); assert.match(admin, /Add custom connector/);
  assert.match(admin, /claude mcp add --transport http --scope user/); assert.match(admin, /Authorization: Bearer <your access key>/);
  assert.match(admin, /"personal-url": address \+ "\/claude"/);
  const person = claudePageHtml("n");
  assert.match(person, /Connected Claude apps/); assert.doesNotMatch(person, /id="header-command"/, "no API key variant for one person");
  assert.throws(() => claudePageHtml("bad nonce"));
});

test("Claude pages follow a path prefix and the configured public address, escaped", async (t) => {
  assert.match(adminClaudePageHtml("n", { basePath: "/team" }), /const appBasePath = "\/team"/);
  assert.match(claudePageHtml("n", { basePath: "/team" }), /href="\/team\/favicon.svg"/);
  const hostile = claudePageHtml("n", { address: "https://x.example/</script><img src=x onerror=alert(1)>" });
  assert.ok(!hostile.includes("</script><img"), "an address cannot close the script element");
  assert.equal(JSON.parse(page(hostile)).address, "https://x.example/</script><img src=x onerror=alert(1)>");
  const { url } = await hosted(t, { basePath: "/team", publicBaseUrl: "https://brain.example.com/team" });
  const html = await (await fetch(url + "/claude")).text();
  assert.equal(JSON.parse(page(html)).address, "https://brain.example.com/team");
  assert.match(html, /const appBasePath = "\/team"/);
});

test("/admin links to the Claude setup page; the pages gate on the signed-in role", async (t) => {
  const admin = adminPageHtml("n");
  assert.match(admin, /id="claude-setup"[^>]*hidden>Connect Claude</);
  assert.match(admin, /appUrl\("\/admin\/claude"\)/);
  // Signing a person out and replacing their key also disconnect their Claude apps, which count as devices.
  assert.match(admin, /person\.devices\.length \+ \(Number\.isSafeInteger\(person\.claudeApps\)/);
  assert.match(admin, /Browsers and the Mac app sign out, Claude apps disconnect, open invites stop\./);
  assert.match(admin, /The old key stops working now and Claude apps disconnect\./);
  const mac = adminPageHtml("n", { companion: true });
  assert.match(mac, /appUrl\("\/admin\/claude"\)/);
  assert.match(mac, /\$\("claude-setup"\)\.hidden = name !== "manage"/);
  // The data path the pages gate on: admins hold manage_access, readers and writers do not.
  const { url, admin: adminKey, writer, reader } = await hosted(t);
  const capabilities = async (key) => (await (await fetch(url + "/capabilities", { headers: { Authorization: "Bearer " + key } })).json()).capabilities;
  assert.ok((await capabilities(adminKey.token)).includes("manage_access"));
  assert.deepEqual([(await capabilities(writer.token)).includes("manage_access"), (await capabilities(writer.token)).includes("write")], [false, true]);
  assert.deepEqual([(await capabilities(reader.token)).includes("manage_access"), (await capabilities(reader.token)).includes("write")], [false, false]);
  assert.equal((await fetch(url + "/capabilities")).status, 401, "signed out: the page shows the key sign-in");
  const script = adminClaudePageHtml("n");
  assert.match(script, /if \(!capabilities\.includes\("manage_access"\)\) \{[^}]*explain\("Admins only\."/);
});

test("Mac and hosted Claude pages share the setup controls, with app lifecycle and Settings on the Mac", () => {
  for (const render of [claudePageHtml, adminClaudePageHtml]) {
    const hosted = render("n", { basePath: "/team" });
    const mac = render("n", { companion: true });
    const setup = (html) => html.match(/<section id="setup"[\s\S]*?<\/section>/)?.[0];
    assert.ok(setup(hosted));
    assert.equal(setup(mac), setup(hosted));
    assert.doesNotMatch(hosted, /X-Companion-Generation|X-Companion-Tab/);
    assert.match(mac, /X-Companion-Generation/);
    assert.match(mac, /X-Companion-Tab/);
    assert.match(mac, /id="open-connection"[^>]+href="\/settings\?section=mcp"/);
    for (const [, script] of mac.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new Function(script));
  }
});

test("connected Claude apps: list and disconnect use the OAuth grant routes", async (t) => {
  const person = claudePageHtml("n");
  assert.match(person, /api\("\/oauth\/grants"\)/);
  assert.match(person, /api\("\/oauth\/grants\/" \+ encodeURIComponent\(grant\.id\), \{ method: "DELETE" \}\)/);
  assert.match(person, /error\.status === 404\) grantsSay\("Not available on this brain yet\."\)/);
  const { url, reader } = await hosted(t);
  const listed = await fetch(url + "/oauth/grants", { headers: { Authorization: "Bearer " + reader.token } });
  assert.equal(listed.status, 200, "the hosted server serves the grant routes");
  const packet = await listed.json();
  assert.ok(Array.isArray(packet.grants), "{ grants: [...] }");
  assert.equal((await fetch(url + "/oauth/grants")).status, 401, "grants need a signed-in person");
});
