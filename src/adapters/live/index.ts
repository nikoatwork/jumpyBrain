import type { Server, IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "../websocket/index.js";
import { CollaborationError } from "../../core/collaboration/index.js";
import type {
  CollaborationHub,
  CollaborationPrincipal,
} from "../../app/collaboration/index.js";
import { DrawingError } from "../../core/drawings/model.js";
import type { DrawingHub } from "../../app/drawings/index.js";

export interface LiveServerOptions {
  brainId?: string;
  server: Server;
  hub: CollaborationHub;
  /** Live drawing rooms (`drawing.*` methods); without it those methods are unknown. */
  drawings?: DrawingHub;
  authenticate: (token: string) => Promise<CollaborationPrincipal | undefined>;
  sessionToken?: (request: IncomingMessage) => string | undefined;
  /** Checks the `sessionToken` value of a `browser-session` hello, on hello and every revalidation. Defaults to `authenticate`. */
  authenticateSession?: (value: string) => Promise<CollaborationPrincipal | undefined>;
  /** Whether a principal still has access. A bearer token that stops working (a replaced key) then closes only its own socket. */
  principalActive?: (id: string) => Promise<boolean>;
  allowedOrigin?: string | ((origin: string, request: IncomingMessage) => boolean);
  maxFrameBytes?: number;
  maxBufferedBytes?: number;
  maxQueuedBytes?: number;
  maxTotalQueuedBytes?: number;
  maxConnections?: number;
  revalidateIntervalMs?: number;
  authenticationTimeoutMs?: number;
  authenticationCheckTimeoutMs?: number;
  /** A refused or failed request: never its content. `method` is unchecked client input. */
  onFailure?: (failure: { method: unknown; code: string; durationMs: number }) => void;
}
interface Subscription {
  dispose: () => void;
  clientId: string;
}
const methods = new Set([
  "edit",
  "undo",
  "redo",
  "stream.start",
  "stream.chunk",
  "stream.cancel",
  "stream.finish",
  "stream.status",
  "presence",
  "resync",
  "title",
]);
const safeCodes = new Set([
  "precondition_failed",
  "duplicate_title",
  "missing_id",
  "duplicate_id",
  "invalid_id",
  "not_found",
]);
function publicError(error: unknown) {
  if (error instanceof CollaborationError || error instanceof DrawingError)
    return { code: error.code, message: error.message };
  const code =
    typeof error === "object" && error && "code" in error
      ? String(error.code)
      : "source_unavailable";
  return safeCodes.has(code)
    ? { code, message: code }
    : {
        code: "source_unavailable",
        message: "The canonical source is unavailable. Retain your draft and retry after checking the source.",
      };
}
function sameHostOrigin(origin: string, request: IncomingMessage) {
  try {
    const url = new URL(origin);
    return url.host === request.headers.host && ["http:", "https:"].includes(url.protocol);
  } catch {
    return false;
  }
}
const rpcError = (code = "invalid_request", message?: string) => new CollaborationError(code, message);
/** Authenticated source-operation RPC. The hub owns all document state. */
export function createLiveServer(options: LiveServerOptions) {
  const frameLimit = options.maxFrameBytes ?? 3 * 1024 * 1024,
    bufferLimit = options.maxBufferedBytes ?? 6 * 1024 * 1024;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: frameLimit,
    perMessageDeflate: false,
  });
  const sockets = new Set<WebSocket>();
  const pendingChains = new Set<Promise<void>>();
  let stopping = false,
    totalQueuedBytes = 0;
  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://localhost");
    } catch {
      return;
    }
    if (url.pathname !== "/ws") return;
    const reject = (status: string) => {
      socket.end(
        `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
    };
    if (stopping || sockets.size >= (options.maxConnections ?? 64)) {
      reject("503 Service Unavailable");
      return;
    }
    // A browser Origin must match exactly. Native/CLI clients omit Origin.
    const origin = request.headers.origin;
    if (origin) {
      const allowed =
        typeof options.allowedOrigin === "function"
          ? options.allowedOrigin(origin, request)
          : options.allowedOrigin
            ? origin === options.allowedOrigin
            : sameHostOrigin(origin, request);
      if (!allowed) {
        reject("403 Forbidden");
        return;
      }
    }
    if (url.search) {
      reject("400 Bad Request");
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) =>
      wss.emit("connection", ws, request),
    );
  };
  options.server.on("upgrade", upgrade);
  wss.on("connection", (socket: WebSocket, upgradeRequest: IncomingMessage) => {
    sockets.add(socket);
    let principal: CollaborationPrincipal | undefined,
      token = "",
      check = options.authenticate,
      pending = 0,
      queuedBytes = 0,
      finished = false,
      validating = false;
    let chain = Promise.resolve();
    const subscriptions = new Map<string, Subscription>();
    // Drawing rooms by current name; a rename event moves the entry.
    const drawingRooms = new Map<string, { dispose: () => void; clientId: string }>();
    const cleanup = () => {
      if (finished) return;
      finished = true;
      clearTimeout(authenticationTimer);
      clearInterval(revocationTimer);
      for (const subscription of subscriptions.values()) {
        subscription.dispose();
        if (principal) options.hub.leave(principal, subscription.clientId);
      }
      subscriptions.clear();
      for (const room of drawingRooms.values()) room.dispose();
      drawingRooms.clear();
    };
    const close = (code: number, reason: string) => {
      if (finished) return;
      if (socket.readyState === WebSocket.OPEN) socket.close(code, reason);
      cleanup();
      setTimeout(() => socket.terminate(), 250).unref?.();
    };
    const send = (value: unknown, event = false) => {
      if (finished || socket.readyState !== WebSocket.OPEN) return;
      let serialized: string;
      try {
        serialized = JSON.stringify(value);
      } catch {
        close(1011, "Serialization failed");
        return;
      }
      if (Buffer.byteLength(serialized) > frameLimit) {
        if (event) {
          close(1009, "Note exceeds live response limit; retain draft");
          return;
        }
        const id =
          typeof value === "object" && value && "id" in value ? value.id : null;
        serialized = JSON.stringify({
          id,
          ok: false,
          error: {
            code: "document_limit",
            message:
              "The escaped note exceeds the live frame limit. Reopen the canonical note before retrying; accepted edits may already be saved.",
          },
        });
      }
      if (socket.bufferedAmount + Buffer.byteLength(serialized) > bufferLimit) {
        close(1013, "Slow client; reconnect and resynchronize");
        return;
      }
      socket.send(serialized, (error) => {
        if (error) close(1011, "Transport failed");
      });
    };
    const reply = (id: unknown, result: unknown) => send({ id, ok: true, result });
    const authenticate = async () => {
      let timer: ReturnType<typeof setTimeout> | undefined,
        current: CollaborationPrincipal | undefined;
      try {
        current = token
          ? await Promise.race([
              check(token),
              new Promise<undefined>((resolve) => {
                timer = setTimeout(
                  () => resolve(undefined),
                  options.authenticationCheckTimeoutMs ?? 3000,
                );
                timer.unref?.();
              }),
            ])
          : undefined;
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (finished) return undefined;
      if (
        !current ||
        (principal && current.id !== principal.id) ||
        (principal && principal.role !== "reader" && current.role === "reader")
      ) {
        // A browser session can end (sign-out) while its key stays valid for other clients:
        // closing this socket leaves only its own subscriptions. Key-level failures on bearer
        // sockets retire the principal everywhere.
        // A Mac app session (jbs_ bearer) is one client's sign-in like a browser session.
        close(1008, "Credential revoked");
        if (principal && check === options.authenticate && !token.startsWith("jbs_")) {
          // A replaced key ends only its own socket while the person keeps access on other devices.
          const id = principal.id, lookup = !current ? options.principalActive : undefined;
          void (lookup ? lookup(id).catch(() => false) : Promise.resolve(false))
            .then(active => active ? undefined : options.hub.revokePrincipal(id)).catch(() => {});
        }
        return undefined;
      }
      principal = current;
      return current;
    };
    const authenticationTimer = setTimeout(
      () => close(1008, "Authenticate first"),
      options.authenticationTimeoutMs ?? 5000,
    );
    authenticationTimer.unref?.();
    const revocationTimer = setInterval(() => {
      if (!principal || finished || validating) return;
      validating = true;
      void authenticate()
        .catch(() => close(1008, "Credential unavailable"))
        .finally(() => {
          validating = false;
        });
    }, options.revalidateIntervalMs ?? 1000);
    revocationTimer.unref?.();
    const process = async (data: RawData, isBinary: boolean) => {
      if (finished) return;
      const started = performance.now();
      let id: unknown = null, requested: unknown;
      try {
        if (isBinary)
          throw rpcError("invalid_request", "Only JSON text frames are accepted.");
        let request: Record<string, unknown>;
        try {
          const parsed = JSON.parse(data.toString());
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
            throw new Error();
          request = parsed;
        } catch {
          throw rpcError();
        }
        id = request.id;
        if (
          !(
            (typeof id === "string" && id.length > 0 && id.length <= 128) ||
            (typeof id === "number" && Number.isSafeInteger(id))
          )
        )
          throw rpcError();
        const method = request.method;
        requested = method;
        if (
          typeof method !== "string" ||
          !request.params ||
          typeof request.params !== "object" ||
          Array.isArray(request.params)
        )
          throw rpcError();
        const params = request.params as Record<string, unknown>;
        if (!principal) {
          if (method === "hello" && params.protocol !== 2)
            throw rpcError("invalid_protocol", "Update all clients to live protocol 2 before editing.");
          if (
            method !== "hello" ||
            params.protocol !== 2 ||
            typeof params.token !== "string" ||
            params.token.length > 4096
          )
            throw rpcError("authentication_required");
          if (params.token === "browser-session") {
            if (!upgradeRequest.headers.origin)
              throw rpcError("authentication_required");
            const key = options.sessionToken?.(upgradeRequest) ?? "";
            token = key;
            check = options.authenticateSession ?? options.authenticate;
          } else token = params.token;
          if (!(await authenticate())) { options.onFailure?.({ method, code: "unauthorized", durationMs: performance.now() - started }); return; }
          clearTimeout(authenticationTimer);
          return reply(id, {
            protocol: 2,
            ...(options.brainId ? { brainId: options.brainId } : {}),
            principal,
            limits: {
              documentBytes: options.hub.maxDocumentBytes,
              frameBytes: frameLimit,
            },
          });
        }
        const current = await authenticate();
        if (!current || finished) return;
        if (method === "hello")
          throw rpcError("already_authenticated");
        if (method === "ping") return reply(id, { protocol: 2 });
        if (method.startsWith("drawing.")) {
          const drawings = options.drawings;
          if (!drawings) throw rpcError("unknown_method");
          if (typeof params.name !== "string" || typeof params.clientId !== "string" || !params.clientId || params.clientId.length > 128) throw rpcError();
          const name = params.name;
          if (method === "drawing.open") {
            const previous = drawingRooms.get(name);
            if (previous && previous.clientId !== params.clientId) throw rpcError("client_identity_changed");
            if (!previous && drawingRooms.size >= 16) throw rpcError("subscription_limit");
            previous?.dispose();
            drawingRooms.delete(name);
            const opened = await drawings.open(name, current, params.clientId, (event) => {
              if (event.event === "drawing.renamed" && typeof event.nextName === "string") {
                const entry = drawingRooms.get(event.name);
                if (entry) { drawingRooms.delete(event.name); drawingRooms.set(event.nextName, entry); }
              } else if (event.event === "drawing.deleted") drawingRooms.delete(event.name);
              send(event, true);
            });
            if (finished) { opened.dispose(); return; }
            // The room's name is the file's, which may differ in case from the request.
            if (opened.snapshot.name !== name) drawingRooms.get(opened.snapshot.name)?.dispose();
            drawingRooms.set(opened.snapshot.name, { dispose: opened.dispose, clientId: params.clientId });
            return reply(id, opened.snapshot);
          }
          const room = drawingRooms.get(name);
          if (!room || room.clientId !== params.clientId) throw rpcError("drawing_not_open", "Open the drawing before changing it.");
          if (method === "drawing.close") { room.dispose(); drawingRooms.delete(name); return reply(id, { closed: true }); }
          if (method === "drawing.update") return reply(id, drawings.update(params, current));
          if (method === "drawing.files.put") return reply(id, drawings.putFiles(params, current));
          if (method === "drawing.files.get") return reply(id, drawings.getFiles(params));
          if (method === "drawing.pointer") return reply(id, drawings.pointer(params));
          throw rpcError("unknown_method");
        }
        if (
          typeof params.documentId !== "string" ||
          typeof params.clientId !== "string" ||
          !params.clientId ||
          params.clientId.length > 128
        )
          throw rpcError();
        if (method === "open") {
          const previous = subscriptions.get(params.documentId);
          if (previous && previous.clientId !== params.clientId)
            throw rpcError("client_identity_changed");
          if (!previous && subscriptions.size >= 16)
            throw rpcError("subscription_limit");
          if (previous) return reply(id, await options.hub.open(params.documentId, current, params));
          const opened = await options.hub.openSubscribed(
            params.documentId,
            current,
            params,
            (snapshot, streams) => {
              send(
                {
                  event: "document",
                  documentId: snapshot.documentId,
                  snapshot,
                },
                true,
              );
              // Expiring/revoking several streams still sends the source once.
              // Retirement evidence uses small, scoped metadata-only frames.
              for (const stream of streams ?? []) send({ event: "stream", documentId: snapshot.documentId, epoch: snapshot.epoch, saved: snapshot.saved, stream }, true);
            },
          );
          if (finished) {
            opened.dispose();
            return;
          }
          subscriptions.set(params.documentId, {
            dispose: opened.dispose,
            clientId: params.clientId,
          });
          return reply(id, opened.snapshot);
        }
        const subscription = subscriptions.get(params.documentId);
        if (!subscription || subscription.clientId !== params.clientId)
          throw rpcError("document_not_open");
        if (method === "close") {
          subscription.dispose();
          subscriptions.delete(params.documentId);
          options.hub.leave(current, subscription.clientId, params.documentId);
          return reply(id, { closed: true });
        }
        if (method === "recovery.read") return reply(id, await options.hub.readRecovery(params, current));
        if (method === "history.read") return reply(id, await options.hub.readHistory(params, current));
        if (!methods.has(method))
          throw rpcError("unknown_method");
        reply(id, await options.hub.dispatch(method, params, current));
      } catch (error) {
        const failure = publicError(error);
        send({ id, ok: false, error: failure });
        options.onFailure?.({ method: requested, code: failure.code, durationMs: performance.now() - started });
      }
    };
    socket.on("message", (data: RawData, isBinary: boolean) => {
      if (finished) return;
      const size = Array.isArray(data)
        ? data.reduce((sum, chunk) => sum + chunk.length, 0)
        : data.byteLength;
      if (
        pending >= 32 ||
        queuedBytes + size > (options.maxQueuedBytes ?? 6 * 1024 * 1024) ||
        totalQueuedBytes + size >
          (options.maxTotalQueuedBytes ?? 32 * 1024 * 1024)
      ) {
        close(1013, "Pending request budget exceeded");
        return;
      }
      pending++;
      queuedBytes += size;
      totalQueuedBytes += size;
      chain = chain
        .then(() => process(data, isBinary))
        .catch(() => close(1011, "Request failed"))
        .finally(() => {
          pending--;
          queuedBytes -= size;
          totalQueuedBytes -= size;
        });
      const admitted = chain;
      pendingChains.add(admitted);
      void admitted.finally(() => pendingChains.delete(admitted));
    });
    socket.on("close", () => {
      sockets.delete(socket);
      cleanup();
    });
    socket.on("error", () => {
      socket.terminate();
      cleanup();
    });
  });
  return {
    resourceUsage: () => ({
      connections: sockets.size,
      queuedBytes: totalQueuedBytes,
    }),
    async close() {
      stopping = true;
      options.server.off("upgrade", upgrade);
      for (const socket of sockets) socket.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await Promise.allSettled([...pendingChains]);
    },
  };
}
