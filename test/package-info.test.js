import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

test('running runtime retains its version after package replacement; new runtime sees replacement', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'jumpybrain-build-identity-'));
  try {
    const modulePath = path.join(root, 'dist/adapters/package-info/index.js');
    await mkdir(path.dirname(modulePath), { recursive: true });
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', version: '0.0.1' }));
    await copyFile(new URL('../dist/adapters/package-info/index.js', import.meta.url), modulePath);
    const first = await import(pathToFileURL(modulePath).href);
    assert.equal(await first.packageVersion(), '0.0.1');
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', version: '0.0.2' }));
    assert.equal(await first.packageVersion(), '0.0.1');
    const replacement = await import(pathToFileURL(modulePath).href + '?replacement');
    assert.equal(await replacement.packageVersion(), '0.0.2');
    assert.equal(await first.packageVersion(), '0.0.1');
  } finally { await rm(root, { recursive: true, force: true }); }
});
