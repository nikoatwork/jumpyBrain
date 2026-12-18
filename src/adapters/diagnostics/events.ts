export const DIAGNOSTIC_COMPONENTS = ["browser", "server", "gateway", "native", "electron"] as const;
export type DiagnosticComponent = typeof DIAGNOSTIC_COMPONENTS[number];
const OPERATIONS = ["request", "document_read", "document_write", "document_delete", "create", "search", "index", "recent", "graph", "status", "resolve", "connection", "poll", "switch", "ack", "register", "credential", "bridge", "startup", "shutdown", "update", "renderer", "exception", "rejection", "editor", "external_refresh", "save", "export", "attention",
  "drawing_list", "drawing_create", "drawing_read", "drawing_write", "drawing_rename", "drawing_delete", "drawing_open", "drawing_files", "drawing_save",
  "live_connection", "live_open", "live_edit", "live_stream", "live_read", "live_session"] as const;
export type DiagnosticOperation = typeof OPERATIONS[number];
/** Typed as plain strings: callers never narrow on it, and the literal list would be repeated in the published types. */
export const DIAGNOSTIC_CODES: readonly string[] = ["none", "unknown", "unproven_draft", "unproven_input", "intent_mismatch", "history_gap", "epoch_mismatch", "source_changed", "network", "aborted", "timeout", "unauthorized", "forbidden", "conflict", "unconfirmed", "saved", "pending", "index_failed", "index_state_failed", "creation_replay_failed", "not_found", "validation_failed", "server_misconfigured", "stale_generation", "target_timeout", "offline", "credential_unavailable", "write_not_authorized", "switch_busy", "switch_timeout", "switch_rejected", "switch_closed", "tab_busy", "unsafe_redirect", "companion_failed", "backend_unavailable", "backend_timeout", "backend_already_running", "backend_version_mismatch", "backend_start_aborted", "backend_not_ready", "backend_identity_mismatch", "backend_stop_failed", "backend_stop_pending", "backend_state_unsafe", "backend_state_invalid", "backend_runtime_missing", "backend_runtime_changed", "backend_recovery_busy", "backend_owner_changed", "backend_replaced", "index_missing", "index_busy", "index_stale", "index_pending", "rate_limited", "unavailable", "type_error", "range_error", "syntax_error", "error", "crashed", "killed", "oom", "unresponsive", "load_failed", "bootstrap_failed", "bridge_lost", "child_terminated", "version_mismatch", "storage_failed", "native_start_failed", "native_update_failed", "normal", "clean-exit", "abnormal-exit", "launch-failed", "integrity-failure", "memory-eviction",
  "rejected", "invalid_request", "unknown_method", "precondition_required", "read_only", "admin_required", "access_unconfirmed", "unsaved",
  "drawing_missing", "drawing_conflict", "drawing_busy", "drawing_unsafe", "drawing_failed", "drawing_too_large", "drawing_epoch", "drawing_not_open", "invalid_drawing",
  "protocol", "invalid_protocol", "revoked", "root_changed", "backpressure", "document_limit", "document_not_open", "client_identity_changed", "subscription_limit",
  "epoch_changed", "source_conflict", "source_unavailable", "invalid_recovery", "unsafe_recovery", "backend_stopping",
  // Why a tab could not confirm the switch/quit save barrier, and what the app did about it.
  "drawing_unsaved", "board_pending", "action_busy", "note_creating", "note_loading", "navigation_busy", "reference_pending", "tab_unresponsive", "forced", "drafts_preserved", "drafts_unavailable"];
export type DiagnosticEvent = {
  schema: 1; at: string; component: DiagnosticComponent; operation: DiagnosticOperation;
  severity: "info" | "warn" | "error"; code: string; outcome: "ok" | "failed" | "aborted" | "pending" | "unconfirmed";
  session?: string; request?: string; status?: number; durationMs?: number; exitCode?: number;
  location?: "shell" | "browser_bundle"; line?: number; column?: number;
  version?: string; build?: string; runtimeVersion?: string;
  /** A group of repeats: `at` is the last, `since` the first, `durationMs` the longest. */
  count?: number; since?: string;
};
export type DiagnosticSnapshot = {
  component: DiagnosticComponent; availability: "available" | "degraded" | "unavailable";
  events: DiagnosticEvent[]; dropped: number; failures: number; truncatedBytes: number;
  coalesced?: number;
};
const member = <T extends string>(value: unknown, choices: readonly T[], fallback: T): T => typeof value === "string" && choices.includes(value as T) ? value as T : fallback;
const number = (value: unknown, max: number, min = 0) => typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.trunc(value))) : undefined;
export function diagnosticId(value: unknown): string | undefined { return typeof value === "string" && /^d_[a-f0-9]{32}$/.test(value) ? value : undefined; }
export function diagnosticCode(value: unknown): string {
  const aliases: Record<string, string> = { precondition_failed: "conflict", auth_required: "unauthorized", invalid_api_key: "unauthorized", save_blocked: "switch_rejected", save_timeout: "switch_timeout", tab_left: "switch_rejected", execution_timeout: "backend_timeout", execution_failed: "backend_unavailable", missing_index: "index_missing", duplicate_title: "validation_failed", invalid_title: "validation_failed",
    authentication_required: "unauthorized", connection: "unavailable", request_failed: "rejected" };
  return typeof value === "string" && Object.hasOwn(aliases, value) ? aliases[value]! : member(value, DIAGNOSTIC_CODES, "unknown");
}
export function diagnosticOperation(url: unknown, method = "GET"): DiagnosticOperation {
  if (typeof url !== "string") return "request";
  if (/^\/memories\/all\/documents\//.test(url)) return method === "PUT" ? "document_write" : method === "DELETE" ? "document_delete" : "document_read";
  const drawing = /^\/memories\/all\/drawings(\/[^?]+)?(?:\?|$)/.exec(url);
  if (drawing) return !drawing[1] ? method === "POST" ? "drawing_create" : "drawing_list"
    : ({ PUT: "drawing_write", PATCH: "drawing_rename", DELETE: "drawing_delete" } as Record<string, DiagnosticOperation>)[method] ?? "drawing_read";
  const route = /^\/(?:memories\/all|companion)\/([^?/.]+)/.exec(url)?.[1];
  return ({ notes: "create", search: "search", recall: "search", index: "index", recent: "recent", attention: "attention", graph: "graph", status: "status", state: "status", "resolve-title": "resolve", poll: "poll", switch: "switch", ack: "ack", register: "register", session: "connection", profiles: "connection", test: "connection", diagnostics: "export" } as Record<string, DiagnosticOperation>)[route ?? ""] ?? "request";
}
/** Live (`/ws`) methods by purpose. The method text itself is client input and is never recorded. */
export function liveDiagnosticOperation(method: unknown): DiagnosticOperation {
  if (typeof method !== "string") return "live_session";
  if (method.startsWith("stream.")) return "live_stream";
  const operations: Record<string, DiagnosticOperation> = { hello: "live_connection", open: "live_open", edit: "live_edit", undo: "live_edit", redo: "live_edit", title: "live_edit", resync: "live_edit",
    "history.read": "live_read", "recovery.read": "live_read", "drawing.open": "drawing_open", "drawing.update": "drawing_write", "drawing.files.get": "drawing_files", "drawing.files.put": "drawing_files", "drawing.saved": "drawing_save" };
  return Object.hasOwn(operations, method) ? operations[method]! : "live_session";
}
/** Cursor and presence traffic is volatile; losing one carries no evidence. */
export function liveDiagnosticVolatile(method: unknown): boolean { return method === "presence" || method === "drawing.pointer" || method === "ping"; }
/** The static error code of a JSON error body, if it has one. */
export function responseDiagnosticCode(status: number, body: unknown): string {
  let code = "unknown";
  if (status >= 400 && typeof body === "string" && body.length <= 65536) try { code = diagnosticCode(JSON.parse(body)?.error?.code); } catch { /* Not a JSON error. */ }
  return code === "unknown" ? statusCode(status) : code;
}
export function statusCode(status: unknown): string {
  return status === 401 ? "unauthorized" : status === 403 ? "forbidden" : status === 412 || status === 409 ? "conflict" : status === 404 ? "not_found" : status === 429 ? "rate_limited" : status === 504 ? "timeout" : typeof status === "number" && status >= 500 ? "unavailable" : typeof status === "number" && status >= 400 ? "rejected" : "none";
}
export function sanitizeDiagnosticEvent(input: unknown): DiagnosticEvent | null {
  try {
    if (!input || typeof input !== "object") return null;
    const e = input as Record<string, unknown>;
    if (!DIAGNOSTIC_COMPONENTS.includes(e.component as DiagnosticComponent) || typeof e.at !== "string" || e.at.length > 30 || !Number.isFinite(Date.parse(e.at))) return null;
    const event: DiagnosticEvent = { schema: 1, at: new Date(e.at).toISOString(), component: e.component as DiagnosticComponent,
      operation: member(e.operation, OPERATIONS, "request"), severity: member(e.severity, ["info", "warn", "error"], "info"),
      outcome: member(e.outcome, ["ok", "failed", "aborted", "pending", "unconfirmed"], "failed"), code: diagnosticCode(e.code) };
    for (const key of ["session", "request"] as const) { const id = diagnosticId(e[key]); if (id) event[key] = id; }
    for (const [key, max, min] of [["status", 599, 0], ["durationMs", 3600000, 0], ["exitCode", 65535, -65535], ["line", 1000000, 0], ["column", 1000000, 0], ["count", 1000000, 1]] as const) {
      const value = number(e[key], max, min); if (value !== undefined) event[key] = value;
    }
    if (event.count === 1) delete event.count;
    if (event.count && typeof e.since === "string" && e.since.length <= 30 && Date.parse(e.since) <= Date.parse(event.at)) event.since = new Date(e.since).toISOString();
    if (e.location === "shell" || e.location === "browser_bundle") event.location = e.location;
    for (const key of ["version", "runtimeVersion"] as const) if (typeof e[key] === "string" && /^\d+(?:\.\d+){1,3}(?:-[A-Za-z0-9.-]+)?$/.test(e[key]) && e[key].length <= 50) event[key] = e[key];
    if (typeof e.build === "string" && /^[a-f0-9]{16}$/.test(e.build)) event.build = e.build;
    return event;
  } catch { return null; }
}
const ordinary = (event: { severity: string; outcome: string }) => event.severity === "info" && event.outcome === "ok";
/** Timer-driven requests: healthy ones say only that the app was running. */
export const BACKGROUND_OPERATIONS: readonly string[] = ["poll", "status", "attention"];
const GROUP_GAP_MS = 120_000, RECENT_MS = 120_000;
// Merge repeats of one failure, or of healthy background traffic, that follow each
// other within two minutes. A long outage then costs a few entries instead of the
// whole report. Single actions and distinct failures are never merged.
export function groupDiagnosticEvents(events: readonly DiagnosticEvent[]): DiagnosticEvent[] {
  const groups = new Map<string, DiagnosticEvent>(), result: DiagnosticEvent[] = [];
  for (const event of [...events].sort((a, b) => a.at.localeCompare(b.at))) {
    if (ordinary(event) && !BACKGROUND_OPERATIONS.includes(event.operation)) { result.push({ ...event }); continue; }
    const key = JSON.stringify([event.component, event.operation, event.code, event.outcome, event.severity, event.status, event.exitCode, event.session, event.version, event.build, event.location, event.line, event.column]);
    const group = groups.get(key);
    if (!group || Date.parse(event.since ?? event.at) - Date.parse(group.at) > GROUP_GAP_MS) { const next = { ...event }; groups.set(key, next); result.push(next); continue; }
    const started = event.since ?? event.at, known = group.since ?? group.at;
    group.since = started < known ? started : known;
    group.at = event.at; group.count = (group.count ?? 1) + (event.count ?? 1);
    if (event.durationMs !== undefined) group.durationMs = Math.max(group.durationMs ?? 0, event.durationMs);
    delete group.request; // A group no longer describes one request.
  }
  return result.sort((a, b) => a.at.localeCompare(b.at));
}
// What to keep when space is short, most important first: failures of the last two
// minutes, a reserved share of ordinary events from the same minutes, older failures,
// then everything else. Old failures can never push out what led up to a report.
function prioritizeDiagnosticEvents(events: readonly DiagnosticEvent[], reserved: number): DiagnosticEvent[] {
  const newest = [...events].sort((a, b) => b.at.localeCompare(a.at));
  const since = newest.length ? Date.parse(newest[0]!.at) - RECENT_MS : 0;
  const ranks: DiagnosticEvent[][] = [[], [], [], []];
  for (const event of newest) {
    const recent = Date.parse(event.at) >= since;
    ranks[!ordinary(event) ? recent ? 0 : 2 : recent && ranks[1]!.length < reserved ? 1 : 3]!.push(event);
  }
  return ranks.flat();
}
export function boundDiagnosticEvents(events: readonly DiagnosticEvent[], limit: number): DiagnosticEvent[] {
  if (events.length <= limit) return [...events];
  const grouped = groupDiagnosticEvents(events);
  if (grouped.length <= limit) return grouped;
  return prioritizeDiagnosticEvents(grouped, Math.floor(limit / 2)).slice(0, limit).sort((a, b) => a.at.localeCompare(b.at));
}
export function createDiagnosticBuffer(component: DiagnosticComponent, maximum = 120) {
  // Keep more than a snapshot returns, so repeats can be grouped before anything is cut.
  const capacity = maximum * 8, reserved = Math.floor(capacity / 4);
  const events: DiagnosticEvent[] = []; let dropped = 0, ordinaryCount = 0;
  return {
    record(input: unknown) {
      const event = sanitizeDiagnosticEvent(input); if (!event || event.component !== component) { dropped++; return; }
      if (events.length >= capacity) {
        const cutOrdinary = ordinaryCount > reserved;
        // A flood of one failure costs its own oldest entries before any different failure.
        const repeat = cutOrdinary || ordinary(event) ? -1 : events.findIndex((item) => !ordinary(item) && item.operation === event.operation && item.code === event.code);
        const index = repeat >= 0 ? repeat : events.findIndex((item) => ordinary(item) === cutOrdinary);
        const [removed] = events.splice(Math.max(0, index), 1); dropped++;
        if (removed && ordinary(removed)) ordinaryCount--;
      }
      events.push(event); if (ordinary(event)) ordinaryCount++;
    },
    /** Everything retained, ungrouped. */
    events: (): readonly DiagnosticEvent[] => events,
    snapshot(): DiagnosticSnapshot {
      const bounded = boundDiagnosticEvents(events, maximum);
      const represented = bounded.reduce((sum, event) => sum + (event.count ?? 1), 0), retained = events.reduce((sum, event) => sum + (event.count ?? 1), 0);
      return { component, availability: "available", events: bounded.map((e) => ({ ...e })), dropped: dropped + retained - represented, failures: 0, truncatedBytes: 0 };
    },
  };
}
export function diagnosticErrorKind(error: unknown): string {
  try { return error instanceof TypeError ? "type_error" : error instanceof RangeError ? "range_error" : error instanceof SyntaxError ? "syntax_error" : "error"; } catch { return "error"; }
}

export function unavailableDiagnosticSnapshot(component: DiagnosticComponent, failures = 1): DiagnosticSnapshot {
  return { component, availability: "unavailable", events: [], dropped: 0, failures, truncatedBytes: 0 };
}

// Reuse schema rules at each trust boundary; callers retain source-specific policy.
export function normalizeDiagnosticSnapshot(source: DiagnosticSnapshot, eventLimit: number): DiagnosticSnapshot {
  return {
    component: source.component,
    availability: member(source.availability, ["available", "degraded", "unavailable"], "unavailable"),
    events: boundDiagnosticEvents((Array.isArray(source.events) ? source.events.slice(-1000) : [])
      .map(sanitizeDiagnosticEvent).filter((event): event is DiagnosticEvent => event !== null && event.component === source.component), eventLimit),
    dropped: number(source.dropped, 1000000000) ?? 0,
    failures: number(source.failures, 1000000000) ?? 0,
    truncatedBytes: number(source.truncatedBytes, 1000000000) ?? 0,
    coalesced: number(source.coalesced, 1000000000) ?? 0,
  };
}

// Merge only sanitized events; correlation identifiers never leave a support report raw.
export function supportReport(sources: DiagnosticSnapshot[], maximumBytes = 24000) {
  const normalized = sources.slice(0, 5).filter((source) => DIAGNOSTIC_COMPONENTS.includes(source.component))
    .map((source) => normalizeDiagnosticSnapshot(source, 120));
  const safeSources = normalized.map(({ events, ...metadata }) => metadata);
  // An event takes roughly 250 bytes: reserve about half the report for the last minutes.
  const events = prioritizeDiagnosticEvents(groupDiagnosticEvents(normalized.flatMap((source) => source.events)), Math.floor(maximumBytes / 500));
  const references = new Map<string, string>();
  const ref = (value: string, prefix: string) => { const key = prefix + value; if (!references.has(key)) references.set(key, prefix + (references.size + 1)); return references.get(key)!; };
  const selected: Array<Omit<DiagnosticEvent, "session" | "request"> & { session?: string; request?: string }> = [];
  let omitted = events.length;
  const packet = () => ({ schema: 1, sources: safeSources, omitted, events: [...selected].sort((a, b) => a.at.localeCompare(b.at)) });
  for (const event of events) {
    const mapped = { ...event, ...(event.session ? { session: ref(event.session, "s") } : {}), ...(event.request ? { request: ref(event.request, "r") } : {}) };
    selected.push(mapped); omitted--;
    if (new TextEncoder().encode(JSON.stringify(packet())).length > maximumBytes) { selected.pop(); omitted++; break; }
  }
  return packet();
}
