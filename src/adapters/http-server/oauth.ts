// Claude sign-in for `/mcp`: OAuth 2.1 authorization server routes of a hosted brain. Discovery
// metadata (RFC 9728, RFC 8414, OIDC-compatible), dynamic client registration (RFC 7591), the consent
// page, the token endpoint (authorization code + PKCE S256, refresh rotation) and the person's own
// grant list. State and token checks live in access-control's OAuthStore; this module is transport.
// Contract: access-control.docs.md#claude-oauth-grants and docs/shared-memory-protocol.md#claude-sign-in-oauth.
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AccessError, isLocalOwner, isLoopbackRedirect, PKCE_CHALLENGE, redirectUriMatches, validRedirectUri, type OAuthClient, type OAuthStore, type Principal } from "../access-control/index.js";
import { brainAddress, requestOrigin } from "../mcp/index.js";
import { errorResponse, isJsonError, parseJsonBody, writeJson } from "./routes.js";
import { oauthConsentPageHtml, oauthErrorPageHtml } from "./oauth-page.js";

export interface OAuthHttpHost {
  oauth: OAuthStore;
  basePath: string;
  publicBaseUrl?: string;
  /** The signed-in person from this request's browser session cookie (key re-checked), if any. */
  browserPrincipal: (request: IncomingMessage) => Promise<Principal | undefined>;
}

const MAX_FORM_BYTES = 16 * 1024;
const PAGE_CSP = (nonce: string) => `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

/** Paths this module answers before the hosted auth gate. `/oauth/grants` is not one: it goes through the gate. */
export function isOAuthPath(pathname: string, basePath: string): boolean {
  if (pathname === "/oauth/grants" || pathname.startsWith("/oauth/grants/")) return false;
  return pathname.startsWith("/oauth/") || wellKnownDocument(pathname, basePath) !== undefined;
}

/** Which discovery document a path asks for. Below a stripping proxy the brain sees the address-relative
 * forms; when a proxy forwards root-level well-known requests unstripped it also sees the RFC 9728 / RFC 8414
 * path-inserted forms that name this brain's prefix. */
function wellKnownDocument(pathname: string, basePath: string): "resource" | "server" | "openid" | undefined {
  const suffixes = basePath ? ["", basePath] : [""];
  for (const suffix of suffixes) {
    if (pathname === "/.well-known/oauth-protected-resource" + suffix || pathname === "/.well-known/oauth-protected-resource" + suffix + "/mcp") return "resource";
    if (pathname === "/.well-known/oauth-authorization-server" + suffix) return "server";
    if (pathname === "/.well-known/openid-configuration" + suffix) return "openid";
  }
  return undefined;
}

function serverMetadata(address: string) {
  return {
    issuer: address,
    authorization_endpoint: address + "/oauth/authorize",
    token_endpoint: address + "/oauth/token",
    registration_endpoint: address + "/oauth/register",
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    authorization_response_iss_parameter_supported: true,
  };
}

function oauthError(response: ServerResponse, status: number, error: string, description: string) {
  if (response.destroyed || response.writableEnded) return;
  response.statusCode = status;
  response.setHeader("content-type", "application/json; charset=utf-8");
  response.setHeader("cache-control", "no-store");
  response.setHeader("pragma", "no-cache");
  response.end(JSON.stringify({ error, error_description: description }) + "\n");
}
function json(response: ServerResponse, status: number, body: unknown, cache = "no-store") {
  response.setHeader("cache-control", cache);
  writeJson(response, status, body);
}
const allow = (response: ServerResponse, methods: string) => { response.setHeader("allow", methods); writeJson(response, 405, errorResponse("method_not_allowed", "Use " + methods + ".")); };

async function readForm(request: IncomingMessage): Promise<URLSearchParams | undefined> {
  const type = String(request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_FORM_BYTES) return undefined;
    chunks.push(buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

/** `resource` (RFC 8707), when sent, must name this brain's MCP endpoint. */
function resourceMatches(value: unknown, address: string): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (typeof value !== "string") return false;
  try {
    const given = new URL(value), wanted = new URL(address + "/mcp");
    return !given.hash && given.origin === wanted.origin && given.pathname.replace(/\/+$/, "") === wanted.pathname && !given.search;
  } catch { return false; }
}

type Validated =
  | { kind: "fatal"; message: string }
  | { kind: "ok"; client: OAuthClient; redirectUri: string; state?: string; challenge: string; request: Record<string, string> };

/** Validate an authorization request. Errors are shown on this brain's page and never redirect: registration
 * is open, so redirecting errors would make the brain a redirector to any registered https URL. */
async function validateAuthorization(params: Record<string, unknown>, oauth: OAuthStore, address: string): Promise<Validated> {
  const text = (name: string) => typeof params[name] === "string" ? params[name] as string : undefined;
  const client = await oauth.getClient(text("client_id"));
  if (!client) return { kind: "fatal", message: "This app is not registered with this brain. Start again from Claude." };
  const redirectUri = text("redirect_uri");
  if (!redirectUri || !redirectUriMatches(client.redirectUris, redirectUri)) return { kind: "fatal", message: "This app’s return address does not match its registration. Start again from Claude." };
  const state = text("state");
  const fail = (error: string, description: string): Validated => ({ kind: "fatal", message: `${description} (${error})` });
  if (state !== undefined && state.length > 2048) return fail("invalid_request", "state is too long.");
  if (text("response_type") !== "code") return fail("unsupported_response_type", "Use response_type=code.");
  const challenge = text("code_challenge");
  if (text("code_challenge_method") !== "S256" || !challenge || !PKCE_CHALLENGE.test(challenge)) return fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");
  if (!resourceMatches(params.resource, address)) return fail("invalid_target", "resource must be this brain's MCP endpoint.");
  const scope = text("scope");
  if (scope !== undefined && scope.length > 1024) return fail("invalid_scope", "scope is too long.");
  const request: Record<string, string> = { client_id: client.id, redirect_uri: redirectUri, response_type: "code", code_challenge: challenge, code_challenge_method: "S256" };
  for (const name of ["state", "resource", "scope"]) { const value = text(name); if (value !== undefined) request[name] = value; }
  return { kind: "ok", client, redirectUri, state, challenge, request };
}

/** The authorization response URL: the registered redirect plus code or error, state and issuer (RFC 9207). */
function responseUrl(redirectUri: string, address: string, values: Record<string, string | undefined>): string {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(values)) if (value !== undefined) url.searchParams.set(name, value);
  url.searchParams.set("iss", address);
  return url.href;
}

/** Discovery, registration, consent and token routes. Returns after answering. */
export async function handleOAuthHttp(request: IncomingMessage, response: ServerResponse, host: OAuthHttpHost): Promise<void> {
  const url = new URL(request.url ?? "/", "http://localhost");
  const address = brainAddress(request, { basePath: host.basePath, publicBaseUrl: host.publicBaseUrl });
  const method = request.method ?? "GET";

  const document = wellKnownDocument(url.pathname, host.basePath);
  if (document) {
    if (method !== "GET" && method !== "HEAD") { allow(response, "GET"); return; }
    const body = document === "resource" ? { resource: address + "/mcp", authorization_servers: [address], bearer_methods_supported: ["header"], resource_name: "jumpyBrain" }
      // OIDC-compatible form, served because a path-prefixed issuer is only reachable at `<address>/.well-known/openid-configuration`
      // (MCP discovery order). No ID tokens are issued; the OIDC-required fields only describe that.
      : document === "openid" ? { ...serverMetadata(address), jwks_uri: address + "/oauth/jwks", subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["none"] }
      : serverMetadata(address);
    json(response, 200, body, "public, max-age=300");
    return;
  }
  if (url.pathname === "/oauth/jwks") {
    if (method !== "GET" && method !== "HEAD") { allow(response, "GET"); return; }
    json(response, 200, { keys: [] }, "public, max-age=300"); return;
  }

  if (url.pathname === "/oauth/register") {
    if (method !== "POST") { allow(response, "POST"); return; }
    const body = await parseJsonBody(request, { maxBytes: MAX_FORM_BYTES });
    if (isJsonError(body)) { oauthError(response, 400, "invalid_client_metadata", "Send client metadata as a JSON object."); return; }
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || uris.length < 1 || uris.length > 4 || !uris.every(validRedirectUri)) {
      oauthError(response, 400, "invalid_redirect_uri", "Use one to four https redirect URIs, or http on localhost, of at most 256 printable ASCII characters, without fragments."); return;
    }
    const list = (value: unknown) => value === undefined || (Array.isArray(value) && value.every(item => typeof item === "string"));
    if (!list(body.grant_types) || (Array.isArray(body.grant_types) && !body.grant_types.includes("authorization_code"))
      || !list(body.response_types) || (Array.isArray(body.response_types) && !body.response_types.includes("code"))) {
      oauthError(response, 400, "invalid_client_metadata", "Only the authorization_code grant with response type code is supported."); return;
    }
    let client;
    try { client = await host.oauth.registerClient({ name: body.client_name, redirectUris: uris as string[] }); }
    catch (error) {
      if (error instanceof AccessError && error.code === "registration_limit") { oauthError(response, 503, "temporarily_unavailable", error.message); return; }
      throw error;
    }
    // Every client is public: whatever authentication method was asked for, the answer says `none` (RFC 7591 section 3.2.1).
    json(response, 201, { client_id: client.id, client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000), client_name: client.name,
      redirect_uris: client.redirectUris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" });
    return;
  }

  if (url.pathname === "/oauth/authorize" && method === "GET") {
    const validated = await validateAuthorization(Object.fromEntries(url.searchParams), host.oauth, address);
    const nonce = randomBytes(16).toString("base64url");
    const headers = { "content-security-policy": PAGE_CSP(nonce), "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "cache-control": "no-store", "content-type": "text/html; charset=utf-8" };
    if (validated.kind === "fatal") { response.writeHead(400, headers); response.end(oauthErrorPageHtml(nonce, { basePath: host.basePath, message: validated.message })); return; }
    const brain = address.replace(/^https?:\/\//, "");
    const redirectHost = new URL(validated.redirectUri).hostname;
    response.writeHead(200, headers);
    response.end(oauthConsentPageHtml(nonce, { basePath: host.basePath, brain, clientName: validated.client.name, redirectHost,
      loopbackOnly: validated.client.redirectUris.every(isLoopbackRedirect), request: validated.request }));
    return;
  }

  if (url.pathname === "/oauth/authorize" && method === "POST") {
    // The consent page's own decision: exact Origin (scheme included) like the invite sign-in, a JSON body
    // (a cross-site form cannot send one without a preflight) and the SameSite=Strict session cookie.
    response.setHeader("cache-control", "no-store");
    if (request.headers.origin !== requestOrigin(request)) { writeJson(response, 403, errorResponse("untrusted_origin", "Use the brain’s own page.")); return; }
    const body = await parseJsonBody(request, { maxBytes: MAX_FORM_BYTES });
    if (isJsonError(body)) { writeJson(response, body.statusCode, body.body); return; }
    const validated = await validateAuthorization(body, host.oauth, address);
    if (validated.kind === "fatal") { writeJson(response, 400, errorResponse("invalid_request", validated.message)); return; }
    if (body.decision !== "approve" && body.decision !== "deny") { writeJson(response, 400, errorResponse("invalid_request", "Choose Allow or Cancel.")); return; }
    // Both answers come from the signed-in person the page showed: switching account in another tab re-shows consent.
    const principal = await host.browserPrincipal(request);
    if (!principal) { writeJson(response, 401, errorResponse("auth_required", "Sign in to this brain first.")); return; }
    if (isLocalOwner(principal)) { writeJson(response, 403, errorResponse("forbidden", "Sign in with your own access key.")); return; }
    if (body.key_id !== principal.id || body.role !== principal.role) { writeJson(response, 409, errorResponse("signed_in_changed", "Someone else is signed in now. Check who is signed in and choose again.")); return; }
    if (body.decision === "deny") { writeJson(response, 200, { redirect: responseUrl(validated.redirectUri, address, { error: "access_denied", state: validated.state }) }); return; }
    let code;
    try { code = await host.oauth.createCode({ clientId: validated.client.id, keyId: principal.id, redirectUri: validated.redirectUri, challenge: validated.challenge,
      approver: () => host.browserPrincipal(request) }); }
    catch (error) {
      if (!(error instanceof AccessError)) throw error;
      if (error.code === "code_limit") { writeJson(response, 503, errorResponse("code_limit", error.message)); return; }
      writeJson(response, 403, errorResponse("forbidden", "This access no longer works.")); return;
    }
    writeJson(response, 200, { redirect: responseUrl(validated.redirectUri, address, { code, state: validated.state }) });
    return;
  }
  if (url.pathname === "/oauth/authorize") { allow(response, "GET, POST"); return; }

  if (url.pathname === "/oauth/token") {
    if (method !== "POST") { allow(response, "POST"); return; }
    const form = await readForm(request);
    if (!form) { oauthError(response, 400, "invalid_request", "Send an application/x-www-form-urlencoded body of at most 16 KiB."); return; }
    const value = (name: string) => form.getAll(name).length === 1 ? form.get(name)! : form.has(name) ? null : undefined;
    // Public clients send client_id in the body; HTTP Basic with an empty secret is accepted too.
    let clientId = value("client_id");
    const basic = /^Basic +([A-Za-z0-9+/=]+)$/i.exec(String(request.headers.authorization ?? ""));
    if (clientId === undefined && basic) { try { clientId = decodeURIComponent(Buffer.from(basic[1], "base64").toString("utf8").split(":")[0]); } catch {} }
    if (clientId === null || [ "grant_type", "code", "redirect_uri", "code_verifier", "refresh_token", "resource"].some(name => value(name) === null)) { oauthError(response, 400, "invalid_request", "Each parameter may appear once."); return; }
    if (!clientId || !(await host.oauth.getClient(clientId))) { oauthError(response, 401, "invalid_client", "Unknown client_id."); return; }
    if (!resourceMatches(value("resource"), address)) { oauthError(response, 400, "invalid_target", "resource must be this brain's MCP endpoint."); return; }
    const grantType = value("grant_type");
    let result;
    if (grantType === "authorization_code") {
      if (!value("code") || !value("redirect_uri") || !value("code_verifier")) { oauthError(response, 400, "invalid_request", "code, redirect_uri and code_verifier are required."); return; }
      try { result = await host.oauth.exchangeCode({ code: value("code"), clientId, redirectUri: value("redirect_uri"), verifier: value("code_verifier") }); }
      catch (error) {
        if (error instanceof AccessError && error.code === "grant_limit") { oauthError(response, 503, "temporarily_unavailable", error.message); return; }
        throw error;
      }
    } else if (grantType === "refresh_token") {
      if (!value("refresh_token")) { oauthError(response, 400, "invalid_request", "refresh_token is required."); return; }
      result = await host.oauth.refresh({ refreshToken: value("refresh_token"), clientId });
    } else { oauthError(response, 400, "unsupported_grant_type", "Use authorization_code or refresh_token."); return; }
    if ("error" in result) { oauthError(response, result.error === "invalid_client" ? 401 : 400, result.error, "The grant is invalid, expired, already used or revoked."); return; }
    response.setHeader("pragma", "no-cache");
    json(response, 200, { access_token: result.accessToken, token_type: "Bearer", expires_in: result.expiresIn, refresh_token: result.refreshToken });
    return;
  }

  writeJson(response, 404, errorResponse("not_found", "No such sign-in route."));
}

/** `GET /oauth/grants` and `DELETE /oauth/grants/<id>`, after the hosted auth gate (browser session or bearer key,
 * with its same-origin check for cookie writes). Only the caller's own credential's grants. Returns false if not handled. */
export async function handleOAuthGrants(request: IncomingMessage, response: ServerResponse, principal: Principal, oauth: OAuthStore): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname === "/oauth/grants") {
    if (request.method !== "GET") { allow(response, "GET"); return true; }
    writeJson(response, 200, { grants: await oauth.list(principal.id) });
    return true;
  }
  const match = /^\/oauth\/grants\/([^/]+)$/.exec(url.pathname);
  if (!match) return false;
  if (request.method !== "DELETE") { allow(response, "DELETE"); return true; }
  if (!(await oauth.endGrant(principal.id, match[1]))) { writeJson(response, 404, errorResponse("not_found", "No connected app of yours has this ID.")); return true; }
  response.statusCode = 204; response.end();
  return true;
}
