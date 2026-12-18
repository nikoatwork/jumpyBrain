// Electron owns this child; the child owns only its gateway and local engine.
import path from 'node:path';
import { readFile, access } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readControlKey, probeCompanion } from './host.mjs';
import { nodeRuns } from './install-shim.mjs';

export async function bundledHost(resources) {
  const config = JSON.parse(await readFile(path.join(resources, 'desktop.json'), 'utf8'));
  if (config.schema !== 1 || !path.isAbsolute(config.supportDirectory || '') || !path.isAbsolute(config.launchAgent || '')
    || !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535) throw new Error('The app configuration is invalid. Reinstall jumpyBrain.');
  const runtimeRoot = path.join(resources, 'runtime');
  const executable = path.join(resources, 'native/jumpyBrain Host.app/Contents/MacOS/jumpyBrain');
  await access(executable); await access(path.join(runtimeRoot, 'dist/cli.js'));
  return { ...config, runtimeRoot, executable, origin: `http://127.0.0.1:${config.port}` };
}

export function desktopControl({ origin, key }, route, body, { timeoutMs = 22000 } = {}) {
  if (!['state', 'shutdown'].includes(route)) throw new Error('Unsupported desktop control.');
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const request = http.request(new URL('/companion/' + route, origin), {
      method: data === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + key, ...(data === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }) },
    }, (response) => {
      const chunks = []; let size = 0;
      response.on('data', (chunk) => { size += chunk.length; if (size > 131072) response.destroy(new Error('Invalid local service response.')); else chunks.push(chunk); });
      response.on('error', reject);
      response.on('end', () => {
        let result;
        try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { reject(new Error('Invalid local service response.')); return; }
        if (response.statusCode !== 200) {
          // Keep the refusal's code and per-tab reasons for the quit dialog.
          const error = new Error(result?.error?.message || 'The local service could not complete this action.');
          if (typeof result?.error?.code === 'string') error.code = result.error.code;
          if (result?.error?.details && typeof result.error.details === 'object') error.details = result.error.details;
          reject(error); return;
        }
        resolve(result);
      });
    });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; request.destroy(); }, timeoutMs);
    request.once('close', () => clearTimeout(timer));
    request.on('error', () => reject(timedOut
      ? Object.assign(new Error('The local service did not respond. Resolve pending work in open editor tabs and retry.'), { code: 'timeout' })
      : new Error('The local service is unavailable. Reopen jumpyBrain and retry.')));
    request.end(data);
  });
}

// The native host runs the backend with the Node sealed into its configuration.
// After a failed start, tell a missing/unloadable Node apart from other faults.
async function recordedNodeUnavailable(config, { probeNode } = {}) {
  let node;
  try { node = JSON.parse(await readFile(path.join(path.dirname(config.executable), '../Resources/Configuration.json'), 'utf8')).node; }
  catch { return false; }
  return !nodeRuns(node, probeNode ? { probe: probeNode } : {});
}

export async function startDesktopHost(config, { spawnHost = spawn, probe = probeCompanion, deadlineMs = 25000, onExit = () => {}, instance = randomUUID(), readinessOnly = false, probeNode } = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(instance)) throw new Error('Invalid desktop instance.');
  const key = await readControlKey(config.supportDirectory);
  try { await probe(config.origin, key); }
  catch (error) { if (error.code !== 'ECONNREFUSED') throw error; return launch(); }
  throw new Error('Another jumpyBrain service is using this port. Quit the older app before opening jumpyBrain.');

  async function launch() {
    // No inherited credentials, renderer arguments, shell, detached child, or PID adoption.
    const localEnvironment = Object.fromEntries(['JUMPYBRAIN_INDEX_TIMEOUT_MS', 'JUMPYBRAIN_MODEL_DIRECTORY'].filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
    const child = spawnHost(config.executable, ['--desktop-host'], {
      env: { ...localEnvironment, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', JUMPYBRAIN_DESKTOP_INSTANCE: instance, ...(readinessOnly ? { JUMPYBRAIN_READINESS_ONLY: '1' } : {}) }, stdio: ['ignore', 'ignore', 'ignore'],
    });
    let exited = false, stopping = null, expected = false;
    const ended = new Promise((resolve) => {
      const done = (code, signal) => { if (!exited) { exited = true; resolve(); onExit({ expected, code: Number.isInteger(code) ? code : null, signal: typeof signal === 'string' ? signal : null }); } };
      child.once('exit', done); child.once('error', done);
    });
    const stop = () => stopping ??= (async () => {
      if (exited) return;
      expected = true;
      child.kill('SIGTERM');
      const timer = setTimeout(() => { if (!exited) child.kill('SIGKILL'); }, 12000);
      try { await ended; } finally { clearTimeout(timer); }
    })();
    const connection = { ...config, key };
    try {
      const deadline = Date.now() + deadlineMs;
      while (!exited && Date.now() < deadline) {
        try {
          const state = await probe(config.origin, key);
          if (exited) break;
          if (state?.hostInstance !== instance) throw new Error('The local port belongs to another service. Nothing was adopted or restarted.');
          return { connection, stop, isAlive: () => !exited };
        } catch (error) { if (!['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'].includes(error.code)) throw error; }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (exited && await recordedNodeUnavailable(config, { probeNode })) {
        throw Object.assign(new Error('The Node.js runtime jumpyBrain uses no longer starts.'), { code: 'ERR_DESKTOP_NODE_UNAVAILABLE' });
      }
      throw new Error('The local brain service could not start. Check the app logs or quit any older jumpyBrain app, then retry.');
    } catch (error) { await stop(); throw error; }
  }
}
