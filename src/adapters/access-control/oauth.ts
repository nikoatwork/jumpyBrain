import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { Principal } from "./index.js";
import { AccessError, privateMode, privateStateDirectory, publishPrivateState, withPrivateStateLock } from "./state-files.js";

// Claude (OAuth 2.1) sign-in state: registered apps, single-use authorization codes and grants.
// Every grant references one access key by ID plus that key's binding, so an OAuth token is never
// a credential of its own: each use re-reads the key, and revoking or replacing it ends the grant.
// Only hashes of codes and tokens are stored. Contract: access-control.docs.md#claude-oauth-grants.

const DAY_MS = 24 * 60 * 60 * 1000;
export const OAUTH_ACCESS_TOKEN_LIFETIME_MS = 60 * 60 * 1000;
export const OAUTH_CODE_LIFETIME_MS = 5 * 60 * 1000;
/** A grant unused (no token use or refresh) for this long ends. */
export const OAUTH_GRANT_INACTIVITY_MS = 90 * DAY_MS;
/** A registered app with no grant and no pending code is forgotten after this long. */
export const OAUTH_IDLE_CLIENT_MS = 30 * DAY_MS;
/** Last use is written at most this often while an access token is in use. */
const TOUCH_MS = 60 * 60 * 1000;
// With these caps the largest possible state stays under MAX_STATE_BYTES (arithmetic: access-control.docs.md#claude-oauth-grants).
const MAX_CLIENTS = 1024, MAX_CODES = 256, MAX_GRANTS = 1024, MAX_GRANTS_PER_KEY = 32, MAX_REDIRECTS = 4, MAX_STATE_BYTES = 4 * 1024 * 1024;

interface StoredClient { id: string; name: string; redirectUris: string[]; createdAt: string; lastUsedAt: string; }
interface StoredCode { hash: string; clientId: string; keyId: string; binding: string; redirectUri: string; challenge: string; expiresAt: string; usedAt?: string; grantId?: string; }
interface StoredGrant {
  id: string; keyId: string; binding: string; clientId: string; clientName: string; createdAt: string; lastUsedAt: string;
  accessHash: string; accessExpiresAt: string; familyHash: string; refreshHash: string;
}
interface OAuthState { version: 1; clients: StoredClient[]; codes: StoredCode[]; grants: StoredGrant[]; }
/** What the person sees for one connected app; never a secret. */
export interface OAuthGrantView { id: string; clientName: string; createdAt: string; lastUsedAt: string; }
export interface OAuthClient { id: string; name: string; redirectUris: string[]; }
export interface OAuthTokens { accessToken: string; refreshToken: string; expiresIn: number; grant: OAuthGrantView; }
export type OAuthTokenError = "invalid_grant" | "invalid_client";
/** The principal and key binding for a credential ID, read fresh (`AccessStore.authenticateIdBinding`). */
export type OAuthKeyLookup = (keyId: string) => Promise<{ principal: Principal; binding: string } | undefined>;
export interface OAuthStoreOptions { now?: () => number; }

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const secret = (prefix: string) => prefix + randomBytes(32).toString("base64url");
// A refresh token is `jbor_<grant id>.<family secret>.<rotating secret>`: the family secret is fixed per grant (only its hash
// is stored) and proves the token was issued for that grant, so only an issued token that is no longer current counts as reuse.
const CODE = /^jboc_[A-Za-z0-9_-]{43}$/, ACCESS = /^jboa_[A-Za-z0-9_-]{43}$/, REFRESH = /^jbor_([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})\.[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f-]{36}$/, HASH = /^[0-9a-f]{64}$/;
const KEY_ID = /^(?:[0-9a-f-]{36}|bootstrap:[0-9a-f]{16})$/;
/** PKCE (RFC 7636): verifier and S256 challenge alphabets and lengths. */
export const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
export const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const validTime = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
/** One rule for registration and load: a stored name is exactly what `oauthClientName` makes of it. */
const validName = (value: unknown): value is string => typeof value === "string" && oauthClientName(value) === value;
const safeEqualHex = (left: string, right: string) => left.length === right.length && timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));

/** A display name from untrusted client metadata: control characters removed, trimmed, at most 80 code points. */
export function oauthClientName(value: unknown): string {
  const cleaned = typeof value === "string" ? value.replace(/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim() : "";
  return cleaned ? [...cleaned].slice(0, 80).join("").trimEnd() : "Unnamed app";
}
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Registrable redirect: https anywhere, or http on a loopback address (RFC 8252); no fragment or user info.
 * At most 256 printable ASCII characters other than `"` and `\`, so stored URIs never grow when serialized. */
export function validRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 256 || !/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(value)) return false;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.hash || value.includes("#") || url.username || url.password) return false;
  return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
}
export const isLoopbackRedirect = (value: string) => { try { const url = new URL(value); return url.protocol === "http:" && LOOPBACK.has(url.hostname); } catch { return false; } };
/** Exact match, except that a loopback redirect may use any port (RFC 8252 section 7.3; Claude Code uses `localhost`). */
export function redirectUriMatches(registered: readonly string[], presented: unknown): boolean {
  if (typeof presented !== "string" || !validRedirectUri(presented)) return false;
  if (registered.includes(presented)) return true;
  if (!isLoopbackRedirect(presented)) return false;
  const without = (value: string) => { const url = new URL(value); url.port = ""; return url.href; };
  const wanted = without(presented);
  return registered.some(item => isLoopbackRedirect(item) && without(item) === wanted);
}
/** PKCE S256: BASE64URL(SHA256(verifier)) equals the challenge. */
export function pkceMatches(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== "string" || !PKCE_VERIFIER.test(verifier)) return false;
  const computed = createHash("sha256").update(verifier).digest("base64url");
  return computed.length === challenge.length && timingSafeEqual(Buffer.from(computed), Buffer.from(challenge));
}

/** Claude sign-in state in private `<root>/.jumpybrain/oauth.json`. Operational state, not memory. */
export class OAuthStore {
  private rootPromise?: Promise<string>;
  private readonly rootArgument: string;
  private readonly now: () => number;
  private readonly key: OAuthKeyLookup;
  private cache?: { stamp: string; state: OAuthState; byAccess: Map<string, StoredGrant> };
  private touching = new Set<string>();
  constructor(root: string, key: OAuthKeyLookup, options: OAuthStoreOptions = {}) {
    this.rootArgument = path.resolve(root);
    this.key = key;
    this.now = options.now ?? Date.now;
  }
  private async paths() {
    const root = await (this.rootPromise ??= realpath(this.rootArgument)), directory = await privateStateDirectory(root);
    return { directory, file: path.join(directory, "oauth.json") };
  }
  private async load(useCache: boolean): Promise<{ state: OAuthState; byAccess: Map<string, StoredGrant> }> {
    const { file } = await this.paths();
    let bytes: Buffer, stamp: string;
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !privateMode(stat.mode) || stat.size > MAX_STATE_BYTES)
        throw new AccessError("oauth_state_unsafe", "Claude sign-in state must be a private regular file.");
      stamp = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
      if (useCache && this.cache?.stamp === stamp) return this.cache;
      bytes = await readFile(file);
      if (bytes.length > MAX_STATE_BYTES) throw new AccessError("oauth_state_invalid", "Claude sign-in state exceeds its bound.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") { this.cache = undefined; return { state: { version: 1, clients: [], codes: [], grants: [] }, byAccess: new Map() }; }
      throw error;
    }
    let state: OAuthState;
    try {
      state = JSON.parse(bytes.toString("utf8"));
      if (!state || state.version !== 1 || !Array.isArray(state.clients) || !Array.isArray(state.codes) || !Array.isArray(state.grants)
        || state.clients.length > MAX_CLIENTS || state.codes.length > MAX_CODES || state.grants.length > MAX_GRANTS) throw new Error();
      const ids = new Set<string>(), hashes = new Set<string>();
      const unique = (set: Set<string>, value: string) => { if (set.has(value)) throw new Error(); set.add(value); };
      for (const item of state.clients) {
        if (!item || typeof item.id !== "string" || !UUID.test(item.id) || !validName(item.name) || !Array.isArray(item.redirectUris)
          || item.redirectUris.length < 1 || item.redirectUris.length > MAX_REDIRECTS || !item.redirectUris.every(validRedirectUri)
          || !validTime(item.createdAt) || !validTime(item.lastUsedAt)) throw new Error();
        unique(ids, item.id);
      }
      for (const item of state.codes) {
        if (!item || typeof item.hash !== "string" || !HASH.test(item.hash) || typeof item.clientId !== "string" || !UUID.test(item.clientId)
          || typeof item.keyId !== "string" || !KEY_ID.test(item.keyId) || typeof item.binding !== "string" || !HASH.test(item.binding)
          || !validRedirectUri(item.redirectUri) || typeof item.challenge !== "string" || !PKCE_CHALLENGE.test(item.challenge) || !validTime(item.expiresAt)
          || (item.usedAt !== undefined && !validTime(item.usedAt)) || (item.grantId !== undefined && (typeof item.grantId !== "string" || !UUID.test(item.grantId)))) throw new Error();
        unique(hashes, item.hash);
      }
      for (const item of state.grants) {
        if (!item || typeof item.id !== "string" || !UUID.test(item.id) || typeof item.keyId !== "string" || !KEY_ID.test(item.keyId)
          || typeof item.binding !== "string" || !HASH.test(item.binding) || typeof item.clientId !== "string" || !UUID.test(item.clientId)
          || !validName(item.clientName) || !validTime(item.createdAt) || !validTime(item.lastUsedAt) || typeof item.accessHash !== "string" || !HASH.test(item.accessHash)
          || !validTime(item.accessExpiresAt) || typeof item.familyHash !== "string" || !HASH.test(item.familyHash)
          || typeof item.refreshHash !== "string" || !HASH.test(item.refreshHash)) throw new Error();
        unique(ids, item.id); unique(hashes, item.accessHash); unique(hashes, item.familyHash); unique(hashes, item.refreshHash);
      }
    } catch { throw new AccessError("oauth_state_invalid", "Claude sign-in state is malformed or unsupported; repair it explicitly."); }
    const loaded = { state, byAccess: new Map(state.grants.map(item => [item.accessHash, item] as const)) };
    if (useCache) this.cache = { stamp, ...loaded };
    return loaded;
  }
  private active(grant: StoredGrant) { return this.now() - Date.parse(grant.lastUsedAt) < OAUTH_GRANT_INACTIVITY_MS; }
  private async mutate<T>(operation: (state: OAuthState) => T | Promise<T>): Promise<T> {
    const { directory, file } = await this.paths();
    return withPrivateStateLock(directory, "oauth", async () => {
      const { state } = await this.load(false), before = JSON.stringify(state);
      const result = await operation(state);
      this.prune(state);
      if (JSON.stringify(state) !== before) { await publishPrivateState(directory, "oauth", file, state); this.cache = undefined; }
      return result;
    });
  }

  /** Drop what can never be used again: expired codes, inactive grants and long-idle unused apps. */
  private prune(state: OAuthState) {
    const now = this.now();
    state.codes = state.codes.filter(item => Date.parse(item.expiresAt) > now);
    state.grants = state.grants.filter(item => this.active(item));
    const referenced = new Set([...state.codes.map(item => item.clientId), ...state.grants.map(item => item.clientId)]);
    state.clients = state.clients.filter(item => referenced.has(item.id) || now - Date.parse(item.lastUsedAt) < OAUTH_IDLE_CLIENT_MS);
  }

  /** Dynamic client registration (RFC 7591), public clients only. At the bound, the longest-idle app
   * without a grant or pending code gives way; apps in use are never evicted. */
  async registerClient(input: { name: unknown; redirectUris: readonly string[] }): Promise<OAuthClient & { createdAt: string }> {
    if (!Array.isArray(input?.redirectUris) || input.redirectUris.length < 1 || input.redirectUris.length > MAX_REDIRECTS || !input.redirectUris.every(validRedirectUri))
      throw new AccessError("invalid_redirect_uri", "Use https redirect URIs, or http on localhost.");
    const time = new Date(this.now()).toISOString();
    const client: StoredClient = { id: randomUUID(), name: oauthClientName(input.name), redirectUris: [...new Set(input.redirectUris)], createdAt: time, lastUsedAt: time };
    return this.mutate(state => {
      // Expired codes and inactive grants no longer hold their app, so they cannot block registration.
      this.prune(state);
      if (state.clients.length >= MAX_CLIENTS) {
        const referenced = new Set([...state.codes.map(item => item.clientId), ...state.grants.map(item => item.clientId)]);
        const idle = state.clients.filter(item => !referenced.has(item.id)).sort((a, b) => Date.parse(a.lastUsedAt) - Date.parse(b.lastUsedAt))[0];
        if (!idle) throw new AccessError("registration_limit", "This brain has too many connected apps.");
        state.clients = state.clients.filter(item => item !== idle);
      }
      state.clients.push(client);
      return { id: client.id, name: client.name, redirectUris: client.redirectUris, createdAt: client.createdAt };
    });
  }
  async getClient(id: unknown): Promise<OAuthClient | undefined> {
    if (typeof id !== "string" || !UUID.test(id)) return undefined;
    const item = (await this.load(true)).state.clients.find(entry => entry.id === id);
    return item ? { id: item.id, name: item.name, redirectUris: [...item.redirectUris] } : undefined;
  }

  /** A single-use authorization code after the person approved. `approver` (the approving browser session's
   * current principal) and the key are re-read inside this store's lock: a sign-out either ends the session
   * first and is refused here, or its `endForKey` (same lock) removes the code. The key is checked again at exchange. */
  async createCode(input: { clientId: string; keyId: string; redirectUri: string; challenge: string; approver: () => Promise<Principal | undefined> }): Promise<string> {
    if (typeof input?.challenge !== "string" || !PKCE_CHALLENGE.test(input.challenge)) throw new AccessError("invalid_request", "PKCE S256 is required.");
    const code = secret("jboc_"), now = this.now();
    await this.mutate(async state => {
      const found = KEY_ID.test(input.keyId) && (await input.approver())?.id === input.keyId ? await this.key(input.keyId) : undefined;
      if (!found || found.principal.id !== input.keyId) throw new AccessError("access_denied", "This access no longer works.");
      const client = state.clients.find(item => item.id === input.clientId);
      if (!client || !redirectUriMatches(client.redirectUris, input.redirectUri)) throw new AccessError("invalid_client", "Unknown app or redirect.");
      state.codes = state.codes.filter(item => Date.parse(item.expiresAt) > now);
      if (state.codes.length >= MAX_CODES) throw new AccessError("code_limit", "Too many sign-ins are waiting; try again in a few minutes.");
      client.lastUsedAt = new Date(now).toISOString();
      state.codes.push({ hash: digest(code), clientId: client.id, keyId: input.keyId, binding: found.binding, redirectUri: input.redirectUri,
        challenge: input.challenge, expiresAt: new Date(now + OAUTH_CODE_LIFETIME_MS).toISOString() });
    });
    return code;
  }

  /** New access and refresh tokens; `family` is the grant's family secret, which every refresh token of the grant carries. */
  private issue(grant: StoredGrant, family: string): { accessToken: string; refreshToken: string } {
    const accessToken = secret("jboa_"), refreshToken = secret(`jbor_${grant.id}.${family}.`), now = this.now();
    grant.accessHash = digest(accessToken);
    grant.accessExpiresAt = new Date(now + OAUTH_ACCESS_TOKEN_LIFETIME_MS).toISOString();
    grant.refreshHash = digest(refreshToken);
    grant.lastUsedAt = new Date(now).toISOString();
    return { accessToken, refreshToken };
  }
  private tokens(grant: StoredGrant, issued: { accessToken: string; refreshToken: string }): OAuthTokens {
    return { ...issued, expiresIn: Math.round(OAUTH_ACCESS_TOKEN_LIFETIME_MS / 1000), grant: view(grant) };
  }

  /** Authorization-code grant. A code works once: a second use ends the grant it created (OAuth 2.1 section 4.1.3). */
  async exchangeCode(input: { code: unknown; clientId: unknown; redirectUri: unknown; verifier: unknown }): Promise<OAuthTokens | { error: OAuthTokenError }> {
    if (typeof input.code !== "string" || !CODE.test(input.code)) return { error: "invalid_grant" };
    const hash = digest(input.code);
    if (!(await this.load(true)).state.codes.some(item => item.hash === hash)) return { error: "invalid_grant" };
    return this.mutate(async state => {
      const code = state.codes.find(item => item.hash === hash);
      if (!code) return { error: "invalid_grant" as const };
      if (code.usedAt) {
        state.grants = state.grants.filter(item => item.id !== code.grantId);
        return { error: "invalid_grant" as const };
      }
      // Any failed attempt spends the code, so it cannot be tried again.
      code.usedAt = new Date(this.now()).toISOString();
      if (Date.parse(code.expiresAt) <= this.now() || input.clientId !== code.clientId || input.redirectUri !== code.redirectUri || !pkceMatches(input.verifier, code.challenge))
        return { error: "invalid_grant" as const };
      const client = state.clients.find(item => item.id === code.clientId);
      const found = await this.key(code.keyId);
      if (!client || !found || found.binding !== code.binding) return { error: "invalid_grant" as const };
      const time = new Date(this.now()).toISOString(), family = randomBytes(32).toString("base64url");
      const grant: StoredGrant = { id: randomUUID(), keyId: code.keyId, binding: code.binding, clientId: client.id, clientName: client.name, createdAt: time, lastUsedAt: time,
        accessHash: "", accessExpiresAt: time, familyHash: digest(family), refreshHash: "" };
      const issued = this.issue(grant, family);
      // Bounded per key: that key's least recently used grant gives way, never another person's.
      const own = state.grants.filter(item => item.keyId === code.keyId).sort((a, b) => Date.parse(a.lastUsedAt) - Date.parse(b.lastUsedAt));
      const evict = new Set(own.slice(0, Math.max(0, own.length - (MAX_GRANTS_PER_KEY - 1))));
      state.grants = state.grants.filter(item => !evict.has(item) && this.active(item));
      if (state.grants.length >= MAX_GRANTS) {
        // At capacity, grants that no longer work (key revoked, or bound to a replaced secret) give way first.
        const current = await this.bindings(state.grants);
        state.grants = state.grants.filter(item => current.get(item.keyId) === item.binding);
      }
      if (state.grants.length >= MAX_GRANTS) throw new AccessError("grant_limit", "This brain has too many connected apps.");
      state.grants.push(grant);
      code.grantId = grant.id;
      client.lastUsedAt = time;
      return this.tokens(grant, issued);
    });
  }

  /** Refresh-token grant with rotation and reuse detection (RFC 9700 section 4.14.2). The token names its grant and carries
   * the grant's family secret. A valid family secret authenticates membership in the grant's token family; without it the
   * token is refused with the grant untouched (grant IDs are not secret). With it, a non-current rotating part is treated
   * as suspected reuse and ends the grant. */
  async refresh(input: { refreshToken: unknown; clientId: unknown }): Promise<OAuthTokens | { error: OAuthTokenError }> {
    const parts = typeof input.refreshToken === "string" ? REFRESH.exec(input.refreshToken) : null;
    if (!parts) return { error: "invalid_grant" };
    const [, grantId, family] = parts, familyHash = digest(family), hash = digest(parts[0]);
    if (!(await this.load(true)).state.grants.some(item => item.id === grantId)) return { error: "invalid_grant" };
    return this.mutate(async state => {
      const grant = state.grants.find(item => item.id === grantId);
      if (!grant || !safeEqualHex(grant.familyHash, familyHash)) return { error: "invalid_grant" as const };
      if (!safeEqualHex(grant.refreshHash, hash)) { state.grants = state.grants.filter(item => item !== grant); return { error: "invalid_grant" as const }; }
      if (!this.active(grant) || grant.clientId !== input.clientId) return { error: "invalid_grant" as const };
      const found = await this.key(grant.keyId);
      if (!found || found.binding !== grant.binding) { state.grants = state.grants.filter(item => item !== grant); return { error: "invalid_grant" as const }; }
      const issued = this.issue(grant, family);
      const client = state.clients.find(item => item.id === grant.clientId);
      if (client) client.lastUsedAt = grant.lastUsedAt;
      return this.tokens(grant, issued);
    });
  }

  /** `/mcp` bearer resolver: an unexpired access token to its key's current principal, or nothing.
   * The key is re-read on every call, so revocation, key replacement and role changes apply at once. */
  async resolveAccessToken(token: string): Promise<Principal | undefined> {
    if (typeof token !== "string" || !ACCESS.test(token)) return undefined;
    const hash = digest(token);
    const grant = (await this.load(true)).byAccess.get(hash);
    if (!grant || !safeEqualHex(grant.accessHash, hash) || Date.parse(grant.accessExpiresAt) <= this.now() || !this.active(grant)) return undefined;
    const found = await this.key(grant.keyId);
    if (!found || found.principal.id !== grant.keyId || found.binding !== grant.binding) return undefined;
    if (this.now() - Date.parse(grant.lastUsedAt) >= TOUCH_MS) void this.touch(grant.id).catch(() => {});
    return found.principal;
  }
  private async touch(id: string): Promise<void> {
    if (this.touching.has(id)) return;
    this.touching.add(id);
    try {
      await this.mutate(state => {
        const grant = state.grants.find(item => item.id === id);
        if (grant && this.now() - Date.parse(grant.lastUsedAt) >= TOUCH_MS) grant.lastUsedAt = new Date(this.now()).toISOString();
      });
    } finally { this.touching.delete(id); }
  }

  /** The person's own connected apps (grants that still work), most recently used first. */
  async list(keyId: string): Promise<OAuthGrantView[]> {
    if (typeof keyId !== "string" || !KEY_ID.test(keyId)) return [];
    const found = await this.key(keyId);
    if (!found) return [];
    return (await this.load(true)).state.grants.filter(item => item.keyId === keyId && item.binding === found.binding && this.active(item))
      .sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt)).map(view);
  }
  /** Counts of grants that still work per key, for the admin list (no secrets, no app names). */
  async countByKey(): Promise<Map<string, number>> {
    const grants = (await this.load(true)).state.grants.filter(item => this.active(item)), current = await this.bindings(grants), counts = new Map<string, number>();
    for (const item of grants) if (current.get(item.keyId) === item.binding) counts.set(item.keyId, (counts.get(item.keyId) ?? 0) + 1);
    return counts;
  }
  /** Each key's current binding (undefined once revoked), read once per key. */
  private async bindings(grants: StoredGrant[]): Promise<Map<string, string | undefined>> {
    const current = new Map<string, string | undefined>();
    for (const item of grants) if (!current.has(item.keyId)) current.set(item.keyId, (await this.key(item.keyId))?.binding);
    return current;
  }
  /** Disconnect one app, only if it belongs to `keyId`. */
  async endGrant(keyId: string, id: string): Promise<boolean> {
    if (typeof id !== "string" || !UUID.test(id) || typeof keyId !== "string") return false;
    if (!(await this.load(true)).state.grants.some(item => item.id === id && item.keyId === keyId)) return false;
    return this.mutate(state => { const before = state.grants.length; state.grants = state.grants.filter(item => !(item.id === id && item.keyId === keyId)); return state.grants.length < before; });
  }
  /** End every grant and pending code for a key: revocation, key replacement and admin sign-out.
   * Always under the lock, so an approval in progress (`createCode`) cannot persist its code afterwards. */
  async endForKey(keyId: string): Promise<number> {
    if (typeof keyId !== "string" || !KEY_ID.test(keyId)) return 0;
    return this.mutate(current => {
      const before = current.grants.length;
      current.grants = current.grants.filter(item => item.keyId !== keyId);
      current.codes = current.codes.filter(item => item.keyId !== keyId);
      return before - current.grants.length;
    });
  }
}

function view(grant: StoredGrant): OAuthGrantView { return { id: grant.id, clientName: grant.clientName, createdAt: grant.createdAt, lastUsedAt: grant.lastUsedAt }; }
