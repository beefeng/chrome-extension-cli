import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpClient } from '../../src/cdp.js';
import { findChrome } from '../../src/chrome.js';

const binPath = fileURLToPath(new URL('../../bin/chrome-cli.js', import.meta.url));

let chromePath = null;
try {
  chromePath = findChrome();
} catch {
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeout = 15000, interval = 60, description = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(interval);
  }
  const suffix = lastError ? ` (last error: ${lastError.message})` : '';
  throw new Error(`Timed out waiting for ${description}${suffix}`);
}

function runCli(args, { env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [binPath, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

function spawnCli(args, { env = {} } = {}) {
  const child = spawn(process.execPath, [binPath, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  return {
    child,
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

async function stopCli(cli) {
  if (cli.child.exitCode === null && cli.child.signalCode === null) {
    cli.child.kill('SIGINT');
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for CLI to stop')), 10000);
    if (cli.child.exitCode !== null || cli.child.signalCode !== null) {
      clearTimeout(timer);
      resolve({ code: cli.child.exitCode, signal: cli.child.signalCode });
      return;
    }
    cli.child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function startShadowTestServer() {
  const server = http.createServer((request, response) => {
    if (request.url === '/app') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html>
<html>
  <head><title>Host App</title></head>
  <body>
    <main id="host-main">
      <h1>Host Main Content</h1>
      <button id="host-btn">Host Action</button>
    </main>
    <script>
      localStorage.setItem('theme', 'dark');
      localStorage.setItem('bigHostBlob', 'H'.repeat(3000));
    </script>
  </body>
</html>`);
      return;
    }
    response.writeHead(404);
    response.end('not found');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/app`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function writeDataStateExtension(extensionDir) {
  await fsp.mkdir(extensionDir, { recursive: true });
  const manifest = {
    manifest_version: 3,
    name: 'Data & State Inspector Test',
    version: '1.0.0',
    permissions: ['storage', 'alarms'],
    host_permissions: ['http://127.0.0.1/*'],
    background: { service_worker: 'bg.js' },
    content_scripts: [
      {
        matches: ['http://127.0.0.1/*'],
        js: ['content.js'],
      },
    ],
  };
  await fsp.writeFile(path.join(extensionDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const bgJs = `
async function seed() {
  await chrome.storage.local.set({
    config: { mode: 'agent', retries: 3 },
    bigBlob: 'A'.repeat(20000),
  });
  await chrome.storage.session.set({ activeRun: 'run-42' });
  await chrome.alarms.create('heartbeat', { delayInMinutes: 10 });

  await new Promise((resolve, reject) => {
    const req = indexedDB.open('agent-cache-db', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('items')) {
        db.createObjectStore('items', { keyPath: 'id' });
      }
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['items'], 'readwrite');
      const store = tx.objectStore('items');
      for (let i = 1; i <= 15; i += 1) {
        store.put({
          id: i,
          title: 'Item ' + i,
          payload: i === 6 ? 'P'.repeat(5000) : 'small-' + i,
        });
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
  await chrome.storage.local.set({ seeded: true });
}
seed().catch((err) => console.error('SEED_ERR', err));
`;
  await fsp.writeFile(path.join(extensionDir, 'bg.js'), bgJs);

  const contentJs = `
(() => {
  const host = document.createElement('div');
  host.id = 'agent-shadow-host';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = \`
    <section class="panel">
      <h2>Shadow Assistant Panel</h2>
      <input id="query-input" type="text" placeholder="Ask agent" value="inspect me" />
      <input id="secret-input" type="password" value="super-secret-password" />
      <button id="run-btn">Run Agent</button>
    </section>
  \`;
  document.body.appendChild(host);
})();
`;
  await fsp.writeFile(path.join(extensionDir, 'content.js'), contentJs);
}

test('progressive data inspection, SW auto-wake, storage budget/--out, and Shadow DOM state inspection', { timeout: 60000 }, async (t) => {
  if (!chromePath) {
    t.skip('Chrome/Chromium not found');
    return;
  }

  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'chrome-cli-e2e-data-state-'));
  const homeDir = path.join(root, 'home');
  const extensionDir = path.join(root, 'ext');
  const dumpFile = path.join(root, 'storage-dump.json');
  const server = await startShadowTestServer();
  const env = { CHROME_CLI_HOME: homeDir };
  let watchCli = null;

  t.after(async () => {
    if (watchCli) {
      await stopCli(watchCli).catch(() => {
        try { watchCli.child.kill('SIGKILL'); } catch {}
      });
    }
    await server.close().catch(() => {});
    await fsp.rm(root, { recursive: true, force: true });
  });

  await writeDataStateExtension(extensionDir);
  watchCli = spawnCli([
    'watch',
    '--headless',
    '--fresh',
    '--url', server.url,
    '--json',
    extensionDir,
  ], { env });

  const ready = await waitFor(() => {
    const lines = watchCli.getStdout().split('\n').filter(Boolean);
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (parsed.event === 'ready') return parsed;
      } catch {
      }
    }
    return null;
  }, { timeout: 20000, description: 'watch ready event' });

  // Wait until seed finishes
  await waitFor(async () => {
    const r = await runCli(['storage', 'get', 'seeded', '--json'], { env });
    return r.code === 0 && JSON.parse(r.stdout).data?.seeded === true;
  }, { timeout: 10000, description: 'extension SW to finish seeding storage + IndexedDB' });

  // Force-stop the MV3 Service Worker to simulate idle sleep!
  const client = new CdpClient(ready.wsUrl);
  await client.connect();
  try {
    const { targetInfos } = await client.send('Target.getTargets');
    const anyPage = targetInfos.find((item) => item.type === 'page');
    const { sessionId } = await client.send('Target.attachToTarget', { targetId: anyPage.targetId, flatten: true });
    await client.send('ServiceWorker.enable', {}, { sessionId });
    const reg = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 2000);
      const off = client.on('ServiceWorker.workerVersionUpdated', ({ params }) => {
        const match = (params?.versions || []).find((v) =>
          String(v.scriptURL || '').includes(ready.extension.id) && v.runningStatus === 'running');
        if (match) {
          clearTimeout(timer);
          off();
          resolve(match);
        }
      });
    });
    if (reg?.versionId) {
      await client.send('ServiceWorker.stopWorker', { versionId: reg.versionId }, { sessionId });
      await waitFor(async () => {
        const st = await runCli(['status', '--json'], { env });
        return st.code === 0 && JSON.parse(st.stdout).targets.serviceWorkers.length === 0;
      }, { timeout: 5000, description: 'SW to stop' });
    }
    await client.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  } finally {
    client.close();
  }

  // 1. Run `chrome-cli data --json` while SW is stopped -> auto-wakes SW & returns lightweight summary!
  const dataSummaryRes = await runCli(['data', '--json'], { env });
  assert.equal(dataSummaryRes.code, 0, `data failed:\n${dataSummaryRes.stdout}\n${dataSummaryRes.stderr}`);
  assert.ok(dataSummaryRes.stdout.length < 6000, `expected lightweight summary (<6KB), got ${dataSummaryRes.stdout.length} chars`);
  const summary = JSON.parse(dataSummaryRes.stdout);
  assert.equal(summary.mode, 'summary');
  assert.equal(summary.storage.local.available, true);
  assert.ok(summary.storage.local.totalBytes >= 20000);
  const bigBlobMeta = summary.storage.local.keys.find((k) => k.key === 'bigBlob');
  assert.equal(bigBlobMeta.bytes, 20000);
  assert.ok(bigBlobMeta.preview.length <= 80);
  assert.equal(summary.storage.session.keyCount, 1);
  assert.equal(summary.indexedDB.databases[0].name, 'agent-cache-db');
  assert.equal(summary.indexedDB.databases[0].stores[0].name, 'items');
  assert.equal(summary.indexedDB.databases[0].stores[0].count, 15);
  assert.ok(summary.runtime.alarms.some((a) => a.name === 'heartbeat'));

  // 2. IndexedDB paginated drill-down + per-item truncation
  const idbPageRes = await runCli([
    'data',
    '--db', 'agent-cache-db',
    '--store', 'items',
    '--limit', '5',
    '--offset', '5',
    '--max-chars', '120',
    '--json',
  ], { env });
  assert.equal(idbPageRes.code, 0, idbPageRes.stdout + idbPageRes.stderr);
  const idbPage = JSON.parse(idbPageRes.stdout);
  assert.equal(idbPage.mode, 'indexeddb-store');
  assert.equal(idbPage.totalCount, 15);
  assert.equal(idbPage.items.length, 5);
  assert.equal(idbPage.hasMore, true);
  assert.equal(idbPage.items[0].key, 6);
  assert.equal(idbPage.items[0].truncated, true);
  assert.ok(idbPage.items[0].originalBytes >= 5000);

  // 3. IndexedDB single-record lookup by key
  const idbKeyRes = await runCli(['data', '--db', 'agent-cache-db', '--store', 'items', '--key', '2', '--json'], { env });
  assert.equal(idbKeyRes.code, 0, idbKeyRes.stdout + idbKeyRes.stderr);
  const idbKey = JSON.parse(idbKeyRes.stdout);
  assert.equal(idbKey.found, true);
  assert.equal(idbKey.value.title, 'Item 2');

  // 4. Storage summary, truncation, and --out file export
  const storageSummaryRes = await runCli(['storage', 'get', '--summary', '--json'], { env });
  assert.equal(storageSummaryRes.code, 0, storageSummaryRes.stdout + storageSummaryRes.stderr);
  assert.ok(JSON.parse(storageSummaryRes.stdout).keys.some((k) => k.key === 'bigBlob' && k.bytes === 20000));

  const storageTruncRes = await runCli(['storage', 'get', 'bigBlob', '--max-chars', '100', '--json'], { env });
  assert.equal(storageTruncRes.code, 0, storageTruncRes.stdout + storageTruncRes.stderr);
  const storageTrunc = JSON.parse(storageTruncRes.stdout);
  assert.equal(storageTrunc.truncatedKeys[0].key, 'bigBlob');
  assert.ok(storageTrunc.data.bigBlob.includes('truncated'));

  const storageOutRes = await runCli(['storage', 'get', 'bigBlob', '--out', dumpFile, '--json'], { env });
  assert.equal(storageOutRes.code, 0, storageOutRes.stdout + storageOutRes.stderr);
  const dumped = JSON.parse(await fsp.readFile(dumpFile, 'utf8'));
  assert.equal(dumped.data.bigBlob.length, 20000);

  // 5. Page state with Shadow DOM piercing + password masking + localStorage summary
  const stateRes = await runCli(['state', '--target', '/app', '--max-text', '500', '--json'], { env });
  assert.equal(stateRes.code, 0, stateRes.stdout + stateRes.stderr);
  const state = JSON.parse(stateRes.stdout);
  assert.equal(state.page.title, 'Host App');
  assert.ok(state.shadowHosts.some((h) => h.id === 'agent-shadow-host'));
  assert.ok(state.text.includes('Shadow Assistant Panel'));
  assert.ok(state.interactiveElements.some((el) => el.id === 'host-btn' && el.inShadow === false));
  const queryInput = state.interactiveElements.find((el) => el.id === 'query-input');
  assert.equal(queryInput.inShadow, true);
  assert.equal(queryInput.value, 'inspect me');
  const secretInput = state.interactiveElements.find((el) => el.id === 'secret-input');
  assert.equal(secretInput.value, '***');
  assert.equal(state.webStorage.localStorage.keyCount, 2);
  assert.ok(state.webStorage.localStorage.totalBytes >= 3000);

  // 6. Scoped page state inside Shadow DOM subtree via >>> selector
  const scopedRes = await runCli(['state', '--target', '/app', '--selector', '#agent-shadow-host >>> .panel', '--json'], { env });
  assert.equal(scopedRes.code, 0, scopedRes.stdout + scopedRes.stderr);
  const scoped = JSON.parse(scopedRes.stdout);
  assert.ok(scoped.text.includes('Shadow Assistant Panel'));
  assert.equal(scoped.text.includes('Host Main Content'), false);
  assert.equal(scoped.interactiveElements.some((el) => el.id === 'host-btn'), false);
  assert.equal(scoped.interactiveElements.some((el) => el.id === 'run-btn'), true);
});
