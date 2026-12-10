// Eval-only instrumentation of compiled real runtime. It never ships or enables a product flag.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { naturalQuestion } from './constraint-policy.mjs';
import { prioritizeNamedIdentity } from './identity-policy.mjs';
import { supplementNamedCandidates } from './discovery-policy.mjs';
import { evidenceContext, relationshipProjection, injectNeighbors } from './experiment-policy.mjs';

const SIMPLIFY_FAMILIES = ['expansion', 'relaxation', 'boosts', 'title', 'depthDream', 'named', 'diversify'];
const BOOST_TERMS = ['exact', 'metadata', 'temporal', 'strength', 'confidence'];
export const SIMPLIFY_ARMS = {
  'no-expansion': ['expansion'], 'no-relaxation': ['relaxation'], 'no-boosts': ['boosts'], 'no-title': ['title'],
  'no-depth-dream': ['depthDream'], 'no-dream': ['dream'], 'no-depth': ['depth'], 'no-named': ['named'], 'no-diversify': ['diversify'], plain: SIMPLIFY_FAMILIES,
  // Leave-one-out boost terms (2026-12 follow-up): one score term each.
  'no-exact': ['exact'], 'no-metadata': ['metadata'], 'no-temporal': ['temporal'], 'no-strength': ['strength'], 'no-confidence': ['confidence'],
  // The shallow source-focused topic-page cap in toSearchResult.
  'no-dream-cap': ['dreamCap'],
};

export async function installExperiment(config) {
  const fromRuntime = relative => import(pathToFileURL(path.join(config.repo, 'dist', relative)));
  const dependencies = Object.assign({}, ...await Promise.all(['core/canonical/markdown-structure.js', 'core/retrieval-policy/compact.js', 'core/frontmatter.js', 'core/canonical/links.js'].map(fromRuntime)));
  let projection = new Map(), llm, events = [], last = {};
  const naturalArm = ['natural-question', 'natural-question-read-cited'].includes(config.arm);
  globalThis.__workspaceNaturalQuestion = naturalQuestion;
  // Simplification ablations (2026-12): switch off one production heuristic family, or all of them.
  const off = new Set(SIMPLIFY_ARMS[config.arm] ?? []);
  globalThis.__workspaceOff = off;
  const hook = registerHooks({ load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.startsWith(pathToFileURL(path.join(config.repo, 'dist/')).href)) return result;
    let source = String(result.source);
    const replace = (before, after) => { assert.equal(source.split(before).length, 2, `Instrumentation seam changed: ${url}`); source = source.replace(before, after); };
    if (naturalArm && url.endsWith('/adapters/qmd/qmd-query.js')) {
      replace('export function hasQueryConstraints(value) {', 'export function hasQueryConstraints(value) {\n    value = globalThis.__workspaceNaturalQuestion(value)?.constraintProbe ?? value;');
      replace('function relaxationQueries(value) {', 'function relaxationQueries(value) {\n    value = globalThis.__workspaceNaturalQuestion(value)?.query ?? value;');
      replace('export function qmdLexQueries(value) {', 'export function qmdLexQueries(value) {\n    value = globalThis.__workspaceNaturalQuestion(value)?.query ?? value;');
    }
    // Each seam is rewritten only when its family is switched off, so a runtime
    // that no longer has an unrelated seam (e.g. the removed topic-page query) still runs.
    const any = (...families) => families.some(family => off.has(family));
    if (url.endsWith('/adapters/qmd/qmd-query.js')) {
      if (any('expansion')) replace('export function qmdLexQueries(value) {', 'export function qmdLexQueries(value) {\n    if (globalThis.__workspaceOff.has("expansion")) return hasQueryConstraints(value) ? [value] : [tokenize(value).join(" ") || value];');
      if (any('relaxation')) {
        // Runtimes before the 2026-12 follow-up also skipped relaxation for the topic-page-only query.
        const legacy = source.includes('const relaxedQueries = options.dreamsOnly || options.allowRelaxation === false ? []');
        const guard = legacy ? 'options.dreamsOnly || options.allowRelaxation === false' : 'options.allowRelaxation === false';
        replace(`const relaxedQueries = ${guard} ? []`, `const relaxedQueries = ${guard} || globalThis.__workspaceOff.has("relaxation") ? []`);
      }
    }
    if (url.endsWith('/adapters/qmd/qmd-driver.js')) {
      if (any('named')) replace('const namedSubject = !model', 'const namedSubject = !globalThis.__workspaceOff.has("named") && !model');
      // Only older runtimes have the topic-page-only query; on newer ones these arms turn off dreamBoost alone.
      if (any('depthDream', 'dream') && source.includes('if (depth !== "deep" && manifest.dreamCollection')) replace('if (depth !== "deep" && manifest.dreamCollection', 'if (!globalThis.__workspaceOff.has("depthDream") && !globalThis.__workspaceOff.has("dream") && depth !== "deep" && manifest.dreamCollection');
      if (any('title')) replace('candidates.push(...titleDocuments.map(', 'if (!globalThis.__workspaceOff.has("title")) candidates.push(...titleDocuments.map(');
      if (any('diversify')) replace('(interval ? ordered : diversifyResults(ordered, diversityDepth))', '(interval || globalThis.__workspaceOff.has("diversify") ? ordered : diversifyResults(ordered, diversityDepth))');
      if (any('dreamCap')) replace('if (isDreamDocument(options.document) && isSourceFocusedQuery(options.query)) {', 'if (!globalThis.__workspaceOff.has("dreamCap") && isDreamDocument(options.document) && isSourceFocusedQuery(options.query)) {');
      if (any('boosts', 'title', 'depth', 'depthDream', 'dream', ...BOOST_TERMS)) {
        // The metadata and provenance-confidence terms were removed after the 2026-12 follow-up;
        // runtimes from before that still carry them.
        const legacy = source.includes('const finalScore = qmdScore + exactMatchBoost + titleMatchBoost + metadataBoost + temporalRelevance');
        assert.ok(legacy || !any('metadata', 'confidence'), `This runtime has no metadata/confidence score term: ${url}`);
        const term = (family, name) => `__term("${family}", ${name})`;
        const rest = `${term('temporal', 'temporalRelevance')} + ${term('strength', 'memoryStrength')} + (__off.has("title") ? 0 : titleMatchBoost) + (__off.has("depthDream") || __off.has("depth") ? 0 : depthPolicy.boost) + (__off.has("depthDream") || __off.has("dream") ? 0 : dreamBoost)`;
        replace(legacy
          ? 'const finalScore = qmdScore + exactMatchBoost + titleMatchBoost + metadataBoost + temporalRelevance + memoryStrength + provenanceConfidence + depthPolicy.boost + dreamBoost;'
          : 'const finalScore = qmdScore + exactMatchBoost + titleMatchBoost + temporalRelevance + memoryStrength + depthPolicy.boost + dreamBoost;',
        `const __off = globalThis.__workspaceOff, __term = (family, value) => __off.has("boosts") || __off.has(family) ? 0 : value;\n    const finalScore = qmdScore + ${term('exact', 'exactMatchBoost')} + ${legacy ? `${term('metadata', 'metadataBoost')} + ${term('confidence', 'provenanceConfidence')} + ` : ''}${rest};`);
      }
    }
    if (url.endsWith('/adapters/qmd/qmd-driver.js')) {
      if (['ordering-all', 'ordering-all-read-spread'].includes(config.arm)) {
        // Replace production's actual partition, rather than stack a second one.
        replace('const pool = namedSubject ? grouped.slice(0, 40) : [];', 'const pool = namedSubject ? grouped : [];');
        replace('...grouped.slice(40)]', ']');
      }
      replace('candidates.sort((a, b) => b.score - a.score);', 'await globalThis.__workspaceCandidates(candidates, documents, query, Boolean(options.temporal));\n    candidates.sort((a, b) => b.score - a.score);');
      replace('const grouped = groupResultsByFile(ranked, diversityDepth);', 'let grouped = groupResultsByFile(ranked, diversityDepth);\n    grouped = await globalThis.__workspaceRank(grouped, documents, query, Boolean(options.temporal));');
    }
    if (url.endsWith('/app/local-memory/compact.js')) replace('passages.push(passage);', 'if (passage.expansion.available) await globalThis.__workspaceEvidence(passage, await sourceFor(passage.documentId));\n            passages.push(passage);');
    return { ...result, source };
  }});
  globalThis.__workspaceCandidates = async (candidates, documents, query, temporal) => {
    const { normalizeQmdLookupPath } = await fromRuntime('adapters/qmd/qmd-cli.js');
    const canonical = candidate => candidate.file && (documents.get(candidate.file) ?? documents.get(normalizeQmdLookupPath(candidate.file)))?.relativePath;
    const files = rows => [...new Set(rows.map(canonical).filter(Boolean))];
    last = { query, rawCandidateCount: candidates.length, rawFilesBefore: files(candidates) };
    const finish = () => {
      last.rawCandidateCountAfter = candidates.length;
      last.rawFilesAfter = files(candidates);
      last.evictedFiles = last.rawFilesBefore.filter(file => !last.rawFilesAfter.includes(file));
    };
    if (['discovery', 'discovery-identity'].includes(config.arm)) {
      const { hasQueryConstraints } = await fromRuntime('adapters/qmd/qmd-query.js');
      const { isExactTitleMatch } = await fromRuntime('adapters/qmd/qmd-ranking.js');
      const changed = supplementNamedCandidates(candidates, documents, query, {
        constrained: hasQueryConstraints(query), temporal,
        exactNavigation: [...documents.values()].some(document => isExactTitleMatch(query, document)),
        normalizeFile: normalizeQmdLookupPath,
      });
      candidates.splice(0, candidates.length, ...changed.candidates);
      last.discovery = { anchor: changed.anchor, reason: changed.reason, added: changed.added.map(candidate => candidate.file), omittedDocuments: changed.omittedDocuments };
      finish();
      return;
    }
    if (config.arm !== 'neighbors') { finish(); return; }
    // Constraint syntax cannot be rechecked by a source link: conservatively skip.
    const { hasQueryConstraints } = await fromRuntime('adapters/qmd/qmd-query.js');
    const changed = injectNeighbors(candidates, documents, projection, hasQueryConstraints(query));
    candidates.splice(0, candidates.length, ...changed.candidates);
    last.neighbors = changed.added.map(c => c.file);
    finish();
  };
  globalThis.__workspaceRank = async (grouped, documents, query, temporal) => {
    last.pool = grouped.slice(0, 40).map(r => ({ file: r.provenance.file, text: r.snippet, score: r.score }));
    last.fullPool = grouped.slice(0, 40);
    last.groupedCount = grouped.length;
    last.groupedFiles = grouped.map(result => result.provenance.file);
    if (!['rerank', 'identity', 'discovery-identity'].includes(config.arm) || !grouped.length) return grouped;
    const { hasQueryConstraints } = await fromRuntime('adapters/qmd/qmd-query.js');
    const { isExactTitleMatch } = await fromRuntime('adapters/qmd/qmd-ranking.js');
    if (hasQueryConstraints(query) || grouped.some(r => isExactTitleMatch(query, documents.get(r.provenance.file)))) return grouped;
    if (['identity', 'discovery-identity'].includes(config.arm)) return temporal ? grouped : [...prioritizeNamedIdentity(grouped.slice(0, 40), documents, query), ...grouped.slice(40)];
    const start = performance.now();
    if (!llm) {
      const { LlamaCpp } = await import(pathToFileURL(path.join(config.qmdRoot, 'dist/llm.js')));
      llm = new LlamaCpp({ rerankModel: config.rerankModel });
    }
    const pool = grouped.slice(0, 40);
    const result = await llm.rerank(query, pool.map(r => ({ file: r.provenance.file, text: `${r.provenance.metadata?.title ?? ''}\n${r.snippet}\n${(r.passages ?? []).map(p => p.snippet).join('\n')}` })));
    assert.notEqual(result.model, 'fallback', 'Reranker unavailable; no successful rerank can be claimed.');
    last.rerankMs = performance.now() - start;
    events.push({ query, ms: last.rerankMs, candidates: pool.length });
    return [...result.results.map(r => pool[r.index]), ...grouped.slice(40)];
  };
  globalThis.__workspaceEvidence = async (passage, source) => {
    if (config.arm !== 'evidence' || !source.document) return;
    const context = evidenceContext(passage, source.document.content, dependencies);
    if (context.length) passage.context = context; // Atomic with the passage in the real whole-passage packer.
  };
  return {
    async index() {
      if (config.arm !== 'neighbors') return null;
      const start = performance.now();
      const { loadManifest } = await fromRuntime('adapters/qmd/index.js');
      const manifest = await loadManifest(config.root);
      projection = relationshipProjection(manifest.documents, dependencies);
      const content = JSON.stringify({ generation: createHash('sha256').update(JSON.stringify(manifest.documents)).digest('hex'), edges: [...projection] });
      await writeFile(path.join(config.root, '.jumpybrain/experiment-adjacency.json'), content);
      return { ms: performance.now() - start, bytes: Buffer.byteLength(content), edges: [...projection.values()].reduce((n,v) => n + v.length, 0) };
    },
    diagnostics: () => structuredClone(last),
    async dispose() { if (llm) await llm.dispose(); hook.deregister(); await writeFile(path.join(path.dirname(config.indexOutput), 'experiment.json'), JSON.stringify({ events }, null, 2)); },
  };
}
