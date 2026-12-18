// Real Chromium shell and server with a disposable brain: merging pages that share a title.
// Covers the shared-title reference (Cancel, then Merge) and renaming to an existing title
// (Cancel, then Merge). Run after npm run build. Never touches an installed app or personal memory.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { initializeMemoryRoot } from '../dist/runtime/index.js';
import { startJumpyBrainHttpServer } from '../dist/server/index.js';
import { launchPlaywrightChromium } from './playwright-runtime.mjs';
import { appendEditorText } from './editor-smoke-helpers.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'jumpybrain-page-merge-'));
const key = 'disposable-page-merge-key';
const id = (n) => `mem_80000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const exists = (file) => readFile(path.join(root, file), 'utf8').then(() => true, () => false);
async function seed(file, fields, body) {
  const header = Object.entries(fields).map(([name, value]) => `${name}: ${JSON.stringify(value)}`).join('\n');
  await writeFile(path.join(root, file), `---\n${header}\n---\n${body}`);
}
async function trashed() {
  const base = path.join(root, '.trash/merged-pages');
  const out = [];
  for (const stamp of await readdir(base).catch(() => [])) {
    for (const entry of await readdir(path.join(base, stamp), { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) out.push(path.relative(path.join(base, stamp), path.join(entry.parentPath ?? entry.path, entry.name)));
    }
  }
  return out;
}
let server, browser;
try {
  await initializeMemoryRoot(root);
  await seed('pages/entrepreneur.md', { id: id(1), title: 'Entrepreneur', type: 'page', created_at: '2026-01-01' }, 'Oldest entrepreneur text.\n');
  await seed('notes/entrepreneur-2.md', { id: id(2), title: 'entrepreneur', type: 'note', created_at: '2026-03-01', tags: ['people'] }, 'Second entrepreneur text.\n');
  await seed('notes/journal.md', { id: id(3), title: 'Journal', type: 'note', created_at: '2026-02-01' }, 'Met an [[entrepreneur]] today.\n');
  await seed('pages/roadmap.md', { id: id(4), title: 'Roadmap', type: 'page', created_at: '2026-01-05' }, 'Roadmap text.\n');
  await seed('notes/plans.md', { id: id(5), title: 'Plans', type: 'note', created_at: '2026-04-01' }, 'Plans text.\n');
  server = await startJumpyBrainHttpServer({ root, apiKeys: [key], port: 0, autoIndex: false });
  browser = await launchPlaywrightChromium({});
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const dialog = page.locator('#page-merge');
  const toasts = () => page.locator('body').innerText();
  const open = async (note) => {
    await page.goto(`${server.url}/?note=${note}#apiKey=${key}`);
    await page.locator('#note-name').waitFor({ state: 'visible' });
    await page.waitForFunction(() => state.editor?.collaboration?.state.status === 'saved');
  };

  console.log('step: shared-title reference, Cancel');
  await open(id(3));
  const reference = page.locator('#note-editor [data-page-reference]').filter({ hasText: 'entrepreneur' });
  await reference.click();
  await dialog.waitFor({ state: 'visible' });
  assert.match(await dialog.innerText(), /Merge pages named “entrepreneur”\?/);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByText('Pages were not merged. Your draft is retained.').waitFor();
  assert.doesNotMatch(await toasts(), /Save failed or navigation is busy/);
  assert.equal(new URL(page.url()).searchParams.get('note'), id(3), 'Cancel stays on the current note');
  assert.ok(await exists('notes/entrepreneur-2.md'), 'Cancel merges nothing');
  assert.deepEqual(await trashed(), []);

  console.log('step: typing a shared-title reference saves and leaves the note freely');
  await appendEditorText(page, ' Also [[Entrepreneur]].');
  await page.getByTestId('graph-note-save-state').filter({ hasText: 'Saved' }).waitFor();
  assert.match(await readFile(path.join(root, 'notes/journal.md'), 'utf8'), /Also \[\[Entrepreneur\]\]/);
  await open(id(3));

  console.log('step: shared-title reference, Merge');
  await page.locator('#note-editor [data-page-reference]').filter({ hasText: 'entrepreneur' }).first().click();
  await dialog.waitFor({ state: 'visible' });
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get('note') === id(1));
  await dialog.waitFor({ state: 'hidden' });
  await page.getByText('Merged 2 pages into “Entrepreneur”.').waitFor();
  const survivor = await readFile(path.join(root, 'pages/entrepreneur.md'), 'utf8');
  assert.match(survivor, /Oldest entrepreneur text\./);
  assert.match(survivor, /Second entrepreneur text\./);
  assert.match(survivor, /"people"/, 'frontmatter from the merged page is kept');
  assert.equal(await exists('notes/entrepreneur-2.md'), false);
  assert.deepEqual(await trashed(), ['notes/entrepreneur-2.md'], 'the retired file is recoverable from .trash');

  console.log('step: rename to an existing title, Cancel');
  await open(id(5));
  const title = page.locator('#note-name');
  await title.fill('roadmap');
  await page.locator('#note-editor').click();
  await dialog.waitFor({ state: 'visible' });
  assert.match(await dialog.innerText(), /A page named “roadmap” already exists/);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  // Cancel restores the saved name, so the page never holds a name it cannot save.
  await page.waitForFunction(() => document.querySelector('#note-name').value === 'Plans');
  await page.waitForFunction(() => state.editor?.collaboration?.state.status === 'saved' && !state.editor.state.dirty);
  assert.equal(await page.locator('#note-save-state').textContent(), 'Saved');
  assert.equal(await page.evaluate(() => state.editor.flush()), true, 'nothing is left unsaved after Cancel');
  assert.match(await readFile(path.join(root, 'notes/plans.md'), 'utf8'), /title: "Plans"/, 'Cancel merges and renames nothing');
  assert.ok(await exists('pages/roadmap.md'));

  console.log('step: rename to an existing title, Merge');
  await title.fill('roadmap');
  await title.press('Enter');
  await dialog.waitFor({ state: 'visible' });
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get('note') === id(4));
  await page.locator('#note-name').waitFor({ state: 'visible' });
  await page.waitForFunction(() => state.editor?.collaboration?.state.status === 'saved');
  assert.equal(await page.locator('#note-name').inputValue(), 'Roadmap');
  const roadmap = await readFile(path.join(root, 'pages/roadmap.md'), 'utf8');
  assert.match(roadmap, /Roadmap text\./);
  assert.match(roadmap, /Plans text\./);
  assert.equal(await exists('notes/plans.md'), false);
  assert.deepEqual((await trashed()).sort(), ['notes/entrepreneur-2.md', 'notes/plans.md']);
  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS: shared-title reference and rename both offer Merge/Cancel; Cancel keeps everything, Merge keeps all text.');
} finally {
  await browser?.close();
  await server?.close();
  await rm(root, { recursive: true, force: true });
}
