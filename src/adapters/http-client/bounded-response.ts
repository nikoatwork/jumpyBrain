import { validTemporalResponse, validTemporalEvidence } from "./temporal-response.js";
import type { TemporalQuery } from "../../types.js";

/** Bound decoded wire bytes for both successes and errors before parsing JSON. */
export async function readBoundedResponse(response: Response, maxBytes: number, invalid: () => Error): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw invalid();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw invalid();
      }
      chunks.push(value);
    }
  } catch { throw invalid(); } finally { reader.releaseLock(); }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)); }
  catch { throw invalid(); }
}

/**
 * Guard what callers rely on: the requested kind, budget, document identity and
 * temporal scope (an old server must not silently ignore a temporal filter).
 */
export function validBoundedPacket(packet: unknown, kind: "recall" | "expansion", maxBytes: number,
  request: Record<string, unknown>): boolean {
  if (!record(packet) || packet.version !== 1 || packet.kind !== kind || packet.maxBytes !== maxBytes) return false;
  if (kind === "expansion") {
    return packet.id === request.id && packet.contentHash === request.expectedContentHash
      && typeof packet.text === "string" && positiveInteger(packet.startLine) && positiveInteger(packet.endLine);
  }
  const temporal = request.temporal as TemporalQuery | undefined;
  return packet.query === request.query && validTemporalResponse(packet.temporal, temporal)
    && record(packet.retrieval) && Array.isArray(packet.retrieval.warnings)
    && Array.isArray(packet.passages) && packet.passages.every(passage => record(passage)
      && typeof passage.text === "string" && typeof passage.filePath === "string"
      && (temporal ? validTemporalEvidence(passage.evidenceDate, temporal) : !("evidenceDate" in passage)));
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/** Fixed cap for decoded error bodies, independent of any requested evidence budget. */
export const MAX_ERROR_BODY_BYTES = 8192;

/**
 * Reads a capped `{ error: { code, message } }` body. Oversized, non-UTF-8,
 * non-JSON (for example proxy HTML) or malformed bodies yield no fields.
 * Callers decide whether the message may be shown.
 */
export async function readBoundedErrorPayload(response: Response): Promise<{ code?: string; message?: string }> {
  try {
    const payload: unknown = JSON.parse(await readBoundedResponse(response, MAX_ERROR_BODY_BYTES, () => new Error("Invalid error response.")));
    if (!record(payload) || !record(payload.error) || typeof payload.error.message !== "string") return {};
    const code = payload.error.code;
    return { message: payload.error.message, ...(typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/u.test(code) ? { code } : {}) };
  } catch { return {}; }
}

export async function readBoundedErrorCode(response: Response): Promise<string | undefined> {
  return (await readBoundedErrorPayload(response)).code;
}

/** Never surface server-controlled messages, even when a small error body is well-formed. */
export function boundedErrorMessage(code: string, status: number): string {
  const messages: Record<string, string> = {
    invalid_temporal: "Invalid temporal query; use real ISO dates or timezone-explicit timestamps and pin relative bounds with referenceDate.",
    invalid_id: "Expected a canonical mem_<uuid> document ID.",
    missing_id: "Canonical memory document not found.",
    duplicate_id: "Canonical document ID is ambiguous; repair duplicate IDs before expanding.",
    invalid_expansion: "Invalid expansion hash or line/section range.",
    invalid_budget: "Invalid byte budget for bounded memory retrieval.",
    budget_too_small: "Byte budget cannot fit the minimum packet. Increase maxBytes.",
    line_too_large: "First requested whole source line exceeds the budget. Increase maxBytes or request another range.",
    precondition_required: "Expansion requires expectedContentHash from prior recall or document read.",
    precondition_failed: "Document hash is stale or identity changed. Refresh recall before expanding.",
    invalid_utf8: "Document is not valid UTF-8; exact expansion is unavailable.",
    bounded_read_failed: "Remote bounded memory read failed.",
    execution_timeout: "Memory operation deadline exceeded; retry or adjust the local deadline.",
    execution_aborted: "Memory operation canceled.",
    execution_overloaded: "Memory execution queue is full; retry shortly.",
  };
  if (["read_only_busy", "read_only_pending", "read_only_wal", "read_only_missing", "read_only_generation", "read_only_changed", "read_only_invalid", "read_only_sdk"].includes(code)) {
    return "Strict read-only retrieval is unavailable. Wait for writers or ask authorized server maintenance to recover/checkpoint/rebuild derived state; no read-side repair was attempted.";
  }
  return Object.hasOwn(messages, code) ? messages[code]! : `Remote bounded memory request failed with HTTP ${status}.`;
}
