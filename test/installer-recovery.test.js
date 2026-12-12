import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { installFakeQmd } from './fake-qmd-helper.js';
const repo = new URL('..', import.meta.url).pathname;
async function fixture(t) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'jb-install-recovery-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = path.join(base, 'home'), source = path.join(base, 'source'), root = path.join(home, '.jumpybrain');
  await mkdir(home); await mkdir(path.join(source, 'dist'), { recursive: true });
  await writeFile(path.join(source, 'package.json'), JSON.stringify({ name: 'jumpybrain', version: '0.0.1' }));
  await writeFile(path.join(source, 'dist/cli.js'), `const fs=require('node:fs');const path=require('node:path');const args=process.argv.slice(2);const root=args[args.indexOf('--root')+1];if(args[0]==='init'){fs.mkdirSync(root,{recursive:true});fs.writeFileSync(path.join(root,'jumpybrain.json'),JSON.stringify({canonical:'markdown',memoryDirs:['notes']}));}if(args[0]===process.env.FIXTURE_FAIL)process.exit(1);console.log(JSON.stringify(args[0]==='doctor'?{ok:true}:{retrieval:{status:'complete'},results:[]}));`);
  const { bin } = await installFakeQmd(base); await writeFile(bin, '#!/bin/sh\necho "qmd 2.9.0"\n', { mode: 0o755 });
  const args = [path.join(repo, 'scripts/public-install.mjs'), '--source', source, '--home', home, '--install-root', root, '--skip-build', '--integrations', 'none', '--json'];
  const env = { ...process.env, HOME: home, JUMPYBRAIN_QMD_BIN: bin };
  const run = (extra = [], moreEnv = {}, node = process.execPath) => spawnSync(node, [...args, ...extra], { env: { ...env, ...moreEnv }, encoding: 'utf8' });
  return { base, home, source, root, env, run, bin };
}
test('failed first index is owned and retryable; existing canonical notes survive', async t => {
  const f = await fixture(t);
  const failed = f.run([], { FIXTURE_FAIL: 'index' });
  assert.equal(failed.status, 1, failed.stderr);
  assert.equal(JSON.parse(failed.stdout).state, 'failed');
  const manifest = path.join(f.root, 'install-manifest.json');
  assert.equal(JSON.parse(await readFile(manifest, 'utf8')).state, 'installing');
  const note = path.join(f.root, 'memory/keep.md'); await writeFile(note, '# Keep this\n');
  const retry = f.run(); assert.equal(retry.status, 0, retry.stderr);
  const report = JSON.parse(retry.stdout);
  assert.equal(report.state, 'ready'); assert.equal(report.checks.recall, true);
  assert.equal(await readFile(note, 'utf8'), '# Keep this\n');
  assert.equal(JSON.parse(await readFile(manifest, 'utf8')).state, 'ready');
});

test('a broken replacement fails before publication and preserves the working CLI', async t => {
  const f = await fixture(t);
  assert.equal(f.run().status, 0);
  const installed = path.join(f.root, 'app/dist/cli.js');
  const before = await readFile(installed, 'utf8');
  await writeFile(path.join(f.source, 'dist/cli.js'), 'process.exit(7);');
  const failed = f.run();
  assert.equal(failed.status, 1);
  assert.equal(await readFile(installed, 'utf8'), before);
  assert.equal(JSON.parse(await readFile(path.join(f.root, 'install-manifest.json'), 'utf8')).state, 'ready');
});


test('uninstall removes owned private engines unless the installed app still depends on them', async t => {
  for (const dependent of [false, true]) {
    const f = await fixture(t);
    assert.equal(f.run().status, 0);
    const engines = path.join(f.root, 'engines');
    await mkdir(engines);
    await writeFile(path.join(engines, 'owner.json'), JSON.stringify({installer:'jumpybrain-installer',schemaVersion:1}));
    if (dependent) {
      const resources = path.join(f.home, 'Applications/jumpyBrain.app/Contents/Resources/native/jumpyBrain Host.app/Contents/Resources');
      await mkdir(resources, { recursive: true });
      await writeFile(path.join(resources, 'Configuration.json'), JSON.stringify({qmd:path.join(engines, 'qmd/bin/qmd')}));
    }
    const result = spawnSync(process.execPath, [path.join(repo, 'scripts/public-uninstall.mjs'), '--home', f.home], {env:f.env,encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(engines), dependent);
    assert.ok(existsSync(path.join(f.root, 'memory')));
  }
});
