// Mac app invite handoff (integrations/electron/invite-handoff.mjs): URL validation, confirmation
// before anything is spent, explicit replacement of an existing connection, and a real redemption.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { acceptInvite, parseInviteUrl, redeemHandoff } from "../integrations/electron/invite-handoff.mjs";
import { AccessStore, BrowserSessionStore } from "../dist/adapters/access-control/index.js";
import { startJumpyBrainHttpServer } from "../dist/server/index.js";
import { initializeMemoryRoot } from "../dist/runtime/index.js";

const handoff = "jbh_" + "a".repeat(43);
const url = (server, extra = "") => "jumpybrain://invite?server=" + encodeURIComponent(server) + "&handoff=" + handoff + extra;

test("parseInviteUrl accepts HTTPS brains (with a prefix) and loopback HTTP only", () => {
  assert.deepEqual(parseInviteUrl(url("https://memory.example.com/team/")), { server: "https://memory.example.com/team", handoff, label: "memory.example.com/team" });
  assert.equal(parseInviteUrl(url("http://127.0.0.1:3911")).server, "http://127.0.0.1:3911");
  for (const bad of [
    url("http://memory.example.com"), url("https://user:pw@memory.example.com"), url("https://memory.example.com/?q=1"),
    url("https://memory.example.com/../x"), url("javascript:alert(1)"), url("https://memory.example.com", "&extra=1"),
    "jumpybrain://invite?server=https%3A%2F%2Fa.example&handoff=jbi_" + "a".repeat(43), "jumpybrain://other?server=https%3A%2F%2Fa.example&handoff=" + handoff,
    "https://memory.example.com/invite", url("https://memory.example.com") + "#x", 42, "",
  ]) assert.equal(parseInviteUrl(bad), null, String(bad));
});

test("acceptInvite confirms first, spends nothing on cancel, and names an existing connection", async () => {
  const calls = [];
  const control = async () => ({ revision: 1, activeId: "local", profiles: [{ id: "local", kind: "local", name: "Local brain" }, { id: "team", kind: "remote", name: "Team", url: "https://memory.example.com/team" }] });
  const fetch = async (...args) => { calls.push(args); return new Response(JSON.stringify({ secret: "jbs_" + "b".repeat(43), principal: { name: "Alice", role: "reader" } }), { status: 200 }); };
  const activate = async (_connection, input) => { calls.push(["activate", input]); return { activeId: "team" }; };
  let asked;
  assert.equal(await acceptInvite(url("https://memory.example.com/team"), { connection: {}, control, fetch, activate, confirm: async (prompt) => { asked = prompt; return false; } }), null);
  assert.match(asked.message, /Replace your access to “Team”/); assert.equal(asked.action, "Replace");
  assert.equal(calls.length, 0, "cancel spends nothing");
  await acceptInvite(url("https://other.example.com"), { connection: {}, control, fetch, activate, confirm: async (prompt) => { asked = prompt; return true; } });
  assert.equal(asked.message, "Add other.example.com?");
  const [requestUrl, init] = calls[0];
  assert.equal(requestUrl, "https://other.example.com/session/app");
  assert.equal(init.redirect, "error"); assert.equal(init.headers.Origin, undefined);
  assert.ok(!requestUrl.includes(handoff), "handoff is sent in the body, not the URL");
  assert.deepEqual(calls[1], ["activate", { url: "https://other.example.com", key: "jbs_" + "b".repeat(43) }]);
  await assert.rejects(acceptInvite("jumpybrain://invite", { connection: {}, control, fetch, activate, confirm: async () => true }), /incomplete/);
  // A blocked switch after redemption retries with the same access instead of spending a second invite.
  calls.length = 0; let attempts = 0;
  const blocked = async (_connection, input) => { calls.push(["activate", input]); if (++attempts === 1) throw new Error("still saving"); return { activeId: "other" }; };
  const retried = [];
  assert.deepEqual(await acceptInvite(url("https://other.example.com"), { connection: {}, control, fetch, activate: blocked, confirm: async () => true, retry: async (error) => { retried.push(error.message); return true; } }), { activeId: "other" });
  assert.deepEqual(retried, ["still saving"]);
  assert.equal(calls.filter(([kind]) => kind !== "activate").length, 1, "redeemed once");
  assert.equal(calls[1][1].key, calls[2][1].key);
  attempts = 0;
  await assert.rejects(acceptInvite(url("https://other.example.com"), { connection: {}, control, fetch, activate: blocked, confirm: async () => true }), /still saving/);
});

test("redeemHandoff explains used links and old servers", async () => {
  await assert.rejects(redeemHandoff({ server: "https://a.example", handoff }, { fetch: async () => new Response("{}", { status: 410 }) }), /no longer works/);
  await assert.rejects(redeemHandoff({ server: "https://a.example", handoff }, { fetch: async () => new Response("{}", { status: 404 }) }), /newer jumpyBrain/);
  await assert.rejects(redeemHandoff({ server: "https://a.example", handoff }, { fetch: async () => { throw new Error("offline"); } }), /Couldn’t reach/);
  await assert.rejects(redeemHandoff({ server: "https://a.example", handoff }, { fetch: async () => new Response(JSON.stringify({ secret: "jb_x" }), { status: 200 }) }), /didn’t accept/);
});

test("a real server redeems the landing page's handoff for a working app credential", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-invite-handoff-"));
  let server;
  t.after(async () => { await server?.close(); await rm(root, { recursive: true, force: true }); });
  await initializeMemoryRoot(root);
  const access = new AccessStore(root), person = await access.issue({ name: "Dana", role: "writer" });
  const invite = await new BrowserSessionStore(root).createInvite(person.credential.id);
  server = await startJumpyBrainHttpServer({ root, apiKeys: [], accessStore: access, port: 0, autoIndex: false });
  const granted = await (await fetch(server.url + "/session/invite/handoff", { method: "POST", headers: { "Content-Type": "application/json", Origin: server.url }, body: JSON.stringify({ code: invite.code }) })).json();
  const parsed = parseInviteUrl("jumpybrain://invite?server=" + encodeURIComponent(server.url) + "&handoff=" + granted.handoff);
  const { secret, principal } = await redeemHandoff(parsed);
  assert.equal(principal.name, "Dana");
  const capabilities = await (await fetch(server.url + "/capabilities", { headers: { Authorization: "Bearer " + secret } })).json();
  assert.equal(capabilities.principal.role, "writer");
  await assert.rejects(redeemHandoff(parsed), /no longer works/);
});
