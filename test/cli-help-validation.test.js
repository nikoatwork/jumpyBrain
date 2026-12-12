import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../dist/cli/args.js';
import { commandUsage, helpForArgv, usage } from '../dist/cli/usage.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

test('every command, namespace operation and recipe answers early help under negative side-effect sentinels', () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'jumpy-help-'));
  try {
    const result = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('./fixtures/cli-help-sentinels.mjs', import.meta.url))], {
      cwd: scratch, encoding: 'utf8', timeout: 20_000,
      env: { ...process.env, HOME: scratch, JUMPYBRAIN_API_KEY: '', JUMPYBRAIN_CLI_CONFIG: path.join(scratch, 'unreadable') },
    }));
    assert.ok(result.cases > 250);
    assert.deepEqual(result.sideEffects, []);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('help and --help print one short overview naming every top-level command', () => {
  const help = spawnSync(process.execPath, [cli, 'help'], { encoding: 'utf8' }).stdout;
  assert.equal(spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' }).stdout, help);
  for (const name of ["recall", "search", "expand", "show", "remember", "update", "delete", "wrapup", "init", "status", "index", "tree", "process", "dream", "doctor", "serve", "backend", "access", "collaborate", "board", "extensions", "migrate", "identity", "feedback", "instructions", "run", "version"]) {
    assert.match(help, new RegExp(`\\b${name}\\b`));
  }
  assert.match(help, /jumpybrain <command> --help/);
});

test('root help stays short; command help keeps flags, update modes and recipe targeting useful', () => {
  assert.ok(usage().split('\n').length <= 15);
  assert.match(commandUsage(['recall']), /--compact.*--max-bytes/u);
  assert.match(commandUsage(['recall']), /--reference-date/u);
  assert.match(commandUsage(['update']), /--dry-run/u);
  assert.match(commandUsage(['update']), /--if-match/u);
  assert.match(commandUsage(['run', 'memory:update']), /jumpybrain run memory:update/u);
  assert.match(commandUsage(['board', 'add']), /--page.*--column.*--if-match/u);
  assert.match(commandUsage(['extensions', 'check']), /disposable/u);
  assert.equal(helpForArgv(['update', '--bad', '--help']), commandUsage(['update']));
  assert.equal(helpForArgv(['remember', '--title', '--help']), commandUsage(['remember']));
  assert.equal(helpForArgv(['update', '--message=--help']), undefined);
});

test('strict token parsing preserves deliberate repeatable flags, equals values, aliases and apply authorization', () => {
  assert.deepEqual(parseArgs(['recall', '--query=hello', '--root=/fixture', '--limit=3']), { _: ['recall'], query: 'hello', root: '/fixture', limit: '3' });
  assert.deepEqual(parseArgs(['tree', '--showFiles', '--remote-url', 'https://memory.invalid']), { _: ['tree'], showFiles: true, 'remote-url': 'https://memory.invalid' });
  assert.deepEqual(parseArgs(['wrapup', '--tag', 'one', '--tag=two']).tag, ['one', 'two']);
  assert.deepEqual(parseArgs(['serve', '--api-key', 'one', '--api-key=two'])['api-key'], ['one', 'two']);
  for (const spelling of [[], ['true'], ['false']]) {
    const parsed = parseArgs(['process', '--apply', ...spelling]);
    assert.equal(parsed.apply, spelling[0] ?? true);
  }
  assert.equal(parseArgs(['run', 'memory:process', '--apply=false']).apply, 'false');
  assert.equal(parseArgs(['remember', '--dream=false']).dream, 'false');
  assert.deepEqual(parseArgs(['--root', '/fixture', 'recall', '--query', 'hello']), { _: ['recall'], root: '/fixture', query: 'hello' });
  assert.match(commandUsage(['run', 'memory:update']), /^Usage:.*--id <mem_id>/u);
  assert.doesNotMatch(commandUsage(['run', 'memory:update']), /--dry-run/u);
});
