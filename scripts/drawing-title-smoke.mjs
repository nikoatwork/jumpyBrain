// Real Chromium shell and server with a disposable drawing. Run after npm run build.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDrawing, initializeMemoryRoot, listDrawings } from '../dist/runtime/index.js';
import { startJumpyBrainHttpServer } from '../dist/server/index.js';
import { launchPlaywrightChromium } from './playwright-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'jumpybrain-drawing-title-'));
const key = 'disposable-drawing-title-key';
const original = 'Untitled drawing';
const renamed = 'Release plan';
let server, browser, releaseRename;
try {
  await initializeMemoryRoot(root);
  await createDrawing(root, original);
  server = await startJumpyBrainHttpServer({ root, apiKeys: [key], port: 0, autoIndex: false });
  browser = await launchPlaywrightChromium({});
  const page = await browser.newPage();
  await page.goto(`${server.url}/?drawing=${encodeURIComponent(original)}#apiKey=${key}`);
  const title = page.getByRole('textbox', { name: 'Drawing name' });
  const status = page.locator('#drawing-state');
  await status.filter({ hasText: /^Saved$/ }).waitFor();
  assert.equal(await title.inputValue(), original);

  const drawingPath = '**/memories/all/drawings/*';
  const { promise: renameResponse, resolve } = Promise.withResolvers();
  releaseRename = resolve;
  const rejectRename = async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    await renameResponse;
    await route.fulfill({ status: 503, json: { error: { code: 'offline', message: 'Connection unavailable.' } } });
  };
  await page.route(drawingPath, rejectRename);
  await title.fill(renamed);
  const dispatched = page.waitForRequest(request => request.method() === 'PATCH' && request.url().includes('/drawings/'));
  await title.press('Enter');
  await dispatched;
  assert.equal(await status.textContent(), 'Saving title…', 'a dispatched rename is pending');
  releaseRename();
  await status.filter({ hasText: /^Title not saved$/ }).waitFor();
  assert.equal(await title.inputValue(), renamed, 'a failed request leaves the typed title available to retry');
  assert.deepEqual((await listDrawings(root)).drawings.map(({ name }) => name), [original]);

  await page.unroute(drawingPath, rejectRename);
  await title.focus();
  await title.press('Enter');
  await page.waitForURL((url) => url.searchParams.get('drawing') === renamed);
  await status.filter({ hasText: /^Saved$/ }).waitFor();
  assert.deepEqual((await listDrawings(root)).drawings.map(({ name }) => name), [renamed]);
  await page.reload();
  await status.filter({ hasText: /^Saved$/ }).waitFor();
  assert.equal(await title.inputValue(), renamed);
  console.log('PASS: drawing title stays pending, failure is visible, retry persists across reload.');
} finally {
  releaseRename?.();
  await browser?.close();
  await server?.close();
  await rm(root, { recursive: true, force: true });
}
