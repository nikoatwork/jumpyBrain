import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { watchFile, unwatchFile } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { AccessError, privateMode, privateStateDirectory, publishPrivateState, withPrivateStateLock } from "./state-files.js";
export { AccessError } from "./state-files.js";

export type AccessRole = "reader" | "writer" | "admin";
/** Named permissions. Roles are fixed sets of these; there are no custom roles. */
export type AccessCapability = "read" | "write" | "manage_access";
export const ACCESS_CAPABILITIES: readonly AccessCapability[] = Object.freeze(["read", "write", "manage_access"] as const);
export const ROLE_CAPABILITIES: Readonly<Record<AccessRole, readonly AccessCapability[]>> = Object.freeze({
  reader: Object.freeze(["read"] as const),
  writer: Object.freeze(["read", "write"] as const),
  admin: Object.freeze(["read", "write", "manage_access"] as const),
});
export interface Principal { id: string; name: string; role: AccessRole; }
/** The private per-process owner token of this machine. Stored keys have UUID ids and configured keys `bootstrap:` ids, so neither can match. */
export const LOCAL_OWNER_PREFIX = "local-owner:";
export const isLocalOwner = (principal: Principal | undefined): boolean => principal?.id.startsWith(LOCAL_OWNER_PREFIX) ?? false;
export interface AccessCredential extends Principal { createdAt: string; revokedAt?: string; }
/** `requestId` makes a retried invite (a lost response) reuse its person instead of adding another. */
interface StoredCredential extends AccessCredential { tokenHash: string; requestId?: string; }
const REQUEST_ID = /^[0-9a-f-]{36}$/;
const publicCredential = ({ tokenHash: _secret, requestId: _request, ...item }: StoredCredential): AccessCredential => ({ ...item });
interface AccessState { version: 1; generation: number; credentials: StoredCredential[]; }
export interface AccessStoreOptions { bootstrapKeys?: readonly string[]; bootstrapOwner?: {token: string; id: string}; }
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const validRole = (role: unknown): role is AccessRole => typeof role === "string" && ["reader", "writer", "admin"].includes(role);
const safeName = (name: unknown): name is string => typeof name === "string" && name === name.trim() && name.length > 0 && name.length <= 100 && !/[\x00-\x1f\x7f]/.test(name) && Buffer.from(name).toString("utf8") === name;
const safeEqual = (left: string, right: string) => timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));


/** Persistent authorization state. This file is operational data, never an index/cache. */
export class AccessStore {
  private rootPromise?: Promise<string>;
  private rootArgument: string;
  private bootstrap: readonly string[];
  private bootstrapOwner?: {tokenHash: string; id: string};
  private listeners = new Set<() => void>();
  private watchedFile?: string;
  constructor(root: string, options: AccessStoreOptions = {}) {
    this.rootArgument = path.resolve(root);
    this.bootstrapOwner = options.bootstrapOwner ? {tokenHash: digest(options.bootstrapOwner.token), id: options.bootstrapOwner.id} : undefined;
    this.bootstrap = (options.bootstrapKeys ?? []).map(key => key.trim()).filter(Boolean);
  }
  private async paths() {
    const root = await (this.rootPromise ??= realpath(this.rootArgument)), directory = await privateStateDirectory(root);
    return { root, directory, file: path.join(directory, "access.json") };
  }
  private async load(): Promise<AccessState> {
    const { file } = await this.paths();
    let bytes: Buffer;
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !privateMode(stat.mode) || stat.size > 1024 * 1024)
        throw new AccessError("access_state_unsafe", "Access state must be a private regular file.");
      bytes = await readFile(file);
      if (bytes.length > 1024 * 1024) throw new AccessError("access_state_invalid", "Access state exceeds its bound.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, generation: 0, credentials: [] };
      throw error;
    }
    try {
      const state = JSON.parse(bytes.toString("utf8")) as AccessState;
      if (state.version !== 1 || !Number.isSafeInteger(state.generation) || state.generation < 0
        || !Array.isArray(state.credentials) || state.credentials.length > 1024) throw new Error();
      const ids = new Set<string>(), hashes = new Set<string>();
      for (const item of state.credentials) {
        if (!item || typeof item.id !== "string" || !/^[0-9a-f-]{36}$/.test(item.id) || ids.has(item.id)
          || !safeName(item.name) || !validRole(item.role) || !/^[0-9a-f]{64}$/.test(item.tokenHash)
          || hashes.has(item.tokenHash) || typeof item.createdAt !== "string" || !Number.isFinite(Date.parse(item.createdAt))
          || (item.revokedAt !== undefined && (typeof item.revokedAt !== "string" || !Number.isFinite(Date.parse(item.revokedAt))))
          || (item.requestId !== undefined && (typeof item.requestId !== "string" || !REQUEST_ID.test(item.requestId)))) throw new Error();
        ids.add(item.id); hashes.add(item.tokenHash);
      }
      return state;
    } catch { throw new AccessError("access_state_invalid", "Access state is malformed or unsupported; repair it explicitly."); }
  }
  async authenticate(token: string): Promise<Principal | undefined> {
    if (typeof token !== "string" || !token || token.length > 512) return undefined;
    const tokenHash = digest(token);
    for (const key of this.bootstrap) if (safeEqual(digest(key), tokenHash)) return this.bootstrapPrincipal(tokenHash);
    const state = await this.load();
    const item = state.credentials.find(entry => safeEqual(entry.tokenHash, tokenHash));
    return item && !item.revokedAt ? { id: item.id, name: item.name, role: item.role } : undefined;
  }
  private bootstrapPrincipal(tokenHash: string): Principal {
    return { id: this.bootstrapOwner && safeEqual(this.bootstrapOwner.tokenHash,tokenHash) ? this.bootstrapOwner.id : "bootstrap:" + tokenHash.slice(0, 16), name: "Brain operator", role: "admin" };
  }
  /** The current principal for a credential ID, read fresh like `authenticate`; revoked or unknown IDs have none.
   * Browser sessions reference their key by ID, so revoking the key ends them on the next request. */
  async authenticateId(id: string): Promise<Principal | undefined> {
    return (await this.authenticateIdBinding(id))?.principal;
  }
  /** Like `authenticateId`, plus a `binding` that changes whenever the credential's secret is replaced.
   * Claude (OAuth) grants store it, so replacing a key ends them on the next request. It is a hash of
   * the stored hash, never usable as a key. */
  async authenticateIdBinding(id: string): Promise<{ principal: Principal; binding: string } | undefined> {
    if (typeof id !== "string" || !id || id.length > 200) return undefined;
    for (const key of this.bootstrap) { const hash = digest(key), principal = this.bootstrapPrincipal(hash); if (principal.id === id) return { principal, binding: digest("grant\0" + hash) }; }
    const item = (await this.load()).credentials.find(entry => entry.id === id);
    return item && !item.revokedAt ? { principal: { id: item.id, name: item.name, role: item.role }, binding: digest("grant\0" + item.tokenHash) } : undefined;
  }
  async list(): Promise<AccessCredential[]> {
    return (await this.load()).credentials.map(publicCredential);
  }
  private async mutate<T>(operation: (state: AccessState) => T): Promise<T> {
    const { directory, file } = await this.paths();
    return withPrivateStateLock(directory, "access", async () => {
      const state = await this.load(), result = operation(state);
      state.generation++;
      await publishPrivateState(directory, "access", file, state);
      for (const listener of this.listeners) { try { listener(); } catch {} }
      return result;
    });
  }
  async issue(input: { name: string; role: AccessRole }): Promise<{ credential: AccessCredential; token: string }> {
    if (!safeName(input?.name) || !validRole(input?.role)) throw new AccessError("invalid_credential", "Choose a nonempty name and reader, writer or admin role.");
    const token = "jb_" + randomBytes(32).toString("base64url");
    const credential: AccessCredential = { id: randomUUID(), name: input.name, role: input.role, createdAt: new Date().toISOString() };
    await this.mutate(state => {
      if (state.credentials.length >= 1024) throw new AccessError("credential_limit", "Access state has reached its credential bound.");
      state.credentials.push({ ...credential, tokenHash: digest(token) });
    });
    return { credential, token };
  }
  /** Like `issue`, but a repeated `requestId` returns the person it already created, without a token. */
  async issueOnce(input: { name: string; role: AccessRole; requestId: string }): Promise<{ credential: AccessCredential; token?: string; replayed: boolean }> {
    if (!safeName(input?.name) || !validRole(input?.role) || typeof input?.requestId !== "string" || !REQUEST_ID.test(input.requestId))
      throw new AccessError("invalid_credential", "Choose a nonempty name and reader, writer or admin role.");
    const token = "jb_" + randomBytes(32).toString("base64url");
    return this.mutate(state => {
      const existing = state.credentials.find(item => item.requestId === input.requestId);
      // Removed meanwhile (perhaps by another admin): a retry must not quietly restore access.
      if (existing?.revokedAt) throw new AccessError("request_used", "This person was removed. Invite them again.");
      if (existing) return { credential: publicCredential(existing), replayed: true };
      if (state.credentials.length >= 1024) throw new AccessError("credential_limit", "Access state has reached its credential bound.");
      const credential: AccessCredential = { id: randomUUID(), name: input.name, role: input.role, createdAt: new Date().toISOString() };
      state.credentials.push({ ...credential, tokenHash: digest(token), requestId: input.requestId });
      return { credential, token, replayed: false };
    });
  }
  /** Change an active credential's role in place. Every request and live socket re-reads it. */
  async setRole(id: string, role: AccessRole): Promise<AccessCredential | undefined> {
    if (typeof id !== "string" || id.length > 100 || !validRole(role)) throw new AccessError("invalid_credential", "A credential ID and role are required.");
    return this.mutate(state => {
      const item = state.credentials.find(entry => entry.id === id && !entry.revokedAt);
      if (!item) return undefined;
      item.role = role;
      return publicCredential(item);
    });
  }
  /** A new secret for an active credential; the old one stops working at once. ID, name and role stay. */
  async replaceToken(id: string): Promise<{ credential: AccessCredential; token: string } | undefined> {
    if (typeof id !== "string" || id.length > 100) throw new AccessError("invalid_credential", "A credential ID is required.");
    const token = "jb_" + randomBytes(32).toString("base64url");
    return this.mutate(state => {
      const item = state.credentials.find(entry => entry.id === id && !entry.revokedAt);
      if (!item) return undefined;
      item.tokenHash = digest(token);
      return { credential: publicCredential(item), token };
    });
  }
  async revoke(id: string): Promise<boolean> {
    if (typeof id !== "string" || id.length > 100) throw new AccessError("invalid_credential", "A credential ID is required.");
    return this.mutate(state => {
      const credential = state.credentials.find(item => item.id === id);
      if (!credential || credential.revokedAt) return false;
      credential.revokedAt = new Date().toISOString(); return true;
    });
  }
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    void this.paths().then(({ file }) => {
      if (!this.listeners.size || this.watchedFile) return;
      this.watchedFile = file;
      watchFile(file, { persistent: false, interval: 500 }, () => { for (const item of this.listeners) { try { item(); } catch {} } });
    }).catch(() => { for (const item of this.listeners) { try { item(); } catch {} } });
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size && this.watchedFile) { unwatchFile(this.watchedFile); this.watchedFile = undefined; }
    };
  }
  close() { this.listeners.clear(); if (this.watchedFile) unwatchFile(this.watchedFile); this.watchedFile = undefined; }
}
export function createAccessStore(root: string, options: AccessStoreOptions = {}): AccessStore { return new AccessStore(root, options); }
/** An unknown or missing role has no capabilities: callers fail closed. */
export function roleCapabilities(role: unknown): readonly AccessCapability[] {
  return typeof role === "string" && Object.hasOwn(ROLE_CAPABILITIES, role) ? ROLE_CAPABILITIES[role as AccessRole] : [];
}
export function hasCapability(principal: { role?: unknown } | undefined | null, capability: AccessCapability): boolean {
  return roleCapabilities(principal?.role).includes(capability);
}
export function canWrite(principal: Principal): boolean { return hasCapability(principal, "write"); }
export { ActivityStore, ACTIVITY_INTERVAL_MS } from "./activity.js";
export { BrowserSessionStore, browserDeviceLabel, SESSION_COOKIE_MAX_AGE_SECONDS, SESSION_INACTIVITY_MS, SESSION_RENEW_MS, INVITE_LIFETIME_MS, HANDOFF_LIFETIME_MS } from "./sessions.js";
export type { BrowserSession, BrowserSessionStoreOptions, InviteGrant, PendingInvite } from "./sessions.js";
export { OAuthStore, OAUTH_ACCESS_TOKEN_LIFETIME_MS, OAUTH_CODE_LIFETIME_MS, OAUTH_GRANT_INACTIVITY_MS, OAUTH_IDLE_CLIENT_MS, PKCE_CHALLENGE, isLoopbackRedirect, oauthClientName, pkceMatches, redirectUriMatches, validRedirectUri } from "./oauth.js";
export type { OAuthClient, OAuthGrantView, OAuthKeyLookup, OAuthStoreOptions, OAuthTokenError, OAuthTokens } from "./oauth.js";
