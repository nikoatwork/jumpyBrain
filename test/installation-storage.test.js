import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { softwareStorage } from '../scripts/installation-storage.mjs';

const repo = new URL('..', import.meta.url).pathname;
test('shared Python policy covers repeated and adversarial installation cycles', () => {
  const result = spawnSync('python3', ['-B', path.join(repo, 'integrations/electron/test_installation_retention.py')], { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
test('twenty real CLI-only source replacements plateau and the retained CLI still executes', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'jb-software-cycles-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = path.join(home, '.jumpybrain'), source = path.join(home, 'source');
  await mkdir(path.join(source, 'dist/adapters/backend-host'), { recursive: true });
  await writeFile(path.join(source, 'package.json'), '{"name":"jumpybrain","version":"0.3.19"}');
  await writeFile(path.join(source, 'dist/cli.js'), 'console.log("0.3.19")');
  await writeFile(path.join(source, 'dist/adapters/backend-host/runtime-pins.js'), 'export const BUNDLE_PIN_PROTOCOL=1;');
  const memory = path.join(root, 'memory'); await mkdir(memory, { recursive: true });
  await writeFile(path.join(memory, 'keep.md'), 'canonical data\n');
  const sizes = [];
  for (let i = 0; i < 20; i++) {
    const result = spawnSync(process.execPath, [path.join(repo, 'scripts/public-install.mjs'), '--home', home, '--source', source,
      '--remote-only', '--skip-build', '--integrations', 'none', '--json'], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).checks.cli, true);
    const containers = (await readdir(root)).filter(n => n.startsWith('app.previous-'));
    assert.equal(containers.length, i === 0 ? 0 : 1, result.stderr);
    sizes.push(JSON.parse(result.stdout).storage.ownedLogicalBytes);
  }
  assert.ok(Math.max(...sizes.slice(2)) - Math.min(...sizes.slice(2)) < 100, JSON.stringify(sizes));
  const preview = softwareStorage('preview', { root, home });
  const rollback = preview.rollbackDetails.cli.paths[0];
  const executable = spawnSync(process.execPath, [path.join(rollback, 'app/dist/cli.js'), '--version'], { encoding: 'utf8' });
  assert.equal(executable.status, 0, executable.stderr); assert.equal(executable.stdout.trim(), '0.3.19');
  assert.equal(await readFile(path.join(memory, 'keep.md'), 'utf8'), 'canonical data\n');
  assert.equal(await readFile(path.join(root, 'app/package.json'), 'utf8'), await readFile(path.join(source, 'package.json'), 'utf8'));
  console.log(JSON.stringify({ sourceCLICycles: 20, retainedGenerations: 1, logicalBytes: sizes.at(-1) }));
});
