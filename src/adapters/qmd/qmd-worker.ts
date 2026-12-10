/** Isolated, version-pinned QMD worker. stdin -> one final JSON response on stdout. */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { MarkdownDocument } from "../../types.js";
import { assertSameReadOnlyQmdGeneration, observeReadOnlyQmdGeneration, ReadOnlyQmdError } from "./qmd-read-only.js";
import { acceptedQmdVersion, compareQmdVersions, databasePath, QMD_COLLECTION, QMD_DREAM_COLLECTION, SUPPORTED_QMD_VERSION } from "./qmd-cli.js";

export interface WorkerPolicy {
  mode: "lexical" | "semantic";
  model?: string;
  modelHash?: string;
  modelId?: string;
}
export interface WorkerIndexRequest {
  action?: "index";
  sdkPath: string;
  root: string;
  dbPath: string;
  sourceRoot: string;
  documents: Array<MarkdownDocument & { content: string }>;
  manifest: Record<string, unknown>;
  policy: WorkerPolicy;
  rebuild?: boolean;
  ownerPid?: number;
}
export interface WorkerManifestRequest {
  action: "manifest";
  sdkPath: string;
  dbPath: string;
}
export interface WorkerReadOnlyRequest {
  action: "read-only-query" | "read-only-generation";
  sdkPath: string;
  root: string;
  dbPath: string;
  generation: string;
  query?: string;
  limit?: number;
  collection?: string;
}
export type WorkerRequest = WorkerIndexRequest | WorkerManifestRequest | WorkerReadOnlyRequest;

export interface WorkerWork {
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
  /** Number of embedding chunks written, not document count. */
  embedded: number;
}
interface EmbeddingState {
  state: "complete" | "disabled";
  model?: string;
  modelHash?: string;
  fingerprint?: string;
  hashes?: number;
  chunks?: number;
  emptyHashes?: number;
  pending?: number;
}
type Manifest = Record<string, unknown> & { embedding?: EmbeddingState; policy?: WorkerPolicy; qmdVersion?: string };
type Row = Record<string, unknown>;
interface Database {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...params: unknown[]): Row | undefined;
    all(...params: unknown[]): Row[];
    run(...params: unknown[]): unknown;
  };
  close(): void;
}
interface Llm {
  dispose(): Promise<void>;
  resolveModel(uri: string): Promise<string>;
  ensureLlama(allowBuild?: boolean): Promise<unknown>;
}
interface InternalStore {
  db: Database;
  llm: Llm;
  insertContent(hash: string, content: string, createdAt: string): void;
  insertDocument(collection: string, file: string, title: string, hash: string, createdAt: string, modifiedAt: string): void;
  findActiveDocument(collection: string, file: string): { id: number; hash: string; title: string } | null;
  updateDocument(id: number, title: string, hash: string, modifiedAt: string): void;
  updateDocumentTitle(id: number, title: string, modifiedAt: string): void;
  deactivateDocument(collection: string, file: string): void;
  getActiveDocumentPaths(collection: string): string[];
  clearAllEmbeddings(): void;
  /** QMD 2.9.0: create the partitioned vector table for these dimensions (fails on a mismatch). */
  ensureVecTable?(dimensions: number): void;
}
interface SdkStore { internal: InternalStore; close(): Promise<void> }
interface StoreModule {
  upsertStoreCollection(db: Database, name: string, config: { path: string; pattern: string }): void;
  deleteStoreCollection(db: Database, name: string): boolean;
  getEmbeddingFingerprint(model: string): string;
  getHashesForEmbedding(db: Database, model: string): Array<{ hash: string; body: string }>;
  generateEmbeddings(store: InternalStore, options: { model: string; chunkStrategy: "regex" }): Promise<{
    chunksEmbedded: number; errors: number; failures?: unknown[];
  }>;
  // QMD 2.9.0 building blocks of generateEmbeddings, used inside jumpyBrain's own transaction.
  extractTitle?(content: string, filename: string): string;
  chunkDocumentByTokens?(content: string, maxTokens?: number, overlapTokens?: number, windowTokens?: number,
    filepath?: string, chunkStrategy?: "regex"): Promise<Array<{ text: string; pos: number }>>;
  insertEmbedding?(db: Database, hash: string, seq: number, pos: number, embedding: Float32Array, model: string,
    embeddedAt: string, totalChunks: number, fingerprint: string): void;
  copyVectorsToNewCollections?(db: Database): { copied: number; queued: number };
}
interface EmbeddingSession {
  embed(text: string, options: { model: string }): Promise<{ embedding: number[] } | null>;
  embedBatch(texts: string[], options: { model: string }): Promise<Array<{ embedding: number[] } | null>>;
}
interface LlmModule {
  LlamaCpp: new (options: { embedModel: string }) => Llm;
  setDefaultLlamaCpp(llm: Llm | null): void;
  withLLMSessionForLlm?<T>(llm: Llm, fn: (session: EmbeddingSession) => Promise<T>, options?: Record<string, unknown>): Promise<T>;
  formatDocForEmbedding?(text: string, title: string, modelUri: string): string;
}

const EMBED_BATCH = 32;
const EMBED_ATTEMPTS = 3;
/**
 * QMD 2.9.0's generateEmbeddings commits each batch in its own transaction and
 * refuses to run inside a caller's transaction. jumpyBrain commits documents,
 * vectors and the generation manifest together, so for 2.9.0 the worker runs
 * the same steps with QMD's exported building blocks inside its transaction:
 * reuse vectors for hashes that gained a collection, then chunk (regex
 * strategy, store-selected model), format, embed in batches of 32 and insert
 * every chunk with insertEmbedding. A chunk that still has no vector after
 * three attempts fails the whole update, which then rolls back.
 */
async function embedInTransaction(store: InternalStore, api: StoreModule, llmModule: LlmModule, llm: Llm, model: string): Promise<number> {
  const { extractTitle, chunkDocumentByTokens, insertEmbedding, copyVectorsToNewCollections } = api;
  const { withLLMSessionForLlm, formatDocForEmbedding } = llmModule;
  requireCondition(extractTitle && chunkDocumentByTokens && insertEmbedding && copyVectorsToNewCollections
    && withLLMSessionForLlm && formatDocForEmbedding && store.ensureVecTable);
  const db = store.db;
  const fingerprint = api.getEmbeddingFingerprint(model);
  const embeddedAt = new Date().toISOString();
  copyVectorsToNewCollections(db);
  const pending = api.getHashesForEmbedding(db, model) as Array<{ hash: string; path?: string }>;
  // generateEmbeddings embeds the full stored body; getHashesForEmbedding caps it.
  const body = db.prepare("SELECT doc FROM content WHERE hash = ?");
  let embedded = 0;
  let tableReady = false;
  await withLLMSessionForLlm(llm, async session => {
    for (const doc of pending) {
      const content = String(body.get(doc.hash)?.doc ?? "");
      if (!content.trim()) continue;
      const file = doc.path ?? "";
      const title = extractTitle(content, file);
      const chunks = await chunkDocumentByTokens(content, undefined, undefined, undefined, file, "regex");
      for (let start = 0; start < chunks.length; start += EMBED_BATCH) {
        const batch = chunks.slice(start, start + EMBED_BATCH);
        const texts = batch.map(chunk => formatDocForEmbedding(chunk.text, title, model));
        let vectors: Array<{ embedding: number[] } | null> = [];
        try { vectors = await session.embedBatch(texts, { model }); } catch { /* Retried chunk by chunk below. */ }
        for (const [offset, chunk] of batch.entries()) {
          let vector = vectors[offset];
          for (let attempt = 1; !vector?.embedding?.length && attempt < EMBED_ATTEMPTS; attempt++) {
            try { vector = await session.embed(texts[offset], { model }); } catch { vector = null; }
          }
          requireCondition(vector?.embedding?.length);
          if (!tableReady) { store.ensureVecTable!(vector.embedding.length); tableReady = true; }
          insertEmbedding(db, doc.hash, start + offset, chunk.pos, new Float32Array(vector.embedding), model, embeddedAt, chunks.length, fingerprint);
          embedded++;
        }
      }
    }
  }, { maxDuration: 30 * 60 * 1000, name: "jumpybrainIndex" });
  return embedded;
}

const COLLECTION = QMD_COLLECTION;
/** Retired separate topic-page collection: older generations may still hold its rows. */
const LEGACY_DREAMS = QMD_DREAM_COLLECTION;
const BUSY_TIMEOUT_MS = 5_000;
let stage = "input";

function requireCondition(condition: unknown): asserts condition {
  if (!condition) throw new Error("worker invariant failed");
}
function tableExists(db: Database, name: string): boolean {
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}
function committedManifest(db: Database): Manifest | null {
  if (!tableExists(db, "jb_generation")) return null;
  const row = db.prepare("SELECT manifest FROM jb_generation WHERE id = 1").get();
  if (!row) return null;
  const manifest: unknown = JSON.parse(String(row.manifest));
  requireCondition(manifest && typeof manifest === "object" && !Array.isArray(manifest));
  return manifest as Manifest;
}
async function fileHash(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
async function validateSdk(sdkPath: string): Promise<string> {
  stage = "sdk-version";
  requireCondition(typeof sdkPath === "string" && path.isAbsolute(sdkPath));
  requireCondition(path.basename(sdkPath) === "index.js" && path.basename(path.dirname(sdkPath)) === "dist");
  const pkg = JSON.parse(await readFile(path.resolve(sdkPath, "../../package.json"), "utf8"));
  requireCondition(pkg.name === "@tobilu/qmd" && acceptedQmdVersion(pkg.version));
  return pkg.version;
}
let engineVersion = SUPPORTED_QMD_VERSION;

/**
 * QMD 2.9.0 moved vectors from `vectors_vec` (keyed by hash_seq) into a vec0
 * table partitioned by collection, with `vector_rows` mapping rowids back to
 * (hash, seq, collection). A store opened by 2.9.0 converts the legacy table in
 * place; 2.8.3 never reads the new layout.
 */
const PARTITIONED_VECTORS = "vectors_by_collection";
const VECTOR_ROWS = "vector_rows";
const VECTOR_COLLECTION_IDS = "vector_collection_ids";
function partitionedVectors(db: Database): boolean {
  return tableExists(db, PARTITIONED_VECTORS) || tableExists(db, VECTOR_ROWS);
}

/** An older engine must never write into an index a newer engine upgraded. */
async function refuseUpgradedIndex(request: WorkerIndexRequest): Promise<void> {
  if (compareQmdVersions(engineVersion, SUPPORTED_QMD_VERSION) >= 0) return;
  stage = "engine-version";
  try { await stat(request.dbPath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const Database = createRequire(request.sdkPath)("better-sqlite3") as new (
    file: string, options: { readonly: boolean; fileMustExist: boolean; timeout: number },
  ) => Database;
  const db = new Database(request.dbPath, { readonly: true, fileMustExist: true, timeout: BUSY_TIMEOUT_MS });
  try {
    const recorded = committedManifest(db)?.qmdVersion;
    requireCondition(!partitionedVectors(db));
    requireCondition(typeof recorded !== "string" || compareQmdVersions(recorded, engineVersion) <= 0);
  } finally { db.close(); }
}

/** Does not initialize QMD schemas, instantiate models, or create a missing database. */
async function recoverManifest(request: WorkerManifestRequest): Promise<{ manifest: Manifest | null }> {
  stage = "manifest";
  try { await stat(request.dbPath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { manifest: null };
    throw error;
  }
  const Database = createRequire(request.sdkPath)("better-sqlite3") as new (
    file: string, options: { readonly: boolean; fileMustExist: boolean; timeout: number },
  ) => Database;
  const db = new Database(request.dbPath, { readonly: true, fileMustExist: true, timeout: BUSY_TIMEOUT_MS });
  try { return { manifest: committedManifest(db) }; }
  finally { db.close(); }
}

/** Open an immutable, physical read-only URI, never QMD createStore/openDatabase.
 * A committed WAL is NOT part of immutable SQLite's view; reject it first.
 */
async function readOnlyQuery(request: WorkerReadOnlyRequest): Promise<{ generation: string; rows?: Row[] }> {
  stage = "read-only";
  requireCondition(typeof request.root === "string" && path.isAbsolute(request.root));
  requireCondition(request.dbPath === databasePath(request.root));
  if (typeof request.generation !== "string" || !request.generation.trim()) throw new ReadOnlyQmdError("read_only_missing");
  const before = await observeReadOnlyQmdGeneration(request.root);
  if (before.generation !== request.generation) throw new ReadOnlyQmdError("read_only_generation");
  // libsqlite reads this setting when the native module loads, not per connection.
  process.env.SQLITE_USE_URI = "1";
  const Database = createRequire(request.sdkPath)("better-sqlite3") as new (
    file: string, options: { readonly: boolean; fileMustExist: boolean; timeout: number },
  ) => Database;
  const uri = pathToFileURL(request.dbPath);
  uri.search = "?mode=ro&immutable=1";
  const db = new Database(uri.href, { readonly: true, fileMustExist: true, timeout: BUSY_TIMEOUT_MS });
  try {
    const manifest = committedManifest(db);
    if (!manifest?.generation) throw new ReadOnlyQmdError("read_only_missing");
    if (manifest.generation !== request.generation) throw new ReadOnlyQmdError("read_only_generation");
    if (request.action === "read-only-generation") return { generation: request.generation };
    // QMD 2.9.0's searchFTS reads tables (document metadata, processor specs)
    // that only a 2.9.0 store open creates. An index only 2.8.3 has opened needs
    // that one-time upgrade by an ordinary search or index; never write it here.
    if (compareQmdVersions(engineVersion, SUPPORTED_QMD_VERSION) >= 0
      && !(tableExists(db, "document_metadata") && tableExists(db, "processor_specs"))) throw new ReadOnlyQmdError("read_only_upgrade");
    requireCondition(typeof request.query === "string" && Number.isSafeInteger(request.limit) && request.limit! >= 1 && request.limit! <= 160);
    requireCondition(request.collection === QMD_COLLECTION);
    // Import only the pinned pure retrieval functions. No CLI/schema/config/cache
    // setup, vector extension, model construction or inference is invoked.
    const api = await import(pathToFileURL(path.join(path.dirname(request.sdkPath), "store.js")).href) as {
      searchFTS(db: Database, query: string, limit: number, collection: string): Array<{
        filepath: string; hash: string; docid?: string; score: number; title: string; body?: string; context?: string;
      }>;
      extractSnippet(body: string, query: string, maxLen: number): { line: number; snippet: string };
    };
    const rows = api.searchFTS(db, request.query!, Math.max(50, request.limit! * 2), request.collection!)
      .filter(row => row.score >= 0).slice(0, request.limit).map(row => {
        const snippet = api.extractSnippet(row.body || "", request.query!, 300);
        const docid = row.docid || row.hash?.slice(0, 6);
        return {
          ...(docid ? { docid: `#${docid}` } : {}),
          score: Math.round(row.score * 100) / 100,
          file: row.filepath, line: snippet.line, title: row.title,
          ...(row.context ? { context: row.context } : {}),
          ...(snippet.snippet ? { snippet: snippet.snippet } : {}),
        };
      });
    return { generation: request.generation, rows };
  } finally {
    db.close();
    assertSameReadOnlyQmdGeneration(before, await observeReadOnlyQmdGeneration(request.root));
  }
}

function validateDocuments(request: WorkerIndexRequest): void {
  requireCondition(Array.isArray(request.documents));
  requireCondition(request.rebuild === undefined || typeof request.rebuild === "boolean");
  requireCondition(request.manifest && typeof request.manifest === "object" && !Array.isArray(request.manifest));
  requireCondition(request.policy?.mode === "lexical" || request.policy?.mode === "semantic");
  requireCondition(typeof request.root === "string" && path.isAbsolute(request.root));
  requireCondition(typeof request.sourceRoot === "string" && path.isAbsolute(request.sourceRoot));
  const paths = new Set<string>();
  for (const doc of request.documents) {
    requireCondition(typeof doc.content === "string" && typeof doc.relativePath === "string");
    const file = doc.relativePath;
    requireCondition(file && !file.includes("\\") && !file.includes("\0") && !path.posix.isAbsolute(file));
    requireCondition(file.split("/").every(part => part && part !== "." && part !== ".."));
    requireCondition(!paths.has(file));
    requireCondition(doc.frontmatter && typeof doc.frontmatter === "object");
    paths.add(file);
  }
}

function ingest(request: WorkerIndexRequest, store: InternalStore, api: StoreModule): WorkerWork {
  const work: WorkerWork = { added: 0, updated: 0, unchanged: 0, removed: 0, embedded: 0 };
  const now = new Date().toISOString();
  const prepared = request.documents.map(doc => ({
    doc,
    hash: createHash("sha256").update(doc.content).digest("hex"),
    title: typeof doc.frontmatter.title === "string" && doc.frontmatter.title.trim()
      ? doc.frontmatter.title.trim() : path.posix.basename(doc.relativePath, ".md").replace(/[-_]/g, " "),
  }));
  api.upsertStoreCollection(store.db, COLLECTION, { path: request.sourceRoot, pattern: "**/*.md" });
  const desired = new Set<string>();
  for (const { doc, hash, title } of prepared) {
    desired.add(doc.relativePath);
    const old = store.findActiveDocument(COLLECTION, doc.relativePath);
    if (!old || old.hash !== hash) {
      // Preserve exact supplied bytes, including empty and whitespace-only documents.
      store.insertContent(hash, doc.content, now);
      if (old) store.updateDocument(old.id, title, hash, now);
      else store.insertDocument(COLLECTION, doc.relativePath, title, hash, now, now);
      work[old ? "updated" : "added"]++;
    } else if (old.title !== title) {
      store.updateDocumentTitle(old.id, title, now);
      work.updated++;
    } else work.unchanged++;
  }
  for (const file of store.getActiveDocumentPaths(COLLECTION)) {
    if (!desired.has(file)) {
      store.deactivateDocument(COLLECTION, file);
      work.removed++;
    }
  }
  // Retire the duplicate topic-page rows of older generations in this same
  // transaction. Deactivation drops their FTS rows; content stays shared.
  for (const file of store.getActiveDocumentPaths(LEGACY_DREAMS)) store.deactivateDocument(LEGACY_DREAMS, file);
  api.deleteStoreCollection(store.db, LEGACY_DREAMS);
  return work;
}

/** QMD's health check trusts metadata and counts blank docs as pending. Check both tables. */
function verifyCoverage(db: Database, api: StoreModule, model: string): Omit<EmbeddingState, "state"> {
  const fingerprint = api.getEmbeddingFingerprint(model);
  requireCondition(api.getHashesForEmbedding(db, model).every(doc => !doc.body.trim()));
  const docs = db.prepare(`SELECT DISTINCT d.hash, c.doc FROM documents d
    JOIN content c ON c.hash = d.hash WHERE d.active = 1`).all();
  const nonblank = new Set(docs.filter(row => String(row.doc).trim()).map(row => String(row.hash)));
  const metadata = db.prepare(`SELECT hash, seq, pos, model, embed_fingerprint, total_chunks
    FROM content_vectors ORDER BY hash, seq`).all();
  if (partitionedVectors(db)) {
    requireCondition(!tableExists(db, "vectors_vec"));
    // Every active (document collection, chunk) needs its own partition row.
    // Rows left for content no active document holds are harmless, as before.
    const missing = db.prepare(`SELECT COUNT(*) AS count FROM content_vectors cv
      JOIN (SELECT DISTINCT hash, collection FROM documents WHERE active = 1) d ON d.hash = cv.hash
      LEFT JOIN ${VECTOR_COLLECTION_IDS} ci ON ci.name = d.collection
      LEFT JOIN ${VECTOR_ROWS} vr ON vr.hash = cv.hash AND vr.seq = cv.seq AND vr.collection_id = ci.id
      WHERE vr.id IS NULL`).get();
    requireCondition(Number(missing?.count) === 0);
    // Each mapping row must hold a vector, and every vector a mapping row.
    // Count both sides; never JOIN sqlite-vec virtual tables.
    const rows = Number(db.prepare(`SELECT COUNT(*) AS count FROM ${VECTOR_ROWS}`).get()?.count);
    const vectors = tableExists(db, PARTITIONED_VECTORS)
      ? Number(db.prepare(`SELECT COUNT(*) AS count FROM ${PARTITIONED_VECTORS}`).get()?.count) : 0;
    requireCondition(rows === vectors);
    const unknown = db.prepare(`SELECT COUNT(*) AS count FROM ${VECTOR_ROWS} vr
      LEFT JOIN content_vectors cv ON cv.hash = vr.hash AND cv.seq = vr.seq WHERE cv.hash IS NULL`).get();
    requireCondition(Number(unknown?.count) === 0);
  } else {
    // Never JOIN sqlite-vec virtual tables: QMD documents that those joins can hang.
    const actual = tableExists(db, "vectors_vec")
      ? new Set(db.prepare("SELECT hash_seq FROM vectors_vec").all().map(row => String(row.hash_seq)))
      : new Set<string>();
    const expected = new Set(metadata.map(row => `${row.hash}_${row.seq}`));
    requireCondition(actual.size === expected.size && [...expected].every(key => actual.has(key)));
  }
  const groups = new Map<string, Row[]>();
  for (const row of metadata) {
    if (!nonblank.has(String(row.hash))) continue;
    const group = groups.get(String(row.hash)) ?? [];
    group.push(row);
    groups.set(String(row.hash), group);
  }
  let chunks = 0;
  for (const hash of nonblank) {
    const rows = groups.get(hash);
    requireCondition(rows?.length);
    for (const [seq, row] of rows.entries()) {
      requireCondition(row.seq === seq && row.total_chunks === rows.length);
      requireCondition(row.model === model && row.embed_fingerprint === fingerprint);
      requireCondition(Number.isInteger(row.pos) && Number(row.pos) >= 0);
    }
    chunks += rows.length;
  }
  return { fingerprint, hashes: nonblank.size, chunks, emptyHashes: docs.length - nonblank.size, pending: 0 };
}

async function index(request: WorkerIndexRequest): Promise<{ manifest: Manifest; work: WorkerWork }> {
  stage = "input";
  validateDocuments(request);
  const policy = { ...request.policy };
  if (policy.mode === "semantic") {
    stage = "model";
    requireCondition(typeof policy.model === "string" && path.isAbsolute(policy.model));
    requireCondition((await stat(policy.model)).isFile());
    // Check before QMD's model resolver can delete a bad file or attempt any download.
    const stream = createReadStream(policy.model, { start: 0, end: 3 });
    let magic = "";
    for await (const part of stream) magic += part.toString("ascii");
    requireCondition(magic === "GGUF");
    const hash = await fileHash(policy.model);
    requireCondition(!policy.modelHash || policy.modelHash.toLowerCase() === hash);
    policy.modelHash = hash;
  }
  process.env.QMD_SQLITE_BUSY_TIMEOUT = String(BUSY_TIMEOUT_MS);
  // Same workaround as QMD's Node launcher, before native model libraries are imported.
  if (process.platform === "darwin") process.env.GGML_METAL_NO_RESIDENCY = "1";
  await refuseUpgradedIndex(request);
  stage = "open";
  const sdk = await import(pathToFileURL(request.sdkPath).href) as {
    createStore(options: { dbPath: string }): Promise<SdkStore>;
  };
  const api = await import(pathToFileURL(path.join(path.dirname(request.sdkPath), "store.js")).href) as StoreModule;
  // No inline config: SDK config synchronization would mutate collections outside our transaction.
  const sdkStore = await sdk.createStore({ dbPath: request.dbPath });
  const store = sdkStore.internal;
  const db = store.db;
  let transaction = false;
  let llm: Llm | undefined;
  let resetSingleton: (() => void) | undefined;
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA synchronous = FULL`);
    stage = "transaction";
    db.exec("BEGIN IMMEDIATE");
    transaction = true;
    db.exec("CREATE TABLE IF NOT EXISTS jb_generation (id INTEGER PRIMARY KEY CHECK (id = 1), manifest TEXT NOT NULL)");
    const previous = committedManifest(db);
    stage = "engine-version";
    requireCondition(typeof previous?.qmdVersion !== "string" || compareQmdVersions(previous.qmdVersion, engineVersion) <= 0);
    stage = "compatibility";
    const previousHash = previous?.embedding?.modelHash
      ?? (previous?.policy?.mode === "semantic" ? previous.policy.modelHash : undefined);
    const vectorCount = Number(db.prepare("SELECT COUNT(*) AS count FROM content_vectors").get()?.count);
    if (policy.mode === "semantic" && !request.rebuild) {
      requireCondition(!previousHash || previousHash === policy.modelHash);
      // Never silently adopt legacy/unknown model vectors by pathname alone.
      requireCondition(vectorCount === 0 || !!previousHash);
    }
    // A legacy topic-page collection is accepted here and retired during ingest.
    requireCondition(!db.prepare("SELECT 1 FROM documents WHERE active = 1 AND collection NOT IN (?, ?) LIMIT 1")
      .get(COLLECTION, LEGACY_DREAMS));
    if (request.rebuild) {
      stage = "rebuild";
      store.clearAllEmbeddings();
      // Re-ingest the exact canonical snapshot, not just vectors. Otherwise
      // unchanged hashes skip insert/update and leave missing FTS/content intact.
      // QMD delete triggers remove associated FTS rows; the explicit FTS clear
      // also removes orphan rows. All of this rolls back with the vectors.
      db.exec("DELETE FROM documents");
      db.exec("DELETE FROM content");
      db.exec("DELETE FROM documents_fts");
      db.exec("DELETE FROM llm_cache");
    }
    stage = "ingest";
    const work = ingest(request, store, api);
    let embedding: EmbeddingState = {
      state: "disabled",
      // Retain identity across an intentional semantic -> lexical -> semantic transition.
      ...(request.rebuild ? {} : {
        model: previous?.embedding?.model,
        modelHash: previousHash,
        fingerprint: previous?.embedding?.fingerprint,
      }),
    };
    if (policy.mode === "semantic") {
      stage = "embed";
      const llmModule = await import(pathToFileURL(path.join(path.dirname(request.sdkPath), "llm.js")).href) as LlmModule;
      llm = new llmModule.LlamaCpp({ embedModel: policy.model! });
      // Enforce local-only resolution, including the global tokenizer used by chunkDocumentByTokens.
      llm.resolveModel = async (uri: string) => {
        requireCondition(uri === policy.model && (await stat(uri)).isFile());
        return uri;
      };
      const ensureLlama = llm.ensureLlama.bind(llm);
      // Also prohibit native-runtime downloads/source builds, not just model downloads.
      llm.ensureLlama = () => ensureLlama(false);
      store.llm = llm;
      llmModule.setDefaultLlamaCpp(llm);
      resetSingleton = () => llmModule.setDefaultLlamaCpp(null);
      if (compareQmdVersions(engineVersion, SUPPORTED_QMD_VERSION) >= 0) {
        work.embedded = await embedInTransaction(store, api, llmModule, llm, policy.model!);
      } else {
        const result = await api.generateEmbeddings(store, { model: policy.model!, chunkStrategy: "regex" });
        requireCondition(result.errors === 0 && !result.failures?.length);
        work.embedded = result.chunksEmbedded;
      }
      stage = "coverage";
      embedding = { state: "complete", model: policy.model, modelHash: policy.modelHash,
        ...verifyCoverage(db, api, policy.model!) };
      // An externally replaced model must not be published under the initial digest.
      requireCondition(await fileHash(policy.model!) === policy.modelHash);
      stage = "model-close";
      await llm.dispose();
      llm = undefined;
      resetSingleton();
      resetSingleton = undefined;
    }
    stage = "commit";
    // An orphaned writer must not commit after its orchestration lock is reclaimed.
    if (request.ownerPid) process.kill(request.ownerPid, 0);
    const manifest: Manifest = { ...request.manifest, policy, embedding, qmdVersion: engineVersion };
    db.prepare("INSERT INTO jb_generation (id, manifest) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET manifest = excluded.manifest")
      .run(JSON.stringify(manifest));
    db.exec("COMMIT");
    transaction = false;
    return { manifest, work };
  } finally {
    if (transaction) {
      try { db.exec("ROLLBACK"); } catch { /* Closing the connection also rolls back. */ }
    }
    resetSingleton?.();
    try { await llm?.dispose(); }
    finally { await sdkStore.close(); }
  }
}

async function main(): Promise<void> {
  // QMD/native libraries may log; their text is not part of the public error protocol.
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
  let readOnly = false;
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    const request = JSON.parse(Buffer.concat(chunks).toString("utf8")) as WorkerRequest;
    requireCondition(request && typeof request === "object");
    readOnly = request.action === "read-only-query" || request.action === "read-only-generation";
    requireCondition(typeof request.dbPath === "string" && path.isAbsolute(request.dbPath));
    requireCondition(request.action === undefined || request.action === "index" || request.action === "manifest" || readOnly);
    engineVersion = await validateSdk(request.sdkPath);
    const result = request.action === "read-only-query" || request.action === "read-only-generation"
      ? await readOnlyQuery(request) : request.action === "manifest" ? await recoverManifest(request) : await index(request as WorkerIndexRequest);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    if (readOnly) {
      const safe = error instanceof ReadOnlyQmdError ? error : new ReadOnlyQmdError(stage === "sdk-version" ? "read_only_sdk" : "read_only_invalid");
      process.stdout.write(`${JSON.stringify({ error: { code: safe.code, message: safe.message } })}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`${JSON.stringify({ error: { code: "qmd_worker_failed", stage,
      message: `QMD indexing worker failed during ${stage}.` } })}\n`);
    process.exitCode = 1;
  }
}

await main();
