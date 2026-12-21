// Claude sign-in (OAuth 2.1) for /mcp: discovery metadata, dynamic client registration, consent,
// PKCE, codes, refresh rotation, the key cascade and the person's own grant routes.
// See src/adapters/access-control/access-control.docs.md#claude-oauth-grants.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import { initializeMemoryRoot } from "../dist/runtime/index.js";
import { startJumpyBrainHttpServer } from "../dist/server/index.js";
import { AccessStore, OAuthStore, redirectUriMatches } from "../dist/adapters/access-control/index.js";

const logger = { info() {}, warn() {}, error() {}, log() {} };
const OPERATOR = "oauth-operator-key";
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";

async function fixture(t, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-oauth-"));
  await initializeMemoryRoot(root);
  const access = new AccessStore(root);
  const reader = await access.issue({ name: "Rita", role: "reader" });
  const writer = await access.issue({ name: "Will", role: "writer" });
  const clock = { now: Date.now() };
  const server = await startJumpyBrainHttpServer({ root, apiKeys: [OPERATOR], port: 0, autoIndex: false, logger, now: () => clock.now, ...options });
  t.after(async () => { access.close(); await server.close(); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const prefix = options.basePath ?? "";
  return { root, access, clock, url: server.url, address: server.url + prefix, reader, writer };
}

const pkce = () => { const verifier = randomBytes(32).toString("base64url"); return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }; };
async function signIn(url, key) {
  const response = await fetch(url + "/session", { headers: { Authorization: "Bearer " + key } });
  assert.equal(response.status, 200);
  const { principal } = await response.json();
  const cookie = response.headers.get("set-cookie").split(";")[0];
  shown.set(cookie, { key_id: principal.id, role: principal.role });
  return cookie;
}
/** Who the consent page shows for a cookie; it sends them back with the decision. */
const shown = new Map();
async function register(url, body = {}) {
  return fetch(url + "/oauth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: [CLAUDE], token_endpoint_auth_method: "none", ...body }) });
}
async function client(url, body) { const response = await register(url, body); assert.equal(response.status, 201); return response.json(); }
function authorizeParams(address, clientId, challenge, extra = {}) {
  return { client_id: clientId, redirect_uri: CLAUDE, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "st-1", resource: address + "/mcp", ...extra };
}
function decide(url, cookie, body, headers = { Origin: url }) {
  return fetch(url + "/oauth/authorize", { method: "POST", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: JSON.stringify({ ...shown.get(cookie), ...body }) });
}
/** Register, approve as the key's person and return the code plus what is needed to exchange it. */
async function approve(fx, key, extra = {}) {
  const registered = await client(fx.url, extra.registration);
  const { verifier, challenge } = pkce();
  const cookie = await signIn(fx.url, key);
  const response = await decide(fx.url, cookie, { ...authorizeParams(fx.address, registered.client_id, challenge, extra.params), decision: "approve" });
  assert.equal(response.status, 200);
  const redirect = new URL((await response.json()).redirect);
  return { clientId: registered.client_id, verifier, cookie, redirect, code: redirect.searchParams.get("code") };
}
function token(url, fields, headers = {}) {
  return fetch(url + "/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields).toString() });
}
async function connect(fx, key, extra) {
  const grant = await approve(fx, key, extra);
  const response = await token(fx.url, { grant_type: "authorization_code", code: grant.code, redirect_uri: CLAUDE, code_verifier: grant.verifier, client_id: grant.clientId, resource: fx.address + "/mcp" });
  assert.equal(response.status, 200);
  return { ...grant, ...(await response.json()) };
}
let nextId = 1;
const rpc = (url, bearer, method, params) => fetch(url + "/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(bearer ? { Authorization: "Bearer " + bearer } : {}) },
  body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, ...(params ? { params } : {}) }) });
const tools = async (url, bearer) => (await (await rpc(url, bearer, "tools/list")).json()).result.tools.map(tool => tool.name);

test("discovery: protected-resource, authorization-server and OIDC-compatible metadata name the brain", async (t) => {
  const { url } = await fixture(t);
  for (const route of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    const response = await fetch(url + route);
    assert.equal(response.status, 200, route);
    assert.deepEqual(await response.json(), { resource: url + "/mcp", authorization_servers: [url], bearer_methods_supported: ["header"], resource_name: "jumpyBrain" });
  }
  const server = await (await fetch(url + "/.well-known/oauth-authorization-server")).json();
  assert.equal(server.issuer, url);
  assert.equal(server.authorization_endpoint, url + "/oauth/authorize");
  assert.equal(server.token_endpoint, url + "/oauth/token");
  assert.equal(server.registration_endpoint, url + "/oauth/register");
  assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(server.token_endpoint_auth_methods_supported, ["none"]);
  assert.deepEqual(server.grant_types_supported, ["authorization_code", "refresh_token"]);
  assert.equal(server.client_id_metadata_document_supported, undefined, "no CIMD: Claude falls back to DCR");
  const openid = await (await fetch(url + "/.well-known/openid-configuration")).json();
  assert.equal(openid.issuer, url);
  assert.equal(openid.jwks_uri, url + "/oauth/jwks");
  assert.deepEqual(openid.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(await (await fetch(url + "/oauth/jwks")).json(), { keys: [] });
  assert.equal((await fetch(url + "/.well-known/oauth-authorization-server", { method: "POST" })).status, 405);
  assert.equal((await fetch(url + "/.well-known/oauth-authorization-server/other")).status, 401, "unknown well-known paths are not discovery documents");
});

test("registration: public clients only, https or loopback redirects, bounded untrusted names", async (t) => {
  const { url, address } = await fixture(t);
  const refused = async (body, error) => { const response = await register(url, body); assert.equal(response.status, 400, JSON.stringify(body)); assert.equal((await response.json()).error, error); };
  await refused({ redirect_uris: [] }, "invalid_redirect_uri");
  await refused({ redirect_uris: undefined }, "invalid_redirect_uri");
  await refused({ redirect_uris: ["http://evil.example/cb"] }, "invalid_redirect_uri");
  await refused({ redirect_uris: ["https://claude.ai/cb#frag"] }, "invalid_redirect_uri");
  await refused({ redirect_uris: ["https://user:pw@claude.ai/cb"] }, "invalid_redirect_uri");
  await refused({ redirect_uris: ["javascript:alert(1)"] }, "invalid_redirect_uri");
  // Bounded so the largest possible state fits its file limit: four ASCII URIs of at most 256 characters.
  await refused({ redirect_uris: Array.from({ length: 5 }, (_, index) => CLAUDE + index) }, "invalid_redirect_uri");
  await refused({ redirect_uris: ["https://claude.ai/" + "a".repeat(240)] }, "invalid_redirect_uri");
  await refused({ redirect_uris: ["https://claude.ai/cb/\u00e9"] }, "invalid_redirect_uri");
  await refused({ grant_types: ["client_credentials"] }, "invalid_client_metadata");
  await refused({ response_types: ["token"] }, "invalid_client_metadata");
  const malformed = await fetch(url + "/oauth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
  assert.equal(malformed.status, 400);
  assert.equal((await fetch(url + "/oauth/register")).status, 405);

  const confidential = await client(url, { token_endpoint_auth_method: "client_secret_post", client_name: "<b>Evil</b>\u0000‮ app" });
  assert.equal(confidential.token_endpoint_auth_method, "none", "every registration is a public client");
  assert.equal(confidential.client_secret, undefined);
  assert.equal(confidential.client_name, "<b>Evil</b> app");
  const loopback = await client(url, { client_name: "Claude Code", redirect_uris: ["http://localhost:4567/callback"] });
  assert.deepEqual(loopback.grant_types, ["authorization_code", "refresh_token"]);

  // The consent page escapes the name, shows where it returns and warns for loopback-only apps.
  const { challenge } = pkce();
  const page = await fetch(url + "/oauth/authorize?" + new URLSearchParams(authorizeParams(address, confidential.client_id, challenge)));
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes("&lt;b&gt;Evil&lt;/b&gt; app") && !html.includes("<b>Evil"));
  assert.ok(html.includes("Returns to <strong>claude.ai</strong>"));
  assert.match(page.headers.get("content-security-policy"), /script-src 'nonce-[A-Za-z0-9_-]+'.*frame-ancestors 'none'/);
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.equal(page.headers.get("cache-control"), "no-store");
  const local = await (await fetch(url + "/oauth/authorize?" + new URLSearchParams(authorizeParams(address, loopback.client_id, challenge, { redirect_uri: "http://localhost:9999/callback" })))).text();
  assert.ok(local.includes("Only continue if you just started this on this computer."), "loopback redirects may use any port, with a warning");

  assert.equal(redirectUriMatches(["http://127.0.0.1:1/cb"], "http://127.0.0.1:2/cb"), true);
  assert.equal(redirectUriMatches(["http://127.0.0.1:1/cb"], "http://127.0.0.1:2/other"), false);
  assert.equal(redirectUriMatches(["https://claude.ai/cb"], "https://claude.ai:444/cb"), false, "only loopback ignores the port");
});

test("authorize: errors never redirect; only the signed-in person's own decision returns to the app", async (t) => {
  const fx = await fixture(t);
  const { url, address } = fx;
  const registered = await client(url);
  const { challenge } = pkce();
  const get = params => fetch(url + "/oauth/authorize?" + new URLSearchParams(params), { redirect: "manual" });
  for (const params of [authorizeParams(address, "00000000-0000-0000-0000-000000000000", challenge), authorizeParams(address, registered.client_id, challenge, { redirect_uri: "https://claude.ai/api/mcp/other" })]) {
    const response = await get(params);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("location"), null);
  }
  // Registration is open, so an error redirect would make the brain a redirector to any registered https URL.
  const expectError = async (extra, error) => {
    const response = await get({ ...authorizeParams(address, registered.client_id, challenge), ...extra });
    assert.equal(response.status, 400, JSON.stringify(extra));
    assert.equal(response.headers.get("location"), null);
    assert.ok((await response.text()).includes(`(${error})`), error);
  };
  await expectError({ code_challenge_method: "plain" }, "invalid_request");
  await expectError({ code_challenge: "" }, "invalid_request");
  await expectError({ response_type: "token" }, "unsupported_response_type");
  await expectError({ resource: "https://elsewhere.example/mcp" }, "invalid_target");
  await expectError({ state: "s".repeat(2049) }, "invalid_request");

  // The decision: exact Origin, session cookie, and Cancel returns access_denied.
  const cookie = await signIn(url, fx.writer.token);
  const body = { ...authorizeParams(address, registered.client_id, challenge), decision: "approve" };
  assert.equal((await decide(url, cookie, body, {})).status, 403, "no Origin");
  assert.equal((await decide(url, cookie, body, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await decide(url, undefined, body)).status, 401, "not signed in");
  assert.equal((await decide(url, undefined, { ...body, decision: "deny" })).status, 401, "Cancel returns to the app only for a signed-in person");
  const invalid = await decide(url, cookie, { ...body, code_challenge_method: "plain" });
  assert.equal(invalid.status, 400, "a refused request is answered on the page, not by a redirect");
  assert.equal((await invalid.json()).redirect, undefined);
  // The decision names the person the page showed; someone else signed in since (another tab) gets consent again.
  const other = await signIn(url, fx.reader.token);
  const switched = await decide(url, other, { ...body, ...shown.get(cookie) });
  assert.equal(switched.status, 409);
  assert.equal((await switched.json()).error.code, "signed_in_changed");
  assert.equal((await decide(url, cookie, { ...body, role: "admin" })).status, 409, "the role shown must still be the role");
  const denied = new URL((await (await decide(url, cookie, { ...body, decision: "deny" })).json()).redirect);
  assert.equal(denied.searchParams.get("error"), "access_denied");
  assert.equal(denied.searchParams.get("state"), "st-1");
  const approved = new URL((await (await decide(url, cookie, body)).json()).redirect);
  assert.match(approved.searchParams.get("code"), /^jboc_/);
  assert.equal(approved.searchParams.get("state"), "st-1");
  assert.equal(approved.searchParams.get("iss"), address);
});

test("token: PKCE, redirect_uri and client checks; a code works once and its reuse ends the grant; codes expire", async (t) => {
  const fx = await fixture(t);
  const { url } = fx;
  const exchange = (grant, fields = {}) => token(url, { grant_type: "authorization_code", code: grant.code, redirect_uri: CLAUDE, code_verifier: grant.verifier, client_id: grant.clientId, ...fields });

  const wrongVerifier = await approve(fx, fx.writer.token);
  const pkceFail = await exchange(wrongVerifier, { code_verifier: pkce().verifier });
  assert.equal(pkceFail.status, 400);
  assert.equal((await pkceFail.json()).error, "invalid_grant");
  assert.equal((await exchange(wrongVerifier)).status, 400, "a failed attempt spends the code");

  const wrongRedirect = await approve(fx, fx.writer.token);
  assert.equal((await (await exchange(wrongRedirect, { redirect_uri: "https://claude.ai/api/mcp/other" })).json()).error, "invalid_grant");
  const wrongClient = await approve(fx, fx.writer.token);
  const other = await client(url);
  assert.equal((await (await exchange(wrongClient, { client_id: other.client_id })).json()).error, "invalid_grant");
  const unknown = await exchange(wrongClient, { client_id: "00000000-0000-0000-0000-000000000000" });
  assert.equal(unknown.status, 401);
  assert.equal((await unknown.json()).error, "invalid_client");
  assert.equal((await (await exchange(wrongClient, { resource: "https://elsewhere.example/mcp" })).json()).error, "invalid_target");
  assert.equal((await token(url, { grant_type: "password", client_id: other.client_id })).status, 400);
  assert.equal((await fetch(url + "/oauth/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 400, "form bodies only");

  const good = await approve(fx, fx.writer.token);
  const first = await exchange(good);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  const tokens = await first.json();
  assert.deepEqual(Object.keys(tokens).sort(), ["access_token", "expires_in", "refresh_token", "token_type"]);
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.expires_in, 3600);
  assert.ok((await tools(url, tokens.access_token)).includes("remember"));
  const reuse = await exchange(good);
  assert.equal((await reuse.json()).error, "invalid_grant");
  assert.equal((await rpc(url, tokens.access_token, "ping")).status, 401, "reusing a code ends the grant it created");

  const late = await approve(fx, fx.writer.token);
  fx.clock.now += 5 * 60 * 1000 + 1;
  assert.equal((await (await exchange(late)).json()).error, "invalid_grant", "codes expire after five minutes");

  // HTTP Basic carrying the client ID is accepted for public clients.
  const basic = await approve(fx, fx.writer.token);
  const viaBasic = await token(url, { grant_type: "authorization_code", code: basic.code, redirect_uri: CLAUDE, code_verifier: basic.verifier },
    { Authorization: "Basic " + Buffer.from(basic.clientId + ":").toString("base64") });
  assert.equal(viaBasic.status, 200);

  // Only hashes are stored, in a private file.
  const file = path.join(fx.root, ".jumpybrain", "oauth.json");
  assert.equal((await stat(file)).mode & 0o077, 0);
  const saved = await (await import("node:fs/promises")).readFile(file, "utf8");
  assert.ok(!saved.includes(tokens.access_token) && !saved.includes(tokens.refresh_token) && !saved.includes(good.code));
});

test("refresh: access tokens expire after an hour; refresh rotates; a reused refresh token ends the grant", async (t) => {
  const fx = await fixture(t);
  const { url } = fx;
  const first = await connect(fx, fx.writer.token);
  const refresh = (refreshToken, clientId = first.clientId) => token(url, { grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId });
  fx.clock.now += 60 * 60 * 1000;
  assert.equal((await rpc(url, first.access_token, "ping")).status, 401, "expired after one hour");
  const second = await (await refresh(first.refresh_token)).json();
  assert.ok(second.access_token && second.refresh_token && second.refresh_token !== first.refresh_token);
  assert.equal((await rpc(url, second.access_token, "ping")).status, 200);
  const other = await client(url);
  assert.equal((await (await refresh(second.refresh_token, other.client_id)).json()).error, "invalid_grant", "bound to its client");
  const third = await (await refresh(second.refresh_token)).json();
  assert.equal((await rpc(url, second.access_token, "ping")).status, 401, "rotation replaces the access token");
  // Replaying a rotated refresh token (theft signal) ends the whole grant.
  const replay = await refresh(first.refresh_token);
  assert.equal(replay.status, 400);
  assert.equal((await replay.json()).error, "invalid_grant");
  assert.equal((await rpc(url, third.access_token, "ping")).status, 401);
  assert.equal((await (await refresh(third.refresh_token)).json()).error, "invalid_grant");
});

test("refresh: a refresh token names its grant, so replay after any number of rotations ends it", async (t) => {
  const fx = await fixture(t);
  const { url } = fx;
  const first = await connect(fx, fx.writer.token);
  const refresh = refreshToken => token(url, { grant_type: "refresh_token", refresh_token: refreshToken, client_id: first.clientId });
  assert.match(first.refresh_token, /^jbor_[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
  const family = token => token.split(".").slice(0, 2).join(".");
  // A thief holding the current token rotates six times; the person's client then presents its stale one.
  let latest = first;
  for (let round = 0; round < 6; round++) { const response = await refresh(latest.refresh_token); assert.equal(response.status, 200); latest = await response.json(); }
  assert.equal(family(latest.refresh_token), family(first.refresh_token), "grant ID and family secret stay across rotations");
  assert.equal((await rpc(url, latest.access_token, "ping")).status, 200);
  assert.equal((await (await refresh(first.refresh_token)).json()).error, "invalid_grant");
  assert.equal((await rpc(url, latest.access_token, "ping")).status, 401, "reuse ended the grant");
  assert.equal((await (await refresh(latest.refresh_token)).json()).error, "invalid_grant");
  // Unknown grant IDs and the old token format are refused without effect on other grants.
  const other = await connect(fx, fx.writer.token);
  assert.equal((await (await refresh("jbor_" + randomUUID() + "." + randomBytes(32).toString("base64url"))).json()).error, "invalid_grant");
  assert.equal((await (await refresh("jbor_" + randomBytes(32).toString("base64url"))).json()).error, "invalid_grant");
  assert.equal((await rpc(url, other.access_token, "ping")).status, 200);
});

test("refresh: a made-up token naming a live grant is refused and leaves it working; a wrong rotating secret with the right family ends it", async (t) => {
  const fx = await fixture(t);
  const { url } = fx;
  const first = await connect(fx, fx.writer.token);
  const refresh = refreshToken => token(url, { grant_type: "refresh_token", refresh_token: refreshToken, client_id: first.clientId });
  const [prefix, family] = first.refresh_token.split(".");
  const random = () => randomBytes(32).toString("base64url");
  // Grant IDs are not secret (the /claude page, DELETE URLs): knowing one does not end the grant.
  assert.equal((await (await refresh(prefix + "." + random() + "." + random())).json()).error, "invalid_grant");
  assert.equal((await (await refresh(prefix + "." + random())).json()).error, "invalid_grant", "the two-part format was never released");
  for (const malformed of [prefix + "." + family, prefix + "." + family + "." + random() + "." + random(), prefix + "." + family + "." + random().slice(1) + "*"])
    assert.equal((await (await refresh(malformed)).json()).error, "invalid_grant");
  assert.equal((await rpc(url, first.access_token, "ping")).status, 200, "the grant still works");
  const second = await refresh(first.refresh_token);
  assert.equal(second.status, 200, "its current refresh token still rotates");
  const latest = await second.json();
  // Only a token issued for the grant carries its family secret: a stale or wrong rotating secret is reuse and ends it.
  assert.equal((await (await refresh(prefix + "." + family + "." + random())).json()).error, "invalid_grant");
  assert.equal((await rpc(url, latest.access_token, "ping")).status, 401, "reuse ended the grant");
  assert.equal((await (await refresh(latest.refresh_token)).json()).error, "invalid_grant");
});

test("token: when every grant slot holds a working grant, the exchange answers 503 temporarily_unavailable", async (t) => {
  const fx = await fixture(t);
  const grant = await approve(fx, fx.writer.token);
  // 32 people with 32 working grants each fill all 1024 slots.
  const file = path.join(fx.root, ".jumpybrain", "oauth.json");
  const state = JSON.parse(await readFile(file, "utf8")), time = new Date(fx.clock.now).toISOString(), hex = value => createHash("sha256").update(value).digest("hex");
  for (let person = 0; person < 32; person++) {
    const { credential } = await fx.access.issue({ name: "P" + person, role: "reader" });
    const { binding } = await fx.access.authenticateIdBinding(credential.id);
    for (let index = 0; index < 32; index++) {
      const id = randomUUID();
      state.grants.push({ id, keyId: credential.id, binding, clientId: grant.clientId, clientName: "Claude", createdAt: time, lastUsedAt: time,
        accessHash: hex("a" + id), accessExpiresAt: time, familyHash: hex("f" + id), refreshHash: hex("r" + id) });
    }
  }
  await writeFile(file, JSON.stringify(state));
  const response = await token(fx.url, { grant_type: "authorization_code", code: grant.code, redirect_uri: CLAUDE, code_verifier: grant.verifier, client_id: grant.clientId });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "temporarily_unavailable");
});

test("cascade: role change, revoke, key replacement and admin sign-out apply to Claude on the next request", async (t) => {
  const fx = await fixture(t);
  const { url, access } = fx;
  const admin = { Authorization: "Bearer " + OPERATOR };

  const reader = await connect(fx, fx.reader.token);
  assert.deepEqual((await tools(url, reader.access_token)).sort(), ["recall", "search", "show"]);
  const refused = await (await rpc(url, reader.access_token, "tools/call", { name: "remember", arguments: { title: "Nope", body: "Readers cannot save." } })).json();
  assert.equal(refused.result.isError, true, "a reader grant cannot call remember");
  assert.equal((await fetch(url + "/access/" + fx.reader.credential.id, { method: "PATCH", headers: { ...admin, "Content-Type": "application/json" }, body: JSON.stringify({ role: "writer" }) })).status, 200);
  assert.ok((await tools(url, reader.access_token)).includes("remember"), "a role change applies at once");

  // Admin list counts connected Claude apps; Sign out devices ends them too.
  const people = await (await fetch(url + "/access/people", { headers: admin })).json();
  assert.equal(people.people.find(item => item.id === fx.reader.credential.id).claudeApps, 1);
  const signedOut = await (await fetch(url + "/access/" + fx.reader.credential.id + "/sessions", { method: "DELETE", headers: admin })).json();
  assert.deepEqual(signedOut, { ended: 1, claudeApps: 1 });
  assert.equal((await rpc(url, reader.access_token, "ping")).status, 401);
  assert.equal((await (await token(url, { grant_type: "refresh_token", refresh_token: reader.refresh_token, client_id: reader.clientId })).json()).error, "invalid_grant");

  // Replacing the key ends its grants, even when replaced outside this server's routes.
  const writer = await connect(fx, fx.writer.token);
  assert.equal((await rpc(url, writer.access_token, "ping")).status, 200);
  await access.replaceToken(fx.writer.credential.id);
  assert.equal((await rpc(url, writer.access_token, "ping")).status, 401);
  assert.equal((await (await token(url, { grant_type: "refresh_token", refresh_token: writer.refresh_token, client_id: writer.clientId })).json()).error, "invalid_grant");

  // Revoking a key ends its grants; the HTTP route also removes them.
  const ann = await access.issue({ name: "Ann", role: "writer" });
  const annGrant = await connect(fx, ann.token);
  assert.equal((await fetch(url + "/access/" + ann.credential.id, { method: "DELETE", headers: admin })).status, 200);
  assert.equal((await rpc(url, annGrant.access_token, "ping")).status, 401);
  const after = await (await fetch(url + "/access/people", { headers: admin })).json();
  assert.equal(after.people.find(item => item.id === ann.credential.id).claudeApps, 0);

  // Removing Claude grants after a replacement or revoke is cleanup: when it fails, the change still answers.
  const bob = await access.issue({ name: "Bob", role: "writer" });
  await connect(fx, bob.token);
  const file = path.join(fx.root, ".jumpybrain", "oauth.json");
  await chmod(file, 0o644);
  t.after(() => chmod(file, 0o600).catch(() => {}));
  const replaced = await fetch(url + "/access/" + bob.credential.id + "/key", { method: "POST", headers: admin });
  assert.equal(replaced.status, 200, "the new secret is not lost to a cleanup failure");
  assert.match((await replaced.json()).token, /^jb_/);
  assert.equal((await fetch(url + "/access/" + bob.credential.id, { method: "DELETE", headers: admin })).status, 200);
});

test("grants routes: each person lists and disconnects only their own Claude apps", async (t) => {
  const fx = await fixture(t);
  const { url } = fx;
  const rita = await connect(fx, fx.reader.token);
  const will = await connect(fx, fx.writer.token, { registration: { client_name: "Claude Code", redirect_uris: [CLAUDE] } });
  const list = async (headers) => { const response = await fetch(url + "/oauth/grants", { headers }); assert.equal(response.status, 200); return (await response.json()).grants; };
  const ritaGrants = await list({ Cookie: rita.cookie });
  assert.equal(ritaGrants.length, 1);
  assert.deepEqual(Object.keys(ritaGrants[0]).sort(), ["clientName", "createdAt", "id", "lastUsedAt"]);
  assert.equal(ritaGrants[0].clientName, "Claude");
  const willGrants = await list({ Authorization: "Bearer " + fx.writer.token });
  assert.deepEqual(willGrants.map(item => item.clientName), ["Claude Code"]);
  assert.equal((await fetch(url + "/oauth/grants")).status, 401);
  assert.equal((await fetch(url + "/oauth/grants", { headers: { Authorization: "Bearer " + rita.access_token } })).status, 401, "an OAuth token is not a key");

  const remove = (id, headers) => fetch(url + "/oauth/grants/" + id, { method: "DELETE", headers });
  assert.equal((await remove(willGrants[0].id, { Cookie: rita.cookie, Origin: url })).status, 404, "never another person's");
  assert.equal((await remove("not-an-id", { Cookie: rita.cookie, Origin: url })).status, 404);
  assert.equal((await remove(ritaGrants[0].id, { Cookie: rita.cookie })).status, 403, "cookie writes need the brain's own origin");
  assert.equal((await remove(ritaGrants[0].id, { Cookie: rita.cookie, Origin: "https://evil.example" })).status, 403);
  const gone = await remove(ritaGrants[0].id, { Cookie: rita.cookie, Origin: url });
  assert.equal(gone.status, 204, "a reader may disconnect their own app");
  assert.equal((await rpc(url, rita.access_token, "ping")).status, 401);
  assert.deepEqual(await list({ Cookie: rita.cookie }), []);
  assert.equal((await rpc(url, will.access_token, "ping")).status, 200, "the other person's app is untouched");
  assert.equal((await remove(willGrants[0].id, { Authorization: "Bearer " + fx.writer.token })).status, 204);
  assert.equal((await rpc(url, will.access_token, "ping")).status, 401);
});

test("path-prefixed brain: discovery, consent and tokens use the prefixed address", async (t) => {
  const fx = await fixture(t, { basePath: "/team" });
  const { url, address } = fx;
  const challenge = await rpc(url, undefined, "ping");
  assert.equal(challenge.headers.get("www-authenticate"), `Bearer resource_metadata="${address}/.well-known/oauth-protected-resource"`);
  // Below a stripping proxy the brain sees address-relative paths; a proxy that forwards root-level
  // well-known requests unstripped makes the RFC 9728 / RFC 8414 path-inserted forms reach it too.
  for (const route of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource/team/mcp"]) {
    const metadata = await (await fetch(url + route)).json();
    assert.equal(metadata.resource, address + "/mcp", route);
    assert.deepEqual(metadata.authorization_servers, [address]);
  }
  for (const route of ["/.well-known/openid-configuration", "/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/team", "/.well-known/openid-configuration/team"]) {
    const metadata = await (await fetch(url + route)).json();
    assert.equal(metadata.issuer, address, route);
    assert.equal(metadata.token_endpoint, address + "/oauth/token");
  }
  const connected = await connect(fx, fx.writer.token);
  assert.equal(connected.redirect.searchParams.get("iss"), address);
  assert.ok((await tools(url, connected.access_token)).includes("remember"));
  // A resource naming the root (another brain's address) is refused.
  const registered = await client(url);
  const refused = await fetch(url + "/oauth/authorize?" + new URLSearchParams(authorizeParams(address, registered.client_id, pkce().challenge, { resource: url + "/mcp" })), { redirect: "manual" });
  assert.equal(refused.status, 400);
  assert.ok((await refused.text()).includes("(invalid_target)"));
  // A forwarded public address (Host + X-Forwarded-Proto) names the brain in metadata.
  const forwarded = await new Promise((resolve, reject) => http.get(url + "/.well-known/oauth-protected-resource", { headers: { Host: "brain.example.com", "X-Forwarded-Proto": "https" } }, response => {
    let body = ""; response.on("data", chunk => { body += chunk; }); response.on("end", () => resolve(JSON.parse(body)));
  }).on("error", reject));
  assert.equal(forwarded.resource, "https://brain.example.com/team/mcp");
});

test("store: bounded, fail-closed state and grant inactivity", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-oauth-store-"));
  await initializeMemoryRoot(root);
  t.after(() => rm(root, { recursive: true, force: true }));
  const access = new AccessStore(root);
  t.after(() => access.close());
  const person = await access.issue({ name: "Pia", role: "writer" });
  const clock = { now: Date.now() };
  const store = new OAuthStore(root, id => access.authenticateIdBinding(id), { now: () => clock.now });
  const app = await store.registerClient({ name: "Claude", redirectUris: [CLAUDE] });
  const { verifier, challenge } = pkce();
  const approver = async () => access.authenticateId(person.credential.id);
  const code = await store.createCode({ clientId: app.id, keyId: person.credential.id, redirectUri: CLAUDE, challenge, approver });
  const tokens = await store.exchangeCode({ code, clientId: app.id, redirectUri: CLAUDE, verifier });
  assert.equal((await store.resolveAccessToken(tokens.accessToken)).id, person.credential.id);
  await assert.rejects(store.createCode({ clientId: app.id, keyId: "local-owner:x", redirectUri: CLAUDE, challenge, approver: async () => ({ id: "local-owner:x", name: "Owner", role: "admin" }) }), /no longer works/);
  await assert.rejects(store.createCode({ clientId: app.id, keyId: person.credential.id, redirectUri: CLAUDE, challenge, approver: async () => undefined }), /no longer works/, "the approving session ended");

  // An approval checked before a sign-out cannot leave a working code: sign-out waits for the lock and removes it.
  // Another person with no grant or code yet, so sign-out cannot skip the lock on an empty-state shortcut.
  const racer = await access.issue({ name: "Rex", role: "writer" });
  let entered, release;
  const inside = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const raced = pkce();
  const pending = store.createCode({ clientId: app.id, keyId: racer.credential.id, redirectUri: CLAUDE, challenge: raced.challenge,
    approver: async () => { entered(); await gate; return access.authenticateId(racer.credential.id); } });
  await inside;
  const signedOut = store.endForKey(racer.credential.id);
  release();
  const racedCode = await pending;
  await signedOut;
  assert.deepEqual(await store.exchangeCode({ code: racedCode, clientId: app.id, redirectUri: CLAUDE, verifier: raced.verifier }), { error: "invalid_grant" });
  assert.equal((await store.resolveAccessToken(tokens.accessToken)).id, person.credential.id, "Pia's grant is untouched by Rex's sign-out");

  // One name rule at registration and load: 41 emoji (82 UTF-16 units) register and read back.
  const emoji = await store.registerClient({ name: "😀".repeat(41), redirectUris: [CLAUDE] });
  assert.equal((await new OAuthStore(root, id => access.authenticateIdBinding(id), { now: () => clock.now }).getClient(emoji.id)).name, "😀".repeat(41));
  assert.equal((await store.registerClient({ name: "😀".repeat(100), redirectUris: [CLAUDE] })).name, "😀".repeat(80));
  assert.equal((await store.registerClient({ name: "a".repeat(79) + " b", redirectUris: [CLAUDE] })).name, "a".repeat(79), "a cut never leaves trailing space");
  // Unused for 90 days: the refresh token no longer works.
  clock.now += 89 * 24 * 60 * 60 * 1000;
  assert.equal((await store.list(person.credential.id)).length, 1, "still live after 89 days");
  clock.now += 2 * 24 * 60 * 60 * 1000;
  assert.deepEqual(await store.refresh({ refreshToken: tokens.refreshToken, clientId: app.id }), { error: "invalid_grant" });
  // Public-permission or malformed state fails closed.
  const file = path.join(root, ".jumpybrain", "oauth.json");
  const fs = await import("node:fs/promises");
  await fs.chmod(file, 0o644);
  await assert.rejects(store.getClient(app.id), /private regular file/);
  await fs.chmod(file, 0o600);
  await fs.writeFile(file, "{\"version\":2}");
  await assert.rejects(store.registerClient({ name: "x", redirectUris: [CLAUDE] }), /malformed/);
});

test("store: at capacity only grants that no longer work give way, judged per grant; counts ignore them", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-oauth-cap-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  // Injected key lookup: key id -> current binding.
  const keys = new Map(), hex = value => createHash("sha256").update(value).digest("hex");
  const store = new OAuthStore(root, async id => keys.has(id) ? { principal: { id, name: "P", role: "writer" }, binding: keys.get(id) } : undefined);
  const app = await store.registerClient({ name: "Claude", redirectUris: [CLAUDE] });
  const time = new Date().toISOString(), expires = new Date(Date.now() + 3600_000).toISOString();
  const grant = (keyId, binding) => { const id = randomUUID(); return { id, keyId, binding, clientId: app.id, clientName: "Claude", createdAt: time, lastUsedAt: time,
    accessHash: hex("a" + id), accessExpiresAt: expires, familyHash: hex("f" + id), refreshHash: hex("r" + id) }; };
  // Pia's key was replaced outside this store: her first grant holds the old binding, 31 newer ones the current one.
  const pia = randomUUID();
  keys.set(pia, hex("new"));
  const grants = [grant(pia, hex("old")), ...Array.from({ length: 31 }, () => grant(pia, hex("new")))];
  for (let person = 0; grants.length < 1024; person++) {
    const id = randomUUID(); keys.set(id, hex(id));
    for (let index = 0; index < 32 && grants.length < 1024; index++) grants.push(grant(id, hex(id)));
  }
  const file = path.join(root, ".jumpybrain", "oauth.json");
  const state = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...state, grants }));
  assert.equal((await store.countByKey()).get(pia), 31, "the stale grant is not counted");

  const zoe = randomUUID();
  keys.set(zoe, hex(zoe));
  const { verifier, challenge } = pkce();
  const code = await store.createCode({ clientId: app.id, keyId: zoe, redirectUri: CLAUDE, challenge, approver: async () => ({ id: zoe, name: "Zoe", role: "writer" }) });
  const tokens = await store.exchangeCode({ code, clientId: app.id, redirectUri: CLAUDE, verifier });
  assert.ok(tokens.accessToken, JSON.stringify(tokens));
  assert.equal((await store.list(pia)).length, 31, "only the stale grant gave way; Pia's working grants stay");
  assert.equal((await store.list(zoe)).length, 1);
});

test("store: at the app bound, apps held only by expired codes or inactive grants give way", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-oauth-apps-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const clock = { now: Date.now() };
  const store = new OAuthStore(root, async () => undefined, { now: () => clock.now });
  await store.registerClient({ name: "First", redirectUris: [CLAUDE] });
  const hex = value => createHash("sha256").update(value).digest("hex");
  const old = new Date(clock.now - 91 * 24 * 60 * 60 * 1000).toISOString(), expired = new Date(clock.now - 1000).toISOString(), key = randomUUID();
  // 1024 recently used apps: 256 held only by expired codes, 768 only by grants unused for 91 days.
  const clients = [], codes = [], grants = [];
  for (let index = 0; index < 1024; index++) {
    const id = randomUUID();
    clients.push({ id, name: "App " + index, redirectUris: [CLAUDE], createdAt: old, lastUsedAt: new Date(clock.now).toISOString() });
    if (index < 256) codes.push({ hash: hex("c" + id), clientId: id, keyId: key, binding: hex("b"), redirectUri: CLAUDE, challenge: pkce().challenge, expiresAt: expired });
    else grants.push({ id: randomUUID(), keyId: key, binding: hex("b"), clientId: id, clientName: "App", createdAt: old, lastUsedAt: old, accessHash: hex("a" + id), accessExpiresAt: old, familyHash: hex("f" + id), refreshHash: hex("r" + id) });
  }
  const file = path.join(root, ".jumpybrain", "oauth.json");
  await writeFile(file, JSON.stringify({ version: 1, clients, codes, grants }));
  const added = await store.registerClient({ name: "Claude", redirectUris: [CLAUDE] });
  assert.ok(await store.getClient(added.id));
});
