import { AsyncLocalStorage } from "node:async_hooks";
import type { FileLogger, LogLevel } from "../logging/index.js";
import { BACKGROUND_OPERATIONS, diagnosticCode, diagnosticOperation, liveDiagnosticOperation, liveDiagnosticVolatile, statusCode } from "./events.js";
import type { DiagnosticStore } from "./store.js";
export const diagnosticRequestContext = new AsyncLocalStorage<string>();
export function diagnosticServerLogger(base: FileLogger, store: DiagnosticStore): FileLogger {
  // An open app checks status every few seconds. One healthy line per request and
  // minute is enough for the text log; `repeats` says how many it stands for.
  const quiet = new Map<string, { at: number; repeats: number }>();
  const log = (level: LogLevel, event: string, details: Record<string, unknown> = {}) => {
    if (details.saved === true) store.record({ operation: "create", request: diagnosticRequestContext.getStore(), severity: "info", outcome: "ok", code: "saved" });
    if (details.saved === true && details.indexing_status === "failed") store.record({ operation: "index", request: diagnosticRequestContext.getStore(), severity: "warn", outcome: "pending", code: "index_state_failed" });
    const operation = event.includes("index") ? "index" : diagnosticOperation(details.path, typeof details.method === "string" ? details.method : "GET");
    const failed = level === "error" || event.endsWith("failure") || typeof details.status === "number" && details.status >= 400;
    const code = diagnosticCode(details.error_code ?? details.code);
    store.record({ operation, request: diagnosticRequestContext.getStore(), severity: failed ? "warn" : level,
      outcome: failed ? "failed" : details.stale === true ? "pending" : "ok",
      code: code === "unknown" ? failed ? statusCode(details.status) : details.stale === true ? "pending" : "none" : code,
      status: details.status, durationMs: details.duration_ms });
    if (!failed && event === "http_request" && BACKGROUND_OPERATIONS.includes(operation)) {
      const key = String(details.method) + " " + String(details.path), previous = quiet.get(key);
      if (previous && Date.now() - previous.at < 60_000) { previous.repeats++; return; }
      if (quiet.size >= 16) quiet.clear();
      quiet.set(key, { at: Date.now(), repeats: 0 });
      if (previous?.repeats) details = { ...details, repeats: previous.repeats };
    }
    try { base[level](event, details); } catch { /* Infrastructure diagnostics cannot fail requests. */ }
  };
  return { log, info: (event, details) => log("info", event, details), warn: (event, details) => log("warn", event, details), error: (event, details) => log("error", event, details), flush: (ms) => base.flush?.(ms) ?? Promise.resolve(true) };
}
/** Failed live requests leave the same evidence as failed HTTP requests: purpose and static code only. */
export function logLiveFailure(logger: FileLogger, store: DiagnosticStore, failure: { method: unknown; code: string; durationMs: number }) {
  if (liveDiagnosticVolatile(failure.method)) return;
  const code = diagnosticCode(failure.code), operation = liveDiagnosticOperation(failure.method);
  store.record({ operation, severity: "warn", outcome: "failed", code, durationMs: failure.durationMs });
  try { logger.warn("live_request", { operation, error_code: code, duration_ms: failure.durationMs }); } catch { /* Infrastructure diagnostics cannot fail requests. */ }
}
