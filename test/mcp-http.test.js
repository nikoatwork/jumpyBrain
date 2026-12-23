// Remote MCP endpoint (/mcp): auth seam, protocol, role-based tools, limits and path prefixes.
// See src/adapters/mcp/mcp.docs.md.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import { initializeMemoryRoot } from "../dist/runtime/index.js";
import { startJumpyBrainHttpServer } from "../dist/server/index.js";
import { createHash, randomBytes } from "node:crypto";
import { AccessStore, BrowserSessionStore, OAuthStore } from "../dist/adapters/access-control/index.js";
import { callMcpTool, capText } from "../dist/adapters/mcp/index.js";

const logger = { info() {}, warn() {}, error() {}, log() {} };
const OPERATOR = "mcp-operator-key";

async function fixture(t, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-mcp-"));
  await initializeMemoryRoot(root);
  const access = new AccessStore(root);
  const reader = await access.issue({ name: "Rita", role: "reader" });
  const writer = await access.issue({ name: "Will", role: "writer" });
  const server = await startJumpyBrainHttpServer({ root, apiKeys: [OPERATOR], port: 0, autoIndex: false, logger, ...options });
  t.after(async () => { access.close(); await server.close(); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { root, access, url: server.url, reader: reader.token, writer: writer.token, readerId: reader.credential.id };
}

let nextId = 1;
function rpc(url, token, method, params, options = {}) {
  const { headers = {}, path: route = "/mcp" } = options, id = "id" in options ? options.id : nextId++;
  return fetch(url + route, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream",
    ...(token ? { Authorization: "Bearer " + token } : {}), ...headers },
  body: JSON.stringify({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, ...(params === undefined ? {} : { params }) }) });
}
async function call(url, token, name, args) {
  const response = await rpc(url, token, "tools/call", { name, arguments: args });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.result, JSON.stringify(body));
  return body.result;
}
const text = result => result.content.map(part => part.text).join("\n");
const raw = (url, body, token, headers = {}) => fetch(url + "/mcp", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token, ...headers }, body });

test("auth: no token, bad token and revoked key get 401 with the protected-resource challenge", async (t) => {
  const { url, access, reader, readerId } = await fixture(t);
  const none = await rpc(url, undefined, "ping");
  assert.equal(none.status, 401);
  assert.equal(none.headers.get("www-authenticate"), `Bearer resource_metadata="${url}/.well-known/oauth-protected-resource"`);
  assert.equal((await none.json()).error.code, -32001);
  const bad = await rpc(url, "jb_not-a-key", "ping");
  assert.equal(bad.status, 401);
  assert.equal(bad.headers.get("www-authenticate"), `Bearer resource_metadata="${url}/.well-known/oauth-protected-resource", error="invalid_token"`);
  assert.equal((await rpc(url, "browser-session", "ping")).status, 401, "the browser-session placeholder is not a token");
  const ok = await rpc(url, reader, "ping");
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).result, {});
  await access.revoke(readerId);
  assert.equal((await rpc(url, reader, "ping")).status, 401, "revocation applies to the next request");
  // A signed-in browser cookie never authenticates /mcp.
  assert.equal((await fetch(url + "/mcp", { method: "POST", headers: { "Content-Type": "application/json", Cookie: "jumpybrain_session_v3_x=jbs_abc" }, body: "{}" })).status, 401);
});

test("auth: app session secrets, operator keys and Claude OAuth access tokens map to principals", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "jb-mcp-hook-"));
  await initializeMemoryRoot(root);
  const access = new AccessStore(root), sessions = new BrowserSessionStore(root);
  const person = await access.issue({ name: "Ann", role: "writer" });
  const invite = await sessions.createInvite(person.credential.id);
  const grant = await sessions.createHandoff(invite.code);
  const app = await sessions.redeemHandoff(grant.handoff, { label: "Mac app", principal: id => access.authenticateId(id) });
  // A real grant in the brain's own OAuth state (the HTTP sign-in flow is in test/mcp-oauth.test.js).
  const oauth = new OAuthStore(root, id => access.authenticateIdBinding(id)), redirectUri = "https://claude.ai/api/mcp/auth_callback";
  const client = await oauth.registerClient({ name: "Claude", redirectUris: [redirectUri] });
  const verifier = randomBytes(32).toString("base64url");
  const code = await oauth.createCode({ clientId: client.id, keyId: person.credential.id, redirectUri, challenge: createHash("sha256").update(verifier).digest("base64url"),
    approver: () => access.authenticateId(person.credential.id) });
  const { accessToken } = await oauth.exchangeCode({ code, clientId: client.id, redirectUri, verifier });
  const server = await startJumpyBrainHttpServer({ root, apiKeys: [OPERATOR], port: 0, autoIndex: false, logger });
  t.after(async () => { access.close(); await server.close(); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  for (const token of [app.secret, OPERATOR, accessToken]) {
    const response = await rpc(server.url, token, "tools/list");
    assert.equal(response.status, 200, token);
    assert.ok((await response.json()).result.tools.some(tool => tool.name === "remember"));
  }
  await access.revoke(person.credential.id);
  assert.equal((await rpc(server.url, accessToken, "ping")).status, 401, "an OAuth token re-checks its key");
  assert.equal((await rpc(server.url, app.secret, "ping")).status, 401);
});

test("protocol: negotiation, notifications, ping, errors, batches, 405s, Origin and version header", async (t) => {
  const { url, reader, writer } = await fixture(t);
  for (const [asked, answered] of [["2025-06-18", "2025-06-18"], ["2025-03-26", "2025-03-26"], ["2025-11-25", "2025-11-25"], ["1999-01-01", "2025-11-25"]]) {
    const response = await rpc(url, reader, "initialize", { protocolVersion: asked, capabilities: {}, clientInfo: { name: "test", version: "1" } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("mcp-session-id"), null, "stateless");
    const { result } = await response.json();
    assert.equal(result.protocolVersion, answered);
    assert.deepEqual(result.capabilities, { tools: { listChanged: false } });
    assert.equal(result.serverInfo.name, "jumpybrain");
    assert.match(result.instructions, /only when/);
    assert.doesNotMatch(result.instructions, /remember/, "readers are not told about a tool they lack");
  }
  const written = await (await rpc(url, writer, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } })).json();
  assert.match(written.result.instructions, /remember only when the user explicitly asks/);
  const notified = await rpc(url, reader, "notifications/initialized", undefined, { id: undefined });
  assert.equal(notified.status, 202); assert.equal(await notified.text(), "");
  const unknown = await (await rpc(url, reader, "resources/list", {})).json();
  assert.equal(unknown.error.code, -32601);
  const batch = await raw(url, JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]), reader);
  assert.equal(batch.status, 400); assert.equal((await batch.json()).error.code, -32600);
  const malformed = await raw(url, "{not json", reader);
  assert.equal(malformed.status, 400); assert.equal((await malformed.json()).error.code, -32700);
  const noVersion = await raw(url, JSON.stringify({ id: 1, method: "ping" }), reader);
  assert.equal(noVersion.status, 400); assert.equal((await noVersion.json()).error.code, -32600);
  const nullId = await raw(url, JSON.stringify({ jsonrpc: "2.0", id: null, method: "ping" }), reader);
  assert.equal(nullId.status, 400);
  const badParams = await (await rpc(url, reader, "tools/call", ["recall"])).json();
  assert.equal(badParams.error.code, -32602);
  const badTool = await (await rpc(url, reader, "tools/call", { name: "delete_everything", arguments: {} })).json();
  assert.equal(badTool.error.code, -32602);
  for (const method of ["GET", "DELETE", "PUT"]) {
    const response = await fetch(url + "/mcp", { method, headers: { Authorization: "Bearer " + reader } });
    assert.equal(response.status, 405, method); assert.equal(response.headers.get("allow"), "POST");
  }
  assert.equal((await rpc(url, reader, "ping", undefined, { headers: { "MCP-Protocol-Version": "2025-06-18" } })).status, 200);
  assert.equal((await rpc(url, reader, "ping", undefined, { headers: { "MCP-Protocol-Version": "2030-01-01" } })).status, 400);
  assert.equal((await rpc(url, reader, "ping", undefined, { headers: { Origin: "https://evil.example" } })).status, 403);
  assert.equal((await rpc(url, reader, "ping", undefined, { headers: { Origin: "null" } })).status, 403);
  assert.equal((await rpc(url, reader, "ping", undefined, { headers: { Origin: url } })).status, 200, "the brain's own origin");
  assert.equal((await raw(url, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }), reader, { "Content-Type": "text/plain" })).status, 415);
});

test("tools follow the role; a writer's note lands as canonical Markdown and reads back", async (t) => {
  const { root, url, reader, writer } = await fixture(t);
  const names = async token => (await (await rpc(url, token, "tools/list")).json()).result.tools.map(tool => tool.name);
  assert.deepEqual(await names(reader), ["recall", "search", "show"]);
  assert.deepEqual(await names(writer), ["recall", "search", "show", "remember"]);
  assert.deepEqual(await names(OPERATOR), ["recall", "search", "show", "remember"], "admin gets no extra tools");
  const tools = (await (await rpc(url, writer, "tools/list")).json()).result.tools;
  for (const tool of tools) { assert.equal(tool.inputSchema.type, "object"); assert.ok(tool.description.length < 400); }
  assert.equal(tools.find(tool => tool.name === "recall").annotations.readOnlyHint, true);

  const before = await readdir(path.join(root, "notes"));
  const refused = await call(url, reader, "remember", { title: "Reader note", body: "Should not land." });
  assert.equal(refused.isError, true); assert.match(text(refused), /read-only/);
  assert.deepEqual(await readdir(path.join(root, "notes")), before, "nothing written for a reader");

  const invalid = await call(url, writer, "remember", { title: "No body" });
  assert.equal(invalid.isError, true); assert.match(text(invalid), /body is required/);

  const saved = await call(url, writer, "remember", { title: "Release cadence", body: "We ship one release per Berlin day, quillfeather.", type: "decision", tags: ["process"] });
  assert.equal(saved.isError, undefined, text(saved));
  const id = /id (mem_[0-9a-f-]+)/.exec(text(saved))[1];
  const files = (await readdir(path.join(root, "decisions"))).filter(name => name.endsWith(".md"));
  assert.equal(files.length, 1);
  const markdown = await readFile(path.join(root, "decisions", files[0]), "utf8");
  assert.match(markdown, new RegExp(`^---\\n[\\s\\S]*id: "?${id}"?\\n`));
  assert.match(markdown, /title: "?Release cadence"?/);
  assert.match(markdown, /creator_kind: "agent"/);
  assert.match(markdown, /creator_name: "Will · Claude"/);
  assert.match(markdown, /quillfeather/);

  // A page for an existing title extends that page, as CLI remember does.
  assert.match(text(await call(url, writer, "remember", { title: "Team glossary", body: "Brain: the shared notes.", type: "page" })), /^Saved "Team glossary" as pages\//);
  assert.match(text(await call(url, writer, "remember", { title: "Team glossary", body: "Recall: explicit lookup.", type: "page" })), /^Added to the existing page "Team glossary": pages\//);
  const pages = (await readdir(path.join(root, "pages"))).filter(name => name.endsWith(".md"));
  assert.equal(pages.length, 1);
  assert.match(await readFile(path.join(root, "pages", pages[0]), "utf8"), /shared notes[\s\S]*explicit lookup/);

  const byTitle = text(await call(url, reader, "show", { title: "Release cadence" }));
  assert.match(byTitle, new RegExp(`ID: ${id}`)); assert.match(byTitle, /File: decisions\//); assert.match(byTitle, /quillfeather/);
  assert.doesNotMatch(byTitle, /^---$/m, "frontmatter is summarized, not repeated");
  assert.match(text(await call(url, reader, "show", { id })), /quillfeather/);
  const missing = await call(url, reader, "show", { title: "Nothing by this name" });
  assert.equal(missing.isError, true);
  const badId = await call(url, reader, "show", { id: "../../etc/passwd" });
  assert.equal(badId.isError, true); assert.doesNotMatch(text(badId), new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal((await call(url, reader, "show", { id, title: "Release cadence" })).isError, true, "id or title, not both");

  const index = await fetch(url + "/memories/all/index", { method: "POST", headers: { Authorization: "Bearer " + OPERATOR, "Content-Type": "application/json" }, body: "{}" });
  assert.equal(index.status, 200, await index.text());
  const found = text(await call(url, reader, "search", { query: "quillfeather" }));
  assert.match(found, /Release cadence/); assert.match(found, new RegExp(`id ${id}`)); assert.match(found, /decisions\/.*\.md:\d+-\d+/);
  const recalled = await call(url, reader, "recall", { query: "quillfeather", depth: "shallow" });
  assert.equal(recalled.isError, undefined, text(recalled));
  assert.match(text(recalled), /depth shallow/); assert.match(text(recalled), /decisions\/.*\.md:\d+-\d+/); assert.match(text(recalled), /quillfeather/);
  assert.equal((await call(url, reader, "recall", { query: "x", depth: "everything" })).isError, true);
});

test("limits: request bodies are capped and long results end with a truncation marker", async (t) => {
  const { root, url, writer } = await fixture(t);
  const big = await raw(url, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(300 * 1024) } }), writer);
  assert.equal(big.status, 413);

  const id = "mem_99000000-0000-4000-8000-000000000001";
  const body = Array.from({ length: 3000 }, (_, line) => `Line ${line} of a long page.`).join("\n") + "\nEND-MARKER\n";
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "long.md"), `---\nid: ${id}\ntype: page\ntitle: Long page\n---\n${body}`);
  const first = text(await call(url, writer, "show", { id }));
  assert.ok(first.length <= 20_500, String(first.length));
  const next = /offset (\d+)/.exec(first.split("[Truncated:")[1]);
  assert.ok(next, "names the next offset");
  let rest = "", offset = Number(next[1]);
  for (let parts = 0; parts < 10 && offset; parts++) {
    const part = text(await call(url, writer, "show", { id, offset }));
    rest += part; offset = Number(/offset (\d+)\.\]$/.exec(part)?.[1] ?? 0);
  }
  assert.match(rest, /END-MARKER/);
  assert.equal((await call(url, writer, "show", { id, offset: 10_000_000 })).isError, true);

  assert.equal(capText("short", 10, "hint"), "short");
  // The marker counts toward the cap.
  const cut = capText("x".repeat(500), 100, "Narrow it.");
  assert.equal(cut.length <= 100, true, String(cut.length));
  assert.match(cut, /^x+\n\n\[Truncated: showing (\d+) of 500 characters\. Narrow it\.\]$/);
  assert.equal(cut.indexOf("\n"), Number(/showing (\d+)/.exec(cut)[1]));
  for (let max = 40; max < 60; max++) assert.doesNotMatch(capText("a".repeat(5) + "😀".repeat(40), max, "h"), /\uD83D(?!\uDE00)/, "never splits a surrogate pair");
  // Errors are capped too: a validation error echoing a huge argument name stays within the budget.
  const refused = await callMcpTool("search", { query: "x", ["k".repeat(25_000)]: 1 }, { id: "x", name: "X", role: "reader" }, { root, enqueueWrite: op => op() });
  assert.equal(refused.isError, true);
  assert.ok(text(refused).length <= 20_000, String(text(refused).length));
  assert.match(text(refused), /^Unknown argument\(s\): k+[\s\S]*\[Truncated: showing \d+ of \d+ characters\. Narrow the request\.\]$/);
  // Search output is capped too (tool level, small cap).
  const index = await fetch(url + "/memories/all/index", { method: "POST", headers: { Authorization: "Bearer " + OPERATOR, "Content-Type": "application/json" }, body: "{}" });
  assert.equal(index.status, 200);
  const capped = text(await callMcpTool("search", { query: "long page" }, { id: "x", name: "X", role: "reader" }, { root, enqueueWrite: op => op(), maxResultChars: 120 }));
  assert.ok(capped.length <= 120, String(capped.length));
  assert.match(capped, /^Search for "long page"[\s\S]*\n\n\[Truncated: showing \d+ of \d+ characters\. Use a narrower query or a lower limit\.\]$/);
});

test("path-prefixed brain: the route works below the prefix and the challenge names the prefixed address", async (t) => {
  const { url, reader } = await fixture(t, { basePath: "/team" });
  const challenge = await rpc(url, undefined, "ping");
  assert.equal(challenge.headers.get("www-authenticate"), `Bearer resource_metadata="${url}/team/.well-known/oauth-protected-resource"`);
  // fetch cannot set Host; a proxy forwards it.
  const forwarded = await new Promise((resolve, reject) => http.request(url + "/mcp", { method: "POST", headers: { Host: "brain.example.com", "X-Forwarded-Proto": "https", "Content-Type": "application/json" } },
    response => { response.resume(); resolve(response); }).on("error", reject).end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })));
  assert.equal(forwarded.statusCode, 401);
  assert.equal(forwarded.headers["www-authenticate"], `Bearer resource_metadata="https://brain.example.com/team/.well-known/oauth-protected-resource"`);
  assert.equal((await rpc(url, reader, "ping", undefined, { headers: { Origin: url } })).status, 200);

  const configured = await fixture(t, { basePath: "/team", publicBaseUrl: "https://brain.example.com/team/" });
  const mcpCapability = async (server, key) => (await (await fetch(server + "/capabilities", { headers: { Authorization: "Bearer " + key } })).json()).mcp;
  assert.deepEqual(await mcpCapability(url, reader), {}, "the client keeps its own address when no public address is configured");
  assert.deepEqual(await mcpCapability(configured.url, configured.reader), { publicBaseUrl: "https://brain.example.com/team" });
  const named = await rpc(configured.url, undefined, "ping");
  assert.equal(named.headers.get("www-authenticate"), `Bearer resource_metadata="https://brain.example.com/team/.well-known/oauth-protected-resource"`);
  assert.equal((await rpc(configured.url, configured.reader, "ping", undefined, { headers: { Origin: "https://brain.example.com" } })).status, 200);
});
