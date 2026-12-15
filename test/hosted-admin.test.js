// Hosted brain admin: people, invites, role changes, key replacement, last use and the Mac app
// handoff, at the store and over HTTP. Chromium coverage: scripts/hosted-admin-smoke.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AccessStore, ActivityStore, ACTIVITY_INTERVAL_MS, BrowserSessionStore, HANDOFF_LIFETIME_MS } from "../dist/adapters/access-control/index.js";
import { startJumpyBrainHttpServer } from "../dist/server/index.js";
import { initializeMemoryRoot } from "../dist/runtime/index.js";
import { adminPageHtml, invitePageHtml } from "../dist/adapters/http-server/admin-page.js";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { createCollaborationHub } from "../dist/app/collaboration/index.js";
import { createLiveServer } from "../dist/adapters/live/index.js";

async function root(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "jb-hosted-admin-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const principalOf = (access) => (id) => access.authenticateId(id);

test("issueOnce reuses the person for a retried request; setRole and replaceToken keep the entry", async (t) => {
  const dir = await root(t), access = new AccessStore(dir), requestId = "11111111-2222-4333-8444-555555555555";
  const first = await access.issueOnce({ name: "Alice", role: "reader", requestId });
  assert.equal(first.replayed, false); assert.match(first.token, /^jb_/);
  const again = await access.issueOnce({ name: "Alice", role: "reader", requestId });
  assert.equal(again.replayed, true); assert.equal(again.token, undefined); assert.equal(again.credential.id, first.credential.id);
  assert.equal((await access.list()).length, 1);
  assert.equal("requestId" in (await access.list())[0], false, "lists carry no request ID");
  const changed = await access.setRole(first.credential.id, "writer");
  assert.equal(changed.role, "writer"); assert.equal((await access.authenticate(first.token)).role, "writer");
  const replaced = await access.replaceToken(first.credential.id);
  assert.equal(await access.authenticate(first.token), undefined, "old key stops working at cutover");
  assert.equal((await access.authenticate(replaced.token)).id, first.credential.id);
  await access.revoke(first.credential.id);
  assert.equal(await access.setRole(first.credential.id, "admin"), undefined);
  assert.equal(await access.replaceToken(first.credential.id), undefined);
  const raw = await readFile(path.join(dir, ".jumpybrain", "access.json"), "utf8");
  assert.ok(!raw.includes(first.token) && !raw.includes(replaced.token), "hash-only storage");
  // A retry after removal neither revives the entry nor quietly adds a new one; a new request ID does.
  await assert.rejects(access.issueOnce({ name: "Alice", role: "reader", requestId }), (error) => error.code === "request_used");
  assert.equal((await access.issueOnce({ name: "Alice", role: "reader", requestId: "11111111-2222-4333-8444-666666666666" })).replayed, false);
});

test("legacy access and session state load unchanged; malformed handoffs fail closed", async (t) => {
  const dir = await root(t);
  await mkdir(path.join(dir, ".jumpybrain"), { mode: 0o700 });
  const access = new AccessStore(dir), legacy = await access.issue({ name: "Old", role: "writer" });
  assert.equal((await access.list())[0].name, "Old");
  const sessions = new BrowserSessionStore(dir);
  const invite = await sessions.createInvite(legacy.credential.id);
  assert.equal((await sessions.listInvites()).length, 1);
  const file = path.join(dir, ".jumpybrain", "sessions.json"), state = JSON.parse(await readFile(file, "utf8"));
  assert.equal("handoffs" in state, false);
  state.handoffs = [{ id: "nope" }];
  await writeFile(file, JSON.stringify(state), { mode: 0o600 });
  await assert.rejects(new BrowserSessionStore(dir).listInvites(), /malformed/);
  delete state.handoffs; await writeFile(file, JSON.stringify(state), { mode: 0o600 });
  assert.ok(await new BrowserSessionStore(dir).redeemInvite(invite.code, { label: "Browser", principal: principalOf(access) }), "already issued browser invites still work");
});

test("one open invite per person: replace and cancel", async (t) => {
  const dir = await root(t), access = new AccessStore(dir), sessions = new BrowserSessionStore(dir);
  const person = await access.issue({ name: "Bob", role: "reader" });
  const first = await sessions.createInvite(person.credential.id, { replace: true });
  const second = await sessions.createInvite(person.credential.id, { replace: true });
  assert.equal((await sessions.listInvites()).length, 1);
  assert.equal(await sessions.redeemInvite(first.code, { label: "B", principal: principalOf(access) }), undefined, "superseded link is dead");
  assert.equal(await sessions.cancelInvites(person.credential.id), 1);
  assert.equal(await sessions.redeemInvite(second.code, { label: "B", principal: principalOf(access) }), undefined, "cancelled link is dead");
  assert.deepEqual(await sessions.listInvites(), []);
});

test("handoff leaves the invite usable until the app redeems it; concurrent redemption wins once", async (t) => {
  let now = Date.parse("2026-12-15T10:00:00Z");
  const dir = await root(t), access = new AccessStore(dir), sessions = new BrowserSessionStore(dir, { now: () => now });
  const person = await access.issue({ name: "Carol", role: "writer" });
  const invite = await sessions.createInvite(person.credential.id);
  assert.equal(await sessions.createHandoff("jbi_" + "x".repeat(43)), undefined);
  const a = await sessions.createHandoff(invite.code), b = await sessions.createHandoff(invite.code);
  assert.match(a.handoff, /^jbh_/);
  assert.equal(Date.parse(a.expiresAt) - now, HANDOFF_LIFETIME_MS);
  assert.equal((await sessions.listInvites()).length, 1, "opening the app spends nothing");
  const results = await Promise.all([a, b].map((grant) => sessions.redeemHandoff(grant.handoff, { label: "Mac app", principal: principalOf(access) })));
  const won = results.filter(Boolean);
  assert.equal(won.length, 1);
  assert.equal(won[0].session.kind, "app"); assert.equal(won[0].principal.role, "writer");
  assert.deepEqual(await sessions.listInvites(), [], "the invite is spent by the app");
  assert.equal(await sessions.redeemInvite(invite.code, { label: "B", principal: principalOf(access) }), undefined);
  // Expired handoffs are refused and pruned.
  const later = await sessions.createInvite(person.credential.id), grant = await sessions.createHandoff(later.code);
  now += HANDOFF_LIFETIME_MS + 1;
  assert.equal(await sessions.redeemHandoff(grant.handoff, { label: "Mac app", principal: principalOf(access) }), undefined);
  assert.equal((await sessions.listInvites()).length, 1, "an expired handoff leaves the invite usable");
  // A handoff for a revoked person yields nothing.
  const fresh = await sessions.createHandoff(later.code);
  await access.revoke(person.credential.id);
  assert.equal(await sessions.redeemHandoff(fresh.handoff, { label: "Mac app", principal: principalOf(access) }), undefined);
  const raw = await readFile(path.join(dir, ".jumpybrain", "sessions.json"), "utf8");
  for (const secret of [invite.code, later.code, a.handoff, b.handoff, fresh.handoff, won[0].secret]) assert.ok(!raw.includes(secret));
});

test("activity is written at most hourly per key, bounded and private", async (t) => {
  let now = Date.parse("2026-12-15T10:00:00Z");
  const dir = await root(t), activity = new ActivityStore(dir, { now: () => now }), id = "11111111-2222-4333-8444-555555555555";
  await activity.observe(id);
  const file = path.join(dir, ".jumpybrain", "activity.json"), first = await stat(file);
  assert.equal(first.mode & 0o077, 0);
  now += 60_000; await activity.observe(id);
  assert.equal((await activity.list())[id], "2026-12-15T10:00:00.000Z", "not rewritten within the interval");
  assert.equal((await stat(file)).mtimeMs, first.mtimeMs);
  now += ACTIVITY_INTERVAL_MS; await activity.observe(id);
  assert.equal((await activity.list())[id], new Date(now).toISOString());
  await activity.observe("not a key id");
  assert.equal(Object.keys(await activity.list()).length, 1);
  // A second process sees the same state and does not rewrite inside the interval.
  assert.equal((await new ActivityStore(dir, { now: () => now + 1000 }).list())[id], new Date(now).toISOString());
  await writeFile(file, "{", { mode: 0o600 });
  await new ActivityStore(dir).observe(id); // never throws
  await assert.rejects(new ActivityStore(dir).list(), /malformed/);
});

test("operator and local-owner use writes no activity state", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jb-hosted-admin-")), activity = new ActivityStore(dir);
  let started;
  t.after(async () => { await started?.close(); await rm(dir, { recursive: true, force: true }); });
  await activity.observe("bootstrap:0123456789abcdef");
  await activity.observe("local-owner:root-1");
  await activity.close();
  await assert.rejects(stat(path.join(dir, ".jumpybrain", "activity.json")), { code: "ENOENT" });
  // Reads through a server authorized only by a bootstrap key leave no activity file either.
  await initializeMemoryRoot(dir);
  started = await startJumpyBrainHttpServer({ root: dir, apiKeys: ["operator-only-key"], port: 0, autoIndex: false });
  const response = await fetch(started.url + "/capabilities", { headers: { Authorization: "Bearer operator-only-key" } });
  assert.equal(response.status, 200);
  await new Promise((done) => setTimeout(done, 50));
  assert.equal((await readdir(path.join(dir, ".jumpybrain")).catch(() => [])).includes("activity.json"), false);
});

test("activity state that is malformed fails closed for admins", async (t) => {
  const dir = await root(t), id = "11111111-2222-4333-8444-555555555555";
  await new ActivityStore(dir).observe(id);
  await writeFile(path.join(dir, ".jumpybrain", "activity.json"), "{", { mode: 0o600 });
  await assert.rejects(new ActivityStore(dir).list(), /malformed/);
});

async function hosted(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jb-hosted-admin-"));
  let started, closing;
  const server = { get url() { return started.url; }, close: () => (closing ??= started?.close()) };
  // One hook, in order: the server drains before its root is removed.
  t.after(async () => { await server.close(); await rm(dir, { recursive: true, force: true }); });
  await initializeMemoryRoot(dir);
  const access = new AccessStore(dir, { bootstrapKeys: ["operator-fixture-key"] });
  const admin = await access.issue({ name: "Admin", role: "admin" }), reader = await access.issue({ name: "Reader", role: "reader" });
  started = await startJumpyBrainHttpServer({ root: dir, apiKeys: ["operator-fixture-key"], accessStore: access, port: 0, autoIndex: false });
  const call = async (route, { key = admin.token, method = "GET", body, headers = {} } = {}) => {
    const response = await fetch(server.url + route, { method, headers: { ...(key ? { Authorization: "Bearer " + key } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    let packet = null; try { packet = await response.json(); } catch {}
    return { status: response.status, packet };
  };
  return { dir, access, admin, reader, server, call };
}

test("HTTP: invite a person idempotently, list without secrets, change role, protect self, replace key", async (t) => {
  const { dir, admin, reader, call, server } = await hosted(t);
  const requestId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const created = await call("/access/people", { method: "POST", body: { name: "alice@example.com", role: "reader", requestId } });
  assert.equal(created.status, 201); assert.match(created.packet.invite.code, /^jbi_/); assert.match(created.packet.token, /^jb_/);
  const retried = await call("/access/people", { method: "POST", body: { name: "alice@example.com", role: "reader", requestId } });
  assert.equal(retried.status, 200); assert.equal(retried.packet.replayed, true); assert.equal(retried.packet.person.id, created.packet.person.id);
  assert.equal(retried.packet.token, undefined);
  for (const role of [["reader"], { toString: () => "admin" }, "Admin"])
    assert.equal((await call("/access/people", { method: "POST", body: { name: "Mallory", role, requestId: "aaaaaaaa-bbbb-4ccc-8ddd-000000000001" } })).status, 400, "only an exact role string is a role");
  assert.equal((await call("/access/" + created.packet.person.id, { method: "PATCH", body: { role: ["admin"] } })).status, 400);
  const supersededHandoff = await fetch(server.url + "/session/invite/handoff", { method: "POST", headers: { "Content-Type": "application/json", Origin: server.url }, body: JSON.stringify({ code: created.packet.invite.code }) });
  assert.equal(supersededHandoff.status, 410, "the retry replaced the lost link");
  const people = await call("/access/people");
  assert.equal(people.status, 200); assert.equal(people.packet.you, admin.credential.id); assert.equal(people.packet.operator, false);
  const alice = people.packet.people.find((item) => item.name === "alice@example.com");
  assert.ok(alice.invite.expiresAt); assert.deepEqual(alice.devices, []);
  const text = JSON.stringify(people.packet);
  assert.ok(!/jb_|jbi_|jbs_|jbh_|tokenHash|codeHash|secretHash|requestId/.test(text), "no secrets or hashes in the list");
  assert.equal((await call("/access/people", { key: reader.token })).status, 403);
  assert.equal((await call("/access/people", { key: reader.token, method: "POST", body: { name: "x", role: "reader", requestId } })).status, 403);
  assert.equal((await call("/access/" + alice.id, { key: reader.token, method: "PATCH", body: { role: "admin" } })).status, 403);
  assert.equal((await call("/access/" + admin.credential.id, { method: "PATCH", body: { role: "reader" } })).packet.error.code, "cannot_change_current");
  assert.equal((await call("/access/" + alice.id, { method: "PATCH", body: { role: "owner" } })).status, 400);
  assert.equal((await call("/access/" + alice.id, { method: "PATCH", body: { role: "writer" } })).packet.credential.role, "writer");
  assert.equal((await call("/capabilities", { key: created.packet.token })).packet.principal.role, "writer");
  assert.equal((await call("/access/" + admin.credential.id + "/key", { method: "POST" })).packet.error.code, "cannot_replace_current");
  const replaced = await call("/access/" + alice.id + "/key", { method: "POST" });
  assert.equal(replaced.status, 200);
  assert.equal((await call("/capabilities", { key: created.packet.token })).status, 401);
  assert.equal((await call("/capabilities", { key: replaced.packet.token })).packet.principal.id, alice.id);
  assert.equal((await call("/access/" + alice.id + "/invites", { method: "DELETE" })).packet.cancelled, 1);
  assert.equal((await call("/access/people", { key: "operator-fixture-key" })).packet.operator, true);
  // Last use: observed across bearer clients.
  const used = (await call("/access/people")).packet.people.find((item) => item.id === alice.id);
  assert.ok(used.lastUsedAt); assert.equal(used.lastUsedApproximate, undefined);
  // A broken activity file costs last use, not the admin page; the file stays for repair.
  await writeFile(path.join(dir, ".jumpybrain", "activity.json"), "{broken");
  assert.equal((await call("/access/people")).status, 200);
  assert.equal(await readFile(path.join(dir, ".jumpybrain", "activity.json"), "utf8"), "{broken");
  // Nothing secret reaches the server log.
  await server.close();
  const logs = path.join(dir, ".jumpybrain", "logs");
  const files = (await readdir(logs, { recursive: true })).filter((name) => /\.(log|jsonl?)$/.test(name));
  assert.ok(files.length > 0, "server logs were written: " + (await readdir(logs, { recursive: true })).join(","));
  for (const name of files) {
    const content = await readFile(path.join(logs, name), "utf8").catch(() => "");
    assert.ok(!/jbi_[A-Za-z0-9_-]{10}|jbs_[A-Za-z0-9_-]{10}|jbh_[A-Za-z0-9_-]{10}|jb_[A-Za-z0-9_-]{10}/.test(content), "no secret in " + name);
  }
});

test("HTTP: Mac app handoff — page asks, app redeems once, app session follows role and removal", async (t) => {
  const { call, server, access } = await hosted(t);
  const created = await call("/access/people", { method: "POST", body: { name: "Mac user", role: "reader", requestId: "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee" } });
  const code = created.packet.invite.code;
  const ask = (headers) => fetch(server.url + "/session/invite/handoff", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ code }) });
  assert.equal((await ask({ Origin: "https://evil.example" })).status, 403);
  const granted = await ask({ Origin: server.url });
  assert.equal(granted.status, 200);
  const { handoff } = await granted.json();
  const redeem = (headers = {}) => fetch(server.url + "/session/app", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ handoff }) });
  assert.equal((await redeem({ Origin: server.url })).status, 403, "web pages cannot redeem");
  const app = await redeem();
  assert.equal(app.status, 200);
  const { secret, session } = await app.json();
  assert.equal(session.kind, "app"); assert.equal(session.label, "Mac app");
  assert.equal((await redeem()).status, 410, "single use");
  assert.equal((await call("/capabilities", { key: secret })).packet.principal.role, "reader");
  assert.equal((await call("/memories/all/status", { key: secret, method: "POST", body: {} })).status, 403, "reader cannot write");
  const id = created.packet.person.id;
  await call("/access/" + id, { method: "PATCH", body: { role: "writer" } });
  assert.equal((await call("/capabilities", { key: secret })).packet.principal.role, "writer");
  const listed = (await call("/access/people")).packet.people.find((item) => item.id === id);
  assert.equal(listed.devices.length, 1); assert.equal(listed.devices[0].kind, "app"); assert.equal(listed.invite, undefined);
  // An app session cannot mint a browser cookie from itself.
  const exchange = await fetch(server.url + "/session", { headers: { Authorization: "Bearer " + secret } });
  assert.equal(exchange.headers.get("set-cookie"), null);
  await call("/access/" + id + "/sessions", { method: "DELETE" });
  assert.equal((await call("/capabilities", { key: secret })).status, 401, "sign-out ends the app session");
  assert.equal((await call("/capabilities", { key: created.packet.token })).status, 200, "the API key keeps working after a device sign-out");
  await call("/access/" + id, { method: "DELETE" });
  assert.equal((await call("/capabilities", { key: created.packet.token })).status, 401);
  assert.equal((await access.list()).find((item) => item.id === id).revokedAt !== undefined, true);
});

test("live: a replaced key closes its own socket; removal retires the person everywhere", async (t) => {
  const dir = await root(t); await initializeMemoryRoot(dir);
  const person = { id: "11111111-2222-4333-8444-555555555555", name: "Alice", role: "writer" };
  let tokens = new Set(["old", "other"]), active = true;
  const hub = createCollaborationHub({ root: dir, observeIntervalMs: 0, quietMs: 0 }), server = createServer((_request, response) => response.end());
  const revoked = []; const revoke = hub.revokePrincipal.bind(hub); hub.revokePrincipal = (id) => { revoked.push(id); return revoke(id); };
  const live = createLiveServer({ server, hub, authenticate: async (token) => tokens.has(token) ? person : undefined, principalActive: async () => active, revalidateIntervalMs: 15 });
  const sockets = [];
  t.after(async () => { for (const socket of sockets) socket.terminate(); await live.close(); await hub.close(); await new Promise((done) => server.close(done)); });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const url = "ws://127.0.0.1:" + server.address().port + "/ws";
  const connect = async (token) => {
    const socket = new WebSocket(url); sockets.push(socket);
    const closed = new Promise((done) => socket.once("close", (code) => done(code)));
    await new Promise((done, fail) => { socket.once("open", done); socket.once("error", fail); });
    const hello = new Promise((done) => socket.once("message", (raw) => done(JSON.parse(String(raw)))));
    socket.send(JSON.stringify({ id: "1", method: "hello", params: { token, protocol: 2 } }));
    assert.equal((await hello).ok, true);
    return { socket, closed };
  };
  const old = await connect("old"), other = await connect("other");
  tokens.delete("old");
  assert.equal(await old.closed, 1008);
  await new Promise((done) => setTimeout(done, 60));
  assert.deepEqual(revoked, [], "the person still has access: nothing else is retired");
  assert.equal(other.socket.readyState, WebSocket.OPEN);
  active = false; tokens = new Set();
  assert.equal(await other.closed, 1008);
  for (const deadline = Date.now() + 2000; !revoked.length && Date.now() < deadline;) await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(revoked, [person.id]);
});

test("pages are public, content-free and locked down", async (t) => {
  const { server } = await hosted(t);
  for (const route of ["/admin", "/invite"]) {
    const response = await fetch(server.url + route);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.match(response.headers.get("content-security-policy"), /script-src 'nonce-/);
    const html = await response.text();
    assert.ok(!/jb_[A-Za-z0-9]|alice/i.test(html));
    assert.equal((await fetch(server.url + route, { method: "POST" })).status, 405);
  }
  assert.match(adminPageHtml("n", { basePath: "/team" }), /const appBasePath = "\/team"/);
  assert.match(invitePageHtml("n"), /jumpybrain:\/\/invite\?server=/);
  assert.throws(() => adminPageHtml("bad nonce"));
});
