import { recognitionFromArgs } from "./recognition.js";
import path from "node:path";
import { prepareSemanticModel, pendingCreationIndex } from "../runtime/index.js";
import { temporalOptions } from "./temporal.js";
import type { IndexMemoryOptions, MemoryWriteResult, RetrievalReadiness, SearchMemoryResult } from "../types.js";
import { numberArg, stringArg, stringListArg, type ParsedCliArgs } from "./args.js";
import { deleteMemoryDocumentFromArgs, showMemoryDocumentFromArgs, updateMemoryDocumentFromArgs } from "./document-edit.js";
import { mergePagesFromArgs } from "./merge-pages.js";
import { formatHumanResults } from "./formatting.js";
import { cancelOnCliSignal } from "./local-transport.js";
import type { LocalMemoryTransport } from "./local-transport.js";
import { commandMemoryTarget, recallRelatedMemory } from "./memory-target.js";
import { resolveCliTarget } from "./targets.js";
import { rememberFromStdin } from "./memory-write.js";
import { formatMemoryOverview, overviewOptionsFromArgs } from "./overview.js";
import { readStdin } from "./stdin.js";
import { compactOptions, expansionOptions, printCompactRecall, printExpansion } from "./bounded-reads.js";
import { normalizeRetrievalDepth } from "../core/retrieval-policy/index.js";
import { FEWER_KEYWORDS_HINT } from "../core/retrieval-policy/zero-hit.js";
import { formatSearchLine, remoteSemanticSetup, searchModeSummary } from "./search-mode.js";

export type MemoryCommand =
  | "status"
  | "index"
  | "tree"
  | "overview"
  | "search"
  | "recall"
  | "delete"
  | "merge-pages"
  | "show"
  | "expand"
  | "update"
  | "process"
  | "remember"
  | "wrapup";

export async function runMemoryCommand(
  command: MemoryCommand,
  args: ParsedCliArgs,
  localMemory: LocalMemoryTransport,
  options: { allowDiscovery?: boolean } = {},
): Promise<void> {
  const retrievalDepth = command === "recall" || command === "search" ? normalizeRetrievalDepth(stringArg(args, "depth", "normal")) : undefined;
  const temporal = command === "recall" || command === "search" ? temporalOptions(args) : undefined;
  const recognition = command === "recall" || command === "search" ? recognitionFromArgs(args) : undefined;
  const compact = command === "recall" || command === "search" ? compactOptions(args) : undefined;
  if (recognition && compact) throw new Error("Search recognition filters require rich results; omit --compact.");
  const expansion = command === "expand" ? expansionOptions(args) : undefined;
  if (command === "process") {
    const selected = resolveCliTarget(args, { allowDiscovery: options.allowDiscovery });
    if (selected.kind === "remote") throw new Error("process is local/server-side only in remote V1. Run it on the server memory root.");
    const root = selected.root ?? await localMemory.findMemoryRoot();
    const result = await localMemory.processMemory(root, processOptionsFromArgs(args));
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`Processed memory: ${result.mode}${result.topic ? ` topic=${result.topic}` : ""}`);
      console.log(`Applied: ${result.applied ? "yes" : "no"}`);
      if (typeof result.modifiedCount === "number") console.log(`Modified count: ${result.modifiedCount}`);
      for (const file of result.files) console.log(`File: ${file}`);
      for (const line of result.summary) console.log(`- ${line}`);
      if (args.preview) for (const issue of result.issues ?? []) {
        console.log(`[${issue.code}; ${issue.severity}] ${issue.message}`);
        console.log(`  ${issue.rationale}`);
        for (const evidence of issue.evidence) console.log(`  ${evidence.file}:${evidence.lineStart ?? "?"}-${evidence.lineEnd ?? "?"} ${evidence.text}`);
      }
    }
    return;
  }

  if (command === "index" && (args.lexical !== undefined || args["semantic-model"] !== undefined || args["setup-semantic"] !== undefined) && resolveCliTarget(args, { allowDiscovery: options.allowDiscovery }).kind === "remote") {
    throw new Error("--lexical, --semantic-model and --setup-semantic are server-local policy flags; configure them on the server memory root, not a remote target.");
  }
  let indexOptions = command === "index" ? indexOptionsFromArgs(args) : undefined;
  const target = await commandMemoryTarget(args, localMemory, { allowDiscovery: options.allowDiscovery });

  if (expansion) {
    await printExpansion(target, localMemory, expansion);
    return;
  }

  if (command === "status") {
    const status = target.kind === "remote" ? await target.memory.memoryRootStatus() : await localMemory.memoryRootStatus(target.root);
    const scope = target.kind;
    const result = scope === "remote" && status.semanticSetup ? { ...status, semanticSetup: remoteSemanticSetup(status.semanticSetup) } : status;
    if (args.json) console.log(JSON.stringify({ ...result, ...(result.semanticSetup ? { search: searchModeSummary(result.semanticSetup, scope)!.mode } : {}), target: { kind: target.kind, source: target.source, ...(target.brain ? { brain: target.brain } : {}), ...(target.kind === "local" ? { root: target.root } : { url: target.url, credential: target.credential.summary }) } }, null, 2));
    else {
      console.log(`${target.kind === "remote" ? "Remote memory" : "Memory root"}: ${target.kind === "remote" ? target.url : result.root}`);
      console.log(`Target source: ${target.brain ? `brain ${target.brain}` : target.source}`);
      if (target.kind === "remote") console.log(`Access key: ${target.credential.description}, accepted`);
      console.log(`Initialized: ${result.initialized ? "yes" : "no"}`);
      if (result.configFile) console.log(`Config: ${result.configFile}${result.schemaVersion ? ` (schema v${result.schemaVersion})` : ""}`);
      console.log(`Compatible: ${result.compatible ? "yes" : "no"}`);
      if (result.message) console.log(result.message);
      printReadiness(result.readiness);
      const search = formatSearchLine(result.semanticSetup, scope);
      if (search) console.log(search);
      if (result.semanticSetup) console.log(`Semantic setup: ${result.semanticSetup.state}${result.semanticSetup.nextAction ? ". " + result.semanticSetup.nextAction : ""}`);
    }
    return;
  }

  if (command === "index") {
    if (args["setup-semantic"]) {
      if (target.kind !== "local") throw new Error("Model setup is local to the brain owner.");
      if (!(await localMemory.memoryRootStatus(target.root)).compatible) throw new Error("Select a compatible brain before model setup.");
      const prepared = await cancelOnCliSignal(undefined, signal => prepareSemanticModel({ signal, download: args["download-model"] === true, ...(args["model-file"] ? { file: String(args["model-file"]) } : {}) }));
      if (prepared.status === "consent_required") {
        const nextAction = "Review download cost and model terms, then repeat with --download-model, or select verified bytes with --model-file /absolute/model.gguf.";
        if (args.json) console.log(JSON.stringify({ ...prepared, nextAction }, null, 2));
        else console.log(`${prepared.name}: ${prepared.downloadBytes} download bytes, up to ${prepared.temporaryDiskBudgetBytes} temporary disk bytes.\nModel terms: ${prepared.terms}\n${nextAction}`);
        return;
      }
      indexOptions = { ...indexOptions, indexing: prepared.policy };
    }
    const result = target.kind === "remote" ? await target.memory.indexMemory(indexOptions) : await localMemory.indexMemory(target.root, indexOptions);
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`Indexed ${result.documents} Markdown documents into QMD collection '${result.qmdCollection}' from ${result.root}`);
      printReadiness(result.readiness);
    }
    return;
  }

  if (command === "tree" || command === "overview") {
    const overviewOptions = overviewOptionsFromArgs(args);
    const result = target.kind === "remote"
      ? await target.memory.overviewMemory(overviewOptions)
      : await localMemory.overviewMemory(target.root, overviewOptions);
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else console.log(formatMemoryOverview(result, overviewOptions));
    return;
  }

  if (command === "search" || command === "recall") {
    const query = stringArg(args, command === "recall" ? "topic" : "query", command === "recall" ? stringArg(args, "query", false) : undefined);
    const limit = numberArg(args, "limit", command === "recall" ? 5 : 10);
    const depth = retrievalDepth!;
    if (compact) {
      await printCompactRecall(target, localMemory, query, limit, { ...compact, ...(args["read-only"] ? { readOnly: true } : {}), ...(args["no-refresh"] ? { refresh: false } : {}), ...(temporal ? { temporal } : {}) });
      return;
    }
    const result = target.kind === "remote"
      ? await target.memory.searchMemory(query, limit, { depth, ...(recognition ? { recognition } : {}), mode: command, ...(args["read-only"] ? { readOnly: true } : {}), ...(temporal ? { temporal } : {}) })
      : await localMemory.searchMemory(target.root, query, limit, { depth, ...(recognition ? { recognition } : {}), ...(args["read-only"] ? { readOnly: true } : {}), ...(args["no-refresh"] ? { refresh: false } : {}), ...(temporal ? { temporal } : {}) });
    if (args.json) console.log(JSON.stringify({ ...result, mode: command }, null, 2));
    else {
      if (command === "recall") console.log(`Prior memory scan for: ${query}\n`);
      if (result.temporal) {
        const { interval, coverage } = result.temporal;
        console.log(`Evidence interval (UTC): [${interval.from ?? "unbounded"}, ${interval.toExclusive ?? "unbounded"}); order: ${interval.order}${interval.referenceDate ? `; reference date: ${interval.referenceDate}` : ""}`);
        console.log(`Temporal coverage: ${coverage.eligibleDocuments} eligible; ${coverage.excludedUndated} undated and ${coverage.excludedInvalid} invalid excluded; ${coverage.unvisitedDocuments} unvisited (not a match count).`);
      }
      if (result.recognition) console.log(`Search recognition: up to ${result.recognition.candidateLimit} ranked candidates; other matches may exist. ${result.recognition.matched} matches within candidates.${result.recognition.nextOffset !== undefined ? ` Next offset: ${result.recognition.nextOffset}.` : ""}`);
      printRetrievalWarnings(result);
      console.log(formatHumanResults(result.results, { temporal: Boolean(temporal), fewerKeywords: result.retrieval?.warnings?.includes(FEWER_KEYWORDS_HINT) }));
    }
    return;
  }

  if (command === "delete") { await deleteMemoryDocumentFromArgs(target, localMemory, args); return; }
  if (command === "merge-pages") { await mergePagesFromArgs(target, localMemory, args); return; }

  if (command === "show") {
    await showMemoryDocumentFromArgs(target, localMemory, args);
    return;
  }

  if (command === "update") {
    await updateMemoryDocumentFromArgs(target, localMemory, args);
    return;
  }

  if (command === "remember") {
    const result = await rememberFromStdin(target, localMemory, args);
    if (!stringArg(args, "title", false).trim()) {
      const named = typeof result.title === "string" && result.title ? `titled it "${result.title}" from its text` : "the target gave it a default title";
      const warning = `No --title given, so ${named}. Always pass --title "<name>" to remember; rename with show and update.`;
      // JSON output stays one object on stdout; plain output warns on stderr.
      if (args.json) result.warning = warning;
      else console.error(`Warning: ${warning}`);
    }
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(result.addedToExisting
        ? `Added to existing page with this title: ${result.file}${result.mergedPages ? ` (first merged ${result.mergedPages} pages that shared it)` : ""}`
        : `Remembered memory: ${result.file}`);
      printCreationIndexing(result);
    }
    return;
  }

  if (command === "wrapup") {
    const title = stringArg(args, "title");
    const topic = stringArg(args, "topic", false).trim();
    const limit = numberArg(args, "limit", 5);
    const body = readStdin();
    const relatedMemory = topic ? await recallRelatedMemory(target, localMemory, topic, limit) : { skipped: true as const, reason: "--topic not provided" };
    const written = target.kind === "remote"
      ? await target.memory.writeSessionWrapup({ title, body, tags: stringListArg(args, "tag"), recallTopic: topic || undefined })
      : await localMemory.writeSessionWrapup(target.root, { title, body, tags: stringListArg(args, "tag"), recallTopic: topic || undefined });
    const result = { ...pendingCreationIndex(), ...written };
    if (args.json) console.log(JSON.stringify({ ...result, relatedMemory }, null, 2));
    else {
      if (topic && !relatedMemory.skipped) {
        console.log(`Related memory preflight for: ${topic}\n`);
        console.log(formatHumanResults(relatedMemory.results));
        console.log("");
      } else {
        console.log("Related memory preflight skipped: --topic not provided.\n");
      }
      console.log(`Wrote session wrapup: ${result.file}\n`);
      printCreationIndexing(result);
      console.log(typeof result.body === "string" ? result.body : body.trimEnd());
    }
  }
}

function processApplyArg(args: ParsedCliArgs): boolean {
  // Legacy parseArgs preserves '=' in flag keys; handle Boolean spelling here
  // without changing parsing for unrelated commands.
  const equals = Object.keys(args).filter(key => key.startsWith("apply="));
  if (equals.length > 1 || (equals.length && args.apply !== undefined)) throw new Error("--apply must not be repeated.");
  let value: unknown = args.apply;
  if (equals.length) {
    const key = equals[0]!;
    if (args[key] !== true) throw new Error("--apply must be a boolean flag or true/false.");
    value = key.slice("apply=".length);
  }
  if (value === undefined || value === false || value === "false") return false;
  if (value === true || value === "true") return true;
  throw new Error("--apply must be a boolean flag or true/false.");
}

function processOptionsFromArgs(args: ParsedCliArgs) {
  return {
    mode: stringArg(args, "mode"),
    apply: processApplyArg(args),
    preview: args.preview === true,
    topic: stringArg(args, "topic", false).trim() || undefined,
    since: stringArg(args, "since", false).trim() || undefined,
    ifMatch: stringArg(args, "if-match", false).trim() || undefined,
    limit: numberArg(args, "limit", 0) || undefined,
  };
}

function indexOptionsFromArgs(args: ParsedCliArgs): IndexMemoryOptions {
  for (const flag of ["rebuild", "lexical"]) {
    if (args[flag] !== undefined && args[flag] !== true) throw new Error(`--${flag} is a boolean flag and takes no value.`);
  }
  if (args.lexical && args["semantic-model"] !== undefined) throw new Error("Use only one of --lexical or --semantic-model.");
  const options: IndexMemoryOptions = {};
  if (args.rebuild) options.rebuild = true;
  if (args.lexical) options.indexing = { mode: "lexical" };
  if (args["semantic-model"] !== undefined) {
    const model = args["semantic-model"];
    if (typeof model !== "string" || !path.isAbsolute(model)) throw new Error("--semantic-model requires an absolute local model path.");
    options.indexing = { mode: "semantic", model };
  }
  return options;
}

function printReadiness(readiness?: RetrievalReadiness): void {
  if (!readiness) return;
  console.log(`Readiness: ${readiness.freshness}; modes: ${readiness.modes.join(", ") || "none"}; embeddings: ${readiness.embedding}`);
  console.log("Modes/coverage describe index metadata, not verified inference or relevance; lexical-only retrieval can miss paraphrases.");
  if (readiness.lastFailure) console.log(`Last index failure: ${readiness.lastFailure.code}`);
}

function printRetrievalWarnings(result: SearchMemoryResult): void {
  const warnings = new Set(result.retrieval?.warnings ?? []);
  // Shown as plain guidance beside the empty result, not as a degraded-retrieval warning.
  warnings.delete(FEWER_KEYWORDS_HINT);
  if (result.readiness && result.readiness.freshness !== "fresh") warnings.add(`Index is ${result.readiness.freshness}; results may be incomplete. Run index to refresh.`);
  if (result.readiness?.embedding === "incomplete" || result.readiness?.embedding === "unknown") warnings.add("Semantic readiness is incomplete or unknown; retrieval may be degraded.");
  if (result.retrieval?.status === "partial" && !warnings.size) warnings.add("Retrieval is partial; results may be incomplete.");
  for (const warning of warnings) console.log(`Warning: ${warning}`);
}

function printCreationIndexing(result: MemoryWriteResult): void {
  console.log(`Saved document ID: ${result.id}`);
  if (result.indexing.status === "indexed") return;
  console.log(`${result.indexing.status === "failed" ? "Partial success" : "Index pending"}: Markdown saved; indexing ${result.indexing.status}.`);
  if (result.indexing.diagnostic) {
    console.log(result.indexing.diagnostic.message);
    console.log(result.indexing.diagnostic.recovery);
  }
}
