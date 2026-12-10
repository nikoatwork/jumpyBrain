#!/usr/bin/env node
// Applies the frozen conditions in TOPIC-PAGE-EXPERIMENT.md. Usage:
//   node compare-simplify.mjs topic <control-run> <candidate-run> [out.json]
//   node compare-simplify.mjs cap <control-run> <cap-run> [out.json]
//   node compare-simplify.mjs boost <control-run> <arm-run>... [--out out.json]
// --allow-hook-change accepts runs whose only differing input is experiment-hooks.mjs, and only when
// every run used the `baseline` arm (which rewrites no seam). Used to re-run a final build after the
// hook file learned the new score line; the difference is recorded in the output.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [kind, ...rest] = process.argv.slice(2);
assert.ok(['topic', 'cap', 'boost'].includes(kind), 'Kind must be topic, cap or boost.');
const allowHookIndex = rest.indexOf('--allow-hook-change');
const allowHookChange = allowHookIndex >= 0 && Boolean(rest.splice(allowHookIndex, 1));
const HOOKS = 'evals/workspace-retrieval/experiment-hooks.mjs';
const outIndex = rest.indexOf('--out');
const out = outIndex >= 0 ? rest.splice(outIndex, 2)[1] : kind !== 'boost' && rest.length > 2 ? rest.pop() : undefined;
const [controlDir, ...armDirs] = rest;
assert.ok(controlDir && armDirs.length, 'A control run and at least one arm run are required.');

async function load(dir) {
  const freeze = JSON.parse(await readFile(path.join(dir, 'FREEZE.json'), 'utf8'));
  const scores = JSON.parse(await readFile(path.join(dir, 'lexical-1/scores.json'), 'utf8'));
  const rows = new Map();
  for (const record of scores.records) {
    const packet = JSON.parse(await readFile(path.join(dir, 'lexical-1/packets', `${record.id}.json`), 'utf8'));
    rows.set(record.id, { ...record, searchFiles: [...new Set(packet.search.results.map(r => r.provenance.file))].slice(0, 10) });
  }
  return { dir, freeze, overall: scores.overall, rows };
}

const rubric = new Map();
// Scoring-only gold for every suite this comparison can read; later files add fresh cases.
for (const file of ['gold', 'augmentation', 'confirmation', 'confirmation-extra', 'discovery-confirmation', 'boundary-confirmation', 'topic-pages']) {
  for (const row of JSON.parse(await readFile(path.join(here, file === 'gold' ? 'gold/rubric.json' : `${file}/rubric.json`), 'utf8'))) rubric.set(row.id, row);
}
const complete = row => row.final.every(unit => unit.covered);
const lostUnits = (before, after) => before.final.filter(unit => unit.covered && !after.final.find(u => u.label === unit.label)?.covered).map(unit => unit.label);
const droppedFiles = (before, after, relevant) => relevant.filter(file => before.searchFiles.includes(file) && !after.searchFiles.includes(file));

function diff(control, arm) {
  if (arm.freeze.inputDigest !== control.freeze.inputDigest) {
    const before = new Map(control.freeze.inputs.map(f => [f.path, f.sha256]));
    const after = new Map(arm.freeze.inputs.map(f => [f.path, f.sha256]));
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(file => before.get(file) !== after.get(file));
    assert.ok(allowHookChange && changed.length === 1 && changed[0] === HOOKS && control.freeze.arm === 'baseline' && arm.freeze.arm === 'baseline',
      `Runs used different inputs: ${changed.join(', ')}`);
    inputExceptions.push({ control: control.dir, arm: arm.dir, changed });
  }
  assert.deepEqual(arm.freeze.qmd, control.freeze.qmd, 'Runs used different QMD engines.');
  assert.equal(arm.rows.size, control.rows.size);
  return [...control.rows.values()].map(before => {
    const after = arm.rows.get(before.id);
    assert.ok(after, `Missing case ${before.id}`);
    const gold = rubric.get(before.id);
    const relevant = gold?.relevant ?? [];
    return { id: before.id, journey: before.journey, protected: before.protected, route: gold?.route ?? null,
      completeBefore: complete(before), completeAfter: complete(after), lostUnits: lostUnits(before, after),
      gainedUnits: lostUnits(after, before), rankBefore: before.search.rank, rankAfter: after.search.rank,
      droppedRequiredFiles: droppedFiles(before, after, relevant),
      searchChanged: JSON.stringify(before.searchFiles) !== JSON.stringify(after.searchFiles),
      recallChanged: JSON.stringify(before.recallFiles) !== JSON.stringify(after.recallFiles),
      unitsChanged: JSON.stringify(before.final) !== JSON.stringify(after.final),
      searchBefore: before.searchFiles, searchAfter: after.searchFiles };
  });
}

function requiredFileDrops(control, arm, ids) {
  // Required files for control cases come from the run's own scoring records.
  return ids.flatMap(id => {
    const before = control.rows.get(id), after = arm.rows.get(id);
    const relevant = rubric.get(id)?.relevant ?? [];
    const dropped = relevant.filter(file => before.searchFiles.includes(file) && !after.searchFiles.includes(file));
    return dropped.length ? [{ id, dropped }] : [];
  });
}

const summary = (control, arm, rows) => ({
  arm: arm.freeze.arm, runtime: arm.freeze.runtimeRoot, productDigest: arm.freeze.productDigest,
  complete: { control: control.overall.finalAllRequiredSpans, arm: arm.overall.finalAllRequiredSpans },
  mrr10: { control: control.overall.searchMRR10, arm: arm.overall.searchMRR10, delta: arm.overall.searchMRR10 - control.overall.searchMRR10 },
  hit5: { control: control.overall.searchSuccess5, arm: arm.overall.searchSuccess5 },
  tokens: { control: control.overall.interactionTokens, arm: arm.overall.interactionTokens },
  searchMsP50: { control: control.overall.searchMs.p50, arm: arm.overall.searchMs.p50 },
  recallMsP50: { control: control.overall.recallMs.p50, arm: arm.overall.recallMs.p50 },
  improved: rows.filter(r => !r.completeBefore && r.completeAfter).map(r => r.id),
  regressed: rows.filter(r => r.completeBefore && !r.completeAfter).map(r => r.id),
  lostUnits: rows.filter(r => r.lostUnits.length).map(r => ({ id: r.id, journey: r.journey, labels: r.lostUnits })),
  gainedUnits: rows.filter(r => r.gainedUnits.length).map(r => ({ id: r.id, labels: r.gainedUnits })),
  searchChanged: rows.filter(r => r.searchChanged).length, recallChanged: rows.filter(r => r.recallChanged).length,
});

const inputExceptions = [];
const control = await load(controlDir);
const results = [];
for (const dir of armDirs) {
  const arm = await load(dir);
  const rows = diff(control, arm);
  const base = summary(control, arm, rows);
  if (kind === 'topic') {
    const topic = rows.filter(r => r.route === 'topic-page');
    const dated = rows.filter(r => r.route === 'dated-evidence' || r.journey === 'historical');
    const conditions = {
      topicPagesKept: topic.every(r => !r.lostUnits.length && !r.droppedRequiredFiles.length),
      datedEvidenceKept: dated.every(r => !r.lostUnits.length) && !requiredFileDrops(control, arm, dated.map(r => r.id)).length,
      noCompleteLost: !base.regressed.length,
    };
    results.push({ ...base, topicCases: topic.map(r => ({ id: r.id, completeBefore: r.completeBefore, completeAfter: r.completeAfter, rankBefore: r.rankBefore, rankAfter: r.rankAfter, lostUnits: r.lostUnits, dropped: r.droppedRequiredFiles })),
      datedCases: dated.length, datedFileDrops: requiredFileDrops(control, arm, dated.map(r => r.id)), conditions, pass: Object.values(conditions).every(Boolean) });
  } else if (kind === 'cap') {
    const changed = rows.filter(r => r.searchChanged || r.recallChanged || r.unitsChanged).map(r => ({ id: r.id, search: r.searchChanged, recall: r.recallChanged, units: r.unitsChanged }));
    results.push({ ...base, changed, capDoesNothing: changed.length === 0 });
  } else {
    const guarded = rows.filter(r => r.journey === 'historical' || r.protected);
    const conditions = {
      noCompleteLost: !base.regressed.length,
      noHistoricalOrProtectedUnitLost: guarded.every(r => !r.lostUnits.length),
      mrrWithinTolerance: base.mrr10.delta >= -0.01,
    };
    results.push({ ...base, conditions, removalCandidate: Object.values(conditions).every(Boolean) });
  }
}
const report = { kind, control: { dir: control.dir, arm: control.freeze.arm, runtime: control.freeze.runtimeRoot, productDigest: control.freeze.productDigest }, inputExceptions, results };
if (out) await writeFile(out, JSON.stringify(report, null, 2) + '\n');
for (const result of results) {
  const { lostUnits, gainedUnits, ...brief } = result;
  console.log(JSON.stringify({ ...brief, lostUnits: lostUnits.length, gainedUnits: gainedUnits.length }));
}
