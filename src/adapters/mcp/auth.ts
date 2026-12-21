import type { IncomingMessage } from "node:http";
import type { Principal } from "../access-control/index.js";

/**
 * Turns one bearer token into the existing principal, or `undefined` when this resolver does not
 * recognize it. A resolver must re-check its key on every call so revocation, key replacement and
 * role changes apply to the next request.
 */
export type BearerResolver = (token: string) => Promise<Principal | undefined>;

/**
 * The one auth seam for `/mcp`: `Authorization: Bearer <token>` to a principal.
 * Resolvers run in order and the first principal wins. The host passes person keys and app
 * session secrets first; an OAuth access-token store plugs in by appending its own resolver.
 * Cookies never authenticate here, and the browser-session placeholder is not a token.
 */
export async function resolveBearerPrincipal(authorization: string | string[] | undefined, resolvers: readonly BearerResolver[]): Promise<{ principal?: Principal; presented: boolean }> {
  const token = bearerToken(authorization);
  if (!token) return { presented: false };
  if (token === "browser-session") return { presented: true };
  for (const resolve of resolvers) {
    const principal = await resolve(token);
    if (principal) return { principal, presented: true };
  }
  return { presented: true };
}

function bearerToken(authorization: string | string[] | undefined): string | undefined {
  const header = Array.isArray(authorization) ? authorization[0] : authorization;
  const match = typeof header === "string" ? /^Bearer +(\S+) *$/i.exec(header) : null;
  return match?.[1];
}

/**
 * The brain's public address, path prefix included and without a trailing slash, e.g.
 * `https://brain.example.com/team`. A configured public base URL wins; otherwise it is built from
 * the request the way `/admin` shows it (`location.origin + basePath`): scheme from TLS or
 * `X-Forwarded-Proto: https`, then the Host header, then the base path.
 */
export function brainAddress(request: IncomingMessage, options: { basePath?: string; publicBaseUrl?: string }): string {
  if (options.publicBaseUrl) {
    try {
      const url = new URL(options.publicBaseUrl.trim());
      if (url.protocol === "https:" || url.protocol === "http:") return (url.origin + url.pathname).replace(/\/+$/, "");
    } catch {}
  }
  return requestOrigin(request) + (options.basePath ?? "");
}

/** `scheme://host` of this request as the browser would see it. */
export function requestOrigin(request: IncomingMessage): string {
  const secure = Boolean((request.socket as { encrypted?: boolean }).encrypted) || request.headers["x-forwarded-proto"] === "https";
  return (secure ? "https://" : "http://") + (request.headers.host ?? "localhost");
}

/** Where an MCP client finds how to sign in (RFC 9728 protected-resource metadata). */
export function protectedResourceMetadataUrl(address: string): string {
  return address + "/.well-known/oauth-protected-resource";
}

/** RFC 6750 challenge; `invalid_token` only when a token was actually presented. */
export function bearerChallenge(address: string, presented: boolean): string {
  return `Bearer resource_metadata="${protectedResourceMetadataUrl(address)}"${presented ? ', error="invalid_token"' : ""}`;
}

/**
 * DNS-rebinding guard the MCP transport asks for: a request with an Origin must come from this
 * brain's own origin. Native clients (Claude Code, Desktop, claude.ai's servers) send no Origin.
 */
export function originAllowed(request: IncomingMessage, address: string): boolean {
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  let own: string | undefined;
  try { own = new URL(address).origin; } catch {}
  return origin === own || origin === requestOrigin(request);
}
