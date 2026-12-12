import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { agentInstructions } from '../dist/cli/instructions.js';
import { parseArgs } from '../dist/cli/args.js';
import { commandUsage } from '../dist/cli/usage.js';

const topics = ['recall', 'expand', 'write', 'maintenance', 'feedback', 'board', 'setup'];
test('short CLI and installed skill entry points discover every operation topic and retain prerequisites', async () => {
  const skill = await readFile(new URL('../skills/jumpybrain-memory/SKILL.md', import.meta.url), 'utf8');
  const initial = agentInstructions();
  assert.ok(Buffer.byteLength(initial) < 4000);
  assert.ok(Buffer.byteLength(skill) < 5500);
  for (const text of [initial, skill]) {
    for (const topic of topics) assert.match(text, new RegExp(topic));
  }
  for (const topic of topics) {
    const text = agentInstructions(topic);
    for (const paragraph of text.split('\n\n').slice(1)) assert.ok(agentInstructions('all').includes(paragraph));
    for (const command of ['instructions', 'agent-hint']) {
      const result = spawnSync(process.execPath, ['dist/cli.js', command, '--topic', topic], {
        encoding: 'utf8', env: { ...process.env, HOME: '/nonexistent-instructions-home', JUMPYBRAIN_CLI_CONFIG: '', JUMPYBRAIN_API_KEY: '', JUMPYBRAIN_REMOTE_URL: 'https://must-not-contact.invalid' }, timeout: 5000,
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, text + '\n');
    }
  }
  assert.doesNotMatch(agentInstructions('all'), /\n\n\n|undefined/, 'every rule index holds a rule');
});

test('topic and preview flags are discoverable, strict and help stays side-effect free', () => {
  assert.match(commandUsage(['instructions']), /--topic.*all/);
  assert.match(commandUsage(['process']), /--preview/);
  assert.match(commandUsage(['run', 'memory:process']), /--preview/);
  for (const command of ['instructions', 'agent-hint']) for (const flags of [['--topic'], ['--topic', '--json'], ['--topic', 'recall', '--topic', 'write'], ['--topc', 'write'], ['surprise']]) assert.throws(() => parseArgs([command, ...flags]), /requires a value|repeated|Unknown|Unexpected/);
  assert.throws(() => agentInstructions('typo'), /Unknown instructions topic/);
});
