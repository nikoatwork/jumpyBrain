// Disposable legacy managed-install migration checks. A deterministic fake release
// replaces GitHub; fake runtimes model old/new readiness contracts. No real home.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { installFakeQmd } from './fake-qmd-helper.js';
import { durableNode } from '../scripts/install-support.mjs';

const repo = new URL('..', import.meta.url).pathname;
const shapes = JSON.parse(await readFile(path.join(repo, 'test/fixtures/legacy-installs/manifests.json'), 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const RELEASE = '0.4.0';
// Modern fake CLI; env switches model a crash, an older result schema and an unready brain.
const modernCli = `const fs=require('node:fs');const path=require('node:path');const args=process.argv.slice(2);const root=args[args.indexOf('--root')+1];
if(args[0]==='--version'){console.log('${RELEASE}');process.exit(0);}
if(args[0]==='init'){fs.mkdirSync(root,{recursive:true});fs.writeFileSync(path.join(root,'jumpybrain.json'),JSON.stringify({canonical:'markdown',memoryDirs:['notes']}));process.exit(0);}
if(args[0]===process.env.FIXTURE_FAIL)process.exit(1);
if(process.env.FIXTURE_FAIL_PUBLISHED&&args[0]==='doctor'&&__dirname.endsWith(path.join('app','dist')))process.exit(1);
const marker=process.env.FIXTURE_INDEX_MARKER;if(marker&&args[0]==='index')process.exit(9);if(marker&&args[0]==='recall'&&!args.includes('--read-only'))fs.writeFileSync(marker,'');
if(marker&&!fs.existsSync(marker)){if(args[0]==='doctor'){console.log(JSON.stringify({ok:true,memoryRoot:{ok:true,readiness:{freshness:'missing'}}}));process.exit(0);}if(args.includes('--read-only')){console.error('read-only index missing');process.exit(1);}}
if(process.env.FIXTURE_OLD_SCHEMA){console.log(JSON.stringify({cli:{ok:true},results:[]}));process.exit(0);}
if(process.env.FIXTURE_NOT_READY&&args[0]==='doctor'){console.log(JSON.stringify({ok:false,cli:{ok:true},qmd:{ok:false},memoryRoot:{ok:true}}));process.exit(1);}
console.log(JSON.stringify(args[0]==='doctor'?{ok:true}:{retrieval:{status:'complete'},results:[]}));`;
const legacyCli = `console.log(JSON.stringify({legacy:true}));`;

function tarGz(entries) {
  const parts = [];
  for (const [name, data] of entries) {
    const body = Buffer.from(data), h = Buffer.alloc(512);
    h.write(`package/${name}`); h.write('0000644\0', 100); h.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    h.fill(32, 148, 156); h.write('0', 156); h.write('ustar\0', 257);
    h.write(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    parts.push(h, body, Buffer.alloc((512 - body.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
}

async function tree(dir) {
  const out = {};
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(file);
      else out[path.relative(dir, file)] = entry.isSymbolicLink() ? 'link' : sha(await readFile(file));
    }
  }
  await walk(dir);
  return out;
}

async function legacyFixture(t, shape = 'legacy-unconfigured', { config = false, integration = false } = {}) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'jb-legacy-migration-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = path.join(base, 'home'), root = path.join(home, '.jumpybrain'), memory = path.join(home, 'brain');
  const app = path.join(root, 'app'), cliPath = path.join(root, 'bin/jumpybrain'), manifestPath = path.join(root, 'install-manifest.json');
  await mkdir(path.join(app, 'dist'), { recursive: true }); await mkdir(path.dirname(cliPath), { recursive: true });
  await writeFile(path.join(app, 'package.json'), JSON.stringify({ name: 'jumpybrain', version: shapes[shape].installedVersion }));
  await writeFile(path.join(app, 'dist/cli.js'), legacyCli);
  // The v0.3.1 shim form (config export, JSON-quoted target); July installs had no config export.
  const target = JSON.stringify(path.join(app, 'dist/cli.js'));
  await writeFile(cliPath, shape === 'legacy-unconfigured' ? `#!/usr/bin/env sh\nexec node ${target} "$@"\n`
    : `#!/usr/bin/env sh\nif [ -z "\${JUMPYBRAIN_CLI_CONFIG+x}" ]; then\n  export JUMPYBRAIN_CLI_CONFIG='${path.join(root, 'cli-config.json')}'\nfi\nexec node ${target} "$@"\n`, { mode: 0o755 });
  await mkdir(path.join(memory, 'notes'), { recursive: true });
  await writeFile(path.join(memory, 'jumpybrain.json'), JSON.stringify({ canonical: 'markdown', memoryDirs: ['notes'] }));
  await writeFile(path.join(memory, 'notes/keep.md'), '# Keep\n\nCanonical bytes stay exactly as written.\n');
  const manifest = JSON.parse(JSON.stringify(shapes[shape]).replaceAll('${installRoot}', root).replaceAll('${memoryRoot}', memory));
  const skill = path.join(home, '.agents/skills/jumpybrain-memory/SKILL.md');
  if (integration) {
    await mkdir(path.dirname(skill), { recursive: true }); await writeFile(skill, '# My customized memory skill\n');
    manifest.integrations = [{ kind: 'codex', path: skill }]; manifest.files.push(skill);
  }
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  if (config) await writeFile(path.join(root, 'cli-config.json'), JSON.stringify({ schemaVersion: 1, remoteTargets: [{ origin: 'https://memory.example.com', access: 'read-only' }] }));
  // Deterministic verified release served through a fetch preload.
  const archive = path.join(base, `jumpybrain-${RELEASE}.tgz`);
  const lock = JSON.stringify({ name: 'jumpybrain', version: RELEASE, lockfileVersion: 3, requires: true, packages: { '': { name: 'jumpybrain', version: RELEASE } } });
  const bytes = tarGz([['package.json', JSON.stringify({ name: 'jumpybrain', version: RELEASE })], ['dist/cli.js', modernCli], ['dist/runtime-package-lock.json', lock],
    ['skills/jumpybrain-memory/SKILL.md', '# Memory\n__JUMPYBRAIN_CLI__\n']]);
  await writeFile(archive, bytes);
  const url = `https://github.com/nikoatwork/jumpyBrain/releases/download/v${RELEASE}/jumpybrain-${RELEASE}.tgz`;
  const release = [{ id: 1, tag_name: `v${RELEASE}`, published_at: '2026-11-14T00:00:00Z', prerelease: true, assets: [{ id: 2, name: `jumpybrain-${RELEASE}.tgz`, state: 'uploaded', digest: `sha256:${sha(bytes)}`, size: bytes.length, browser_download_url: url }] }];
  const preload = path.join(base, 'release-fixture.mjs');
  await writeFile(preload, `import {readFile} from 'node:fs/promises';const original=globalThis.fetch;globalThis.fetch=async(u,o)=>{if(String(u).startsWith('https://api.github.com/repos/nikoatwork/jumpyBrain/releases?'))return new Response(${JSON.stringify(JSON.stringify(release))});if(String(u)===${JSON.stringify(url)})return new Response(await readFile(${JSON.stringify(archive)}));throw new Error('unexpected network '+u);};`);
  const { bin } = await installFakeQmd(base); await writeFile(bin, '#!/bin/sh\necho "qmd 2.9.0"\n', { mode: 0o755 });
  const env = { ...process.env, HOME: home, JUMPYBRAIN_QMD_BIN: bin, NODE_OPTIONS: `--import=${preload}` };
  delete env.JUMPYBRAIN_INSTALL_SOURCE; delete env.JUMPYBRAIN_INSTALL_REF;
  const run = (extra = [], moreEnv = {}) => {
    const result = spawnSync(process.execPath, [path.join(repo, 'scripts/public-install.mjs'), '--home', home, '--json', ...extra], { env: { ...env, ...moreEnv }, encoding: 'utf8' });
    let report; try { report = JSON.parse(result.stdout); } catch { report = null; }
    return { ...result, report };
  };
  return { base, home, root, memory, app, cliPath, manifestPath, skill, bin, env, run };
}

test('explicit release migration replaces legacy software, keeps notes/config/integrations and records coherent release metadata', async t => {
  for (const shape of ['legacy-unconfigured', 'legacy-configured']) {
    const f = await legacyFixture(t, shape, { config: true, integration: true });
    const notes = await tree(f.memory), config = await readFile(path.join(f.root, 'cli-config.json')), oldManifest = await readFile(f.manifestPath);
    const migrated = f.run(['--source', 'release']);
    assert.equal(migrated.status, 0, migrated.stderr);
    const report = migrated.report;
    assert.equal(report.state, 'ready'); assert.equal(report.checks.doctor, true); assert.equal(report.checks.recall, true);
    assert.equal(report.compatibility.action, 'migrate-to-release'); assert.equal(report.compatibility.manifestShape, shape);
    assert.equal(report.compatibility.candidateVersion, RELEASE); assert.equal(report.policyChange.from.kind, 'default-branch');
    assert.equal(report.engineSource, 'explicit');
    const manifest = JSON.parse(await readFile(f.manifestPath, 'utf8'));
    assert.equal(manifest.distribution, 'release'); assert.equal(manifest.ref, null); assert.equal(manifest.release.version, RELEASE);
    assert.equal(manifest.installedVersion, RELEASE); assert.equal(manifest.state, 'ready'); assert.equal(manifest.memoryRoot, f.memory);
    assert.equal(typeof manifest.qmd, 'string'); assert.equal(manifest.node, durableNode(process.execPath));
    // A pre-existing config is used but only becomes owned if an earlier manifest recorded it.
    assert.equal(manifest.cliConfigPath, shape === 'legacy-configured' ? path.join(f.root, 'cli-config.json') : undefined);
    assert.deepEqual(await tree(f.memory), notes);
    assert.deepEqual(await readFile(path.join(f.root, 'cli-config.json')), config);
    assert.equal(await readFile(f.skill, 'utf8'), '# My customized memory skill\n');
    assert.equal(manifest.integrationHashes[f.skill], undefined);
    // The previous runtime and manifest are retained for recovery.
    const previous = (await readdir(f.root)).filter(name => name.startsWith('app.previous-'));
    assert.equal(previous.length, 1);
    assert.equal(JSON.parse(await readFile(path.join(f.root, previous[0], 'app/package.json'), 'utf8')).version, shapes[shape].installedVersion);
    assert.deepEqual(await readFile(path.join(f.root, previous[0], 'install-manifest.json')), oldManifest);
    // Ordinary reruns now keep the release policy.
    const rerun = f.run();
    assert.equal(rerun.status, 0, rerun.stderr); assert.equal(rerun.report.policyChange, undefined); assert.equal(rerun.report.source, 'release');
    if (shape === 'legacy-unconfigured') {
      const removed = spawnSync(process.execPath, [path.join(repo, 'scripts/public-uninstall.mjs'), '--home', f.home], { env: f.env, encoding: 'utf8' });
      assert.equal(removed.status, 0, removed.stderr);
      assert.deepEqual(await readFile(path.join(f.root, 'cli-config.json')), config);
      assert.equal(await readFile(f.skill, 'utf8'), '# My customized memory skill\n');
      assert.deepEqual(await tree(f.memory), notes); assert.equal(existsSync(f.app), false);
    }
  }
});

test('failed candidate verification leaves the legacy predecessor; retry completes once', async t => {
  const f = await legacyFixture(t, 'legacy-configured');
  const before = await tree(f.root), notes = await tree(f.memory);
  const cases = [
    [{ FIXTURE_FAIL: 'doctor' }, 'no_result', /could not complete doctor .*Nothing was replaced/],
    [{ FIXTURE_OLD_SCHEMA: '1' }, 'incompatible_output', /version incompatibility, not a search failure/],
    [{ FIXTURE_NOT_READY: '1' }, 'not_ready', /reported doctor not ready \(qmd\)/],
  ];
  for (const [env, outcome, message] of cases) {
    const failed = f.run(['--source', 'release'], env);
    assert.equal(failed.status, 1);
    assert.equal(failed.report.failure.outcome, outcome); assert.equal(failed.report.failure.runtime, 'candidate');
    assert.equal(failed.report.failure.version, RELEASE); assert.equal(failed.report.failure.changed, false);
    assert.equal(failed.report.checks.doctor, false); assert.match(failed.report.error, message);
    const after = await tree(f.root);
    assert.deepEqual(Object.keys(after).filter(key => !(key in before)), []);
    for (const [key, digest] of Object.entries(before)) assert.equal(after[key], digest, key);
    assert.deepEqual(await tree(f.memory), notes);
  }
  // Failure after publication: the new runtime is live, the old manifest and runtime remain recoverable.
  const oldManifest = await readFile(f.manifestPath);
  const published = f.run(['--source', 'release'], { FIXTURE_FAIL_PUBLISHED: '1' });
  assert.equal(published.status, 1);
  assert.equal(published.report.failure.runtime, 'installed'); assert.equal(published.report.failure.changed, true);
  assert.match(published.report.error, /previous runtime is retained for recovery/);
  assert.deepEqual(await readFile(f.manifestPath), oldManifest);
  assert.equal(JSON.parse(await readFile(path.join(f.app, 'package.json'), 'utf8')).version, RELEASE);
  const retained = async () => { const versions = [];
    for (const name of (await readdir(f.root)).filter(item => item.startsWith('app.previous-'))) versions.push(JSON.parse(await readFile(path.join(f.root, name, 'app/package.json'), 'utf8')).version);
    return versions; };
  assert.deepEqual(await retained(), ['0.3.1']);
  // Retrying the same command recognizes its own current-form shim and completes once.
  const retry = f.run(['--source', 'release']);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(JSON.parse(await readFile(f.manifestPath, 'utf8')).distribution, 'release');
  assert.ok((await retained()).includes('0.3.1'));
  assert.deepEqual(await tree(f.memory), notes);
});
