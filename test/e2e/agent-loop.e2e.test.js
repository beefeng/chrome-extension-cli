import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

async function waitFor(predicate, { timeout = 15000, interval = 50, description = 'condition' } = {}) {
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
    child.on('exit', (code, signal) => {
      resolve({ code, signal, stdout, stderr });
    });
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

async function startTestWebServer() {
  let pageLoads = 0;
  const server = http.createServer((request, response) => {
    if (request.url === '/test-page') {
      pageLoads += 1;
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>Agent Test Page</title></head><body><h1 id="heading">Hello Agent</h1></body></html>`);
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
    port,
    url: `http://127.0.0.1:${port}/test-page`,
    getPageLoads: () => pageLoads,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function writeRichExtension(extensionDir, { version = '1.0.0', throwInSw = false, contentTag = 'v1' } = {}) {
  await fsp.mkdir(extensionDir, { recursive: true });
  const manifest = {
    manifest_version: 3,
    name: 'Agent SelfTest Extension',
    version,
    permissions: ['storage'],
    host_permissions: ['http://127.0.0.1/*'],
    action: { default_title: 'Agent Test Action' },
    background: { service_worker: 'bg.js' },
    options_page: 'options.html',
    content_scripts: [
      {
        matches: ['http://127.0.0.1/*'],
        js: ['content.js'],
      },
    ],
  };
  await fsp.writeFile(path.join(extensionDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const bgSource = [
    'globalThis.__ACTION_CLICKS__ = 0;',
    'chrome.action.onClicked.addListener(async () => {',
    '  globalThis.__ACTION_CLICKS__ += 1;',
    '  await chrome.storage.local.set({ actionClicks: globalThis.__ACTION_CLICKS__ });',
    '  console.log("ACTION_CLICKED", globalThis.__ACTION_CLICKS__);',
    '});',
    'console.log("SW_BOOT", chrome.runtime.getManifest().version);',
    throwInSw ? 'setTimeout(() => { throw new Error("INTENTIONAL_SW_CRASH"); }, 120);' : '',
  ].join('\n');
  await fsp.writeFile(path.join(extensionDir, 'bg.js'), `${bgSource}\n`);

  const contentSource = [
    `document.documentElement.dataset.agentExtTag = ${JSON.stringify(contentTag)};`,
    `console.log("CONTENT_LOADED", ${JSON.stringify(contentTag)});`,
  ].join('\n');
  await fsp.writeFile(path.join(extensionDir, 'content.js'), `${contentSource}\n`);

  const optionsHtml = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Agent Options</title></head>
  <body>
    <main id="app" style="padding:24px;font-family:sans-serif;background:#102a43;color:#f0f4f8;">
      <h1>Options Ready (${contentTag})</h1>
    </main>
    <script src="options.js"></script>
  </body>
</html>
`;
  await fsp.writeFile(path.join(extensionDir, 'options.html'), optionsHtml);
  await fsp.writeFile(path.join(extensionDir, 'options.js'), `console.log("OPTIONS_READY", ${JSON.stringify(contentTag)});\n`);
}

test('check command passes on healthy extension with url, open page, action, and eval', { timeout: 45000 }, async (t) => {
  if (!chromePath) {
    t.skip('Chrome/Chromium not found');
    return;
  }

  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'chrome-cli-e2e-check-'));
  const extensionDir = path.join(root, 'ext');
  const server = await startTestWebServer();

  t.after(async () => {
    await server.close().catch(() => {});
    await fsp.rm(root, { recursive: true, force: true });
  });

  await writeRichExtension(extensionDir, { version: '1.2.3', contentTag: 'check-v1' });

  const passRes = await runCli([
    'check',
    extensionDir,
    '--url', server.url,
    '--open', 'options.html',
    '--trigger-action',
    '--wait', '700',
    '--eval', 'await chrome.storage.local.get("actionClicks")',
    '--target', 'sw',
    '--json',
  ], { env: { CHROME_CLI_HOME: path.join(root, 'home') } });

  assert.equal(passRes.code, 0, `expected exit 0, got ${passRes.code}\nstdout:\n${passRes.stdout}\nstderr:\n${passRes.stderr}`);
  const report = JSON.parse(passRes.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.extension.name, 'Agent SelfTest Extension');
  assert.equal(report.extension.version, '1.2.3');
  assert.equal(report.manifestErrors.length, 0);
  assert.equal(report.runtimeErrors.length, 0);
  assert.equal(report.eval.ok, true);
  assert.equal(report.eval.value.actionClicks, 1);
  assert.ok(report.logs.some((entry) => entry.text.includes('ACTION_CLICKED')));
  assert.ok(report.logs.some((entry) => entry.text.includes('OPTIONS_READY')));

  // Now introduce an uncaught exception in SW and confirm check fails with exit code 1
  await writeRichExtension(extensionDir, { version: '1.2.4', throwInSw: true });
  const failRes = await runCli([
    'check',
    extensionDir,
    '--wait', '600',
    '--json',
  ], { env: { CHROME_CLI_HOME: path.join(root, 'home') } });

  assert.equal(failRes.code, 1, `expected exit 1 on SW exception\nstdout:\n${failRes.stdout}`);
  const failReport = JSON.parse(failRes.stdout);
  assert.equal(failReport.ok, false);
  const sawCrash = failReport.runtimeErrors.some((e) => e.message.includes('INTENTIONAL_SW_CRASH')) ||
    failReport.logs.some((e) => e.text.includes('INTENTIONAL_SW_CRASH'));
  assert.equal(sawCrash, true, `expected INTENTIONAL_SW_CRASH in report:\n${failRes.stdout}`);
});

test('full AI agent closed loop: watch --json/--logs/--reload-tabs + auto-discovered status, storage, eval, open, action, screenshot, reload, logs', { timeout: 60000 }, async (t) => {
  if (!chromePath) {
    t.skip('Chrome/Chromium not found');
    return;
  }

  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'chrome-cli-e2e-loop-'));
  const homeDir = path.join(root, 'home');
  const extensionDir = path.join(root, 'ext');
  const screenshotPath = path.join(root, 'options.png');
  const server = await startTestWebServer();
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

  await writeRichExtension(extensionDir, { version: '2.0.0', contentTag: 'loop-v1' });

  watchCli = spawnCli([
    'watch',
    '--headless',
    '--fresh',
    '--debounce', '60',
    '--url', server.url,
    '--reload-tabs', 'auto',
    '--logs',
    '--json',
    extensionDir,
  ], { env });

  // Wait for NDJSON ready event
  const readyEvent = await waitFor(() => {
    const lines = watchCli.getStdout().split('\n').filter(Boolean);
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (parsed.event === 'ready') return parsed;
      } catch {
      }
    }
    return null;
  }, { timeout: 20000, description: 'watch NDJSON ready event' });

  assert.equal(readyEvent.extension.name, 'Agent SelfTest Extension');
  assert.ok(readyEvent.port > 0);

  // 1. Auto-discovered status (no --attach needed!)
  const statusRes = await runCli(['status', '--json'], { env });
  assert.equal(statusRes.code, 0, statusRes.stderr);
  const statusJson = JSON.parse(statusRes.stdout);
  assert.equal(statusJson.extension.id, readyEvent.extension.id);
  assert.equal(statusJson.extension.enabled, true);
  assert.ok(statusJson.targets.serviceWorkers.length >= 1);
  assert.ok(statusJson.targets.webPages.some((p) => p.url.includes('/test-page')));

  // 2. Storage set / get / remove / clear
  const setRes = await runCli(['storage', 'set', '{"apiKey":"secret","count":7}', '--json'], { env });
  assert.equal(setRes.code, 0, `storage set failed:\nstdout:\n${setRes.stdout}\nstderr:\n${setRes.stderr}`);
  const getRes = await runCli(['storage', 'get', '--json'], { env });
  assert.equal(getRes.code, 0, `storage get failed:\nstdout:\n${getRes.stdout}\nstderr:\n${getRes.stderr}`);
  assert.deepEqual(JSON.parse(getRes.stdout).data, { apiKey: 'secret', count: 7 });

  const rmRes = await runCli(['storage', 'remove', 'apiKey', '--json'], { env });
  assert.equal(rmRes.code, 0, `storage remove failed:\nstdout:\n${rmRes.stdout}\nstderr:\n${rmRes.stderr}`);
  const getAfterRm = await runCli(['storage', 'get', '--json'], { env });
  assert.deepEqual(JSON.parse(getAfterRm.stdout).data, { count: 7 });

  // 3. Eval in SW with top-level await
  const evalSw = await runCli(['eval', '--target', 'sw', 'await chrome.storage.local.get("count")', '--json'], { env });
  assert.equal(evalSw.code, 0, `eval sw failed:\nstdout:\n${evalSw.stdout}\nstderr:\n${evalSw.stderr}`);
  assert.deepEqual(JSON.parse(evalSw.stdout).value, { count: 7 });

  // 4. Verify content script injected on opened test page
  const evalPage = await runCli(['eval', '--target', 'test-page', 'document.documentElement.dataset.agentExtTag', '--json'], { env });
  assert.equal(evalPage.code, 0, `eval page failed:\nstdout:\n${evalPage.stdout}\nstderr:\n${evalPage.stderr}`);
  assert.equal(JSON.parse(evalPage.stdout).value, 'loop-v1');

  // 5. Trigger toolbar action on active tab
  const actionRes = await runCli(['action', '--target', 'test-page', '--json'], { env });
  assert.equal(actionRes.code, 0, `action failed:\nstdout:\n${actionRes.stdout}\nstderr:\n${actionRes.stderr}`);
  await waitFor(async () => {
    const r = await runCli(['storage', 'get', 'actionClicks', '--json'], { env });
    return JSON.parse(r.stdout).data.actionClicks === 1;
  }, { timeout: 5000, description: 'action click handler to persist actionClicks' });

  // 6. Open extension options page and take a screenshot
  const openRes = await runCli(['open', 'options.html', '--json'], { env });
  assert.equal(openRes.code, 0, openRes.stderr);
  const openJson = JSON.parse(openRes.stdout);
  assert.match(openJson.url, /options\.html$/);

  const shotRes = await runCli(['screenshot', '--target', 'options', screenshotPath, '--json'], { env });
  assert.equal(shotRes.code, 0, shotRes.stderr);
  const shotJson = JSON.parse(shotRes.stdout);
  assert.ok(shotJson.bytes > 500);
  const pngBytes = await fsp.readFile(screenshotPath);
  assert.deepEqual([...pngBytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

  // 7. Modify content script -> watch auto-reloads extension AND auto-reloads matching web tab!
  const loadsBefore = server.getPageLoads();
  await writeRichExtension(extensionDir, { version: '2.0.1', contentTag: 'loop-v2' });

  await waitFor(() => {
    const lines = watchCli.getStdout().split('\n').filter(Boolean);
    return lines.some((line) => {
      try {
        const parsed = JSON.parse(line);
        return parsed.event === 'reloaded' && parsed.reloadedTabs.length >= 1;
      } catch {
        return false;
      }
    });
  }, { timeout: 15000, description: 'watch reloaded event with reloadedTabs' });

  await waitFor(() => server.getPageLoads() > loadsBefore, {
    timeout: 8000,
    description: 'matching web tab to reload from server',
  });

  await waitFor(async () => {
    const r = await runCli(['eval', '--target', 'test-page', 'document.documentElement.dataset.agentExtTag', '--json'], { env });
    return r.code === 0 && JSON.parse(r.stdout).value === 'loop-v2';
  }, { timeout: 8000, description: 'updated content script loop-v2 to run after tab reload' });

  // 8. Imperative reload + logs snapshot + storage clear
  const reloadRes = await runCli(['reload', '--reload-tabs', 'auto', '--json'], { env });
  assert.equal(reloadRes.code, 0, reloadRes.stderr);
  assert.equal(JSON.parse(reloadRes.stdout).ok, true);

  const logsRes = await runCli(['logs', '--duration', '200', '--json'], { env });
  assert.equal(logsRes.code, 0, logsRes.stderr);
  assert.equal(JSON.parse(logsRes.stdout).extensionId, readyEvent.extension.id);

  const clearRes = await runCli(['storage', 'clear', '--json'], { env });
  assert.equal(clearRes.code, 0, clearRes.stderr);
  const emptyStorage = await runCli(['storage', 'get', '--json'], { env });
  assert.deepEqual(JSON.parse(emptyStorage.stdout).data, {});

  const exit = await stopCli(watchCli);
  assert.equal(exit.code, 0, `watch CLI exited with ${JSON.stringify(exit)}\nstderr:\n${watchCli.getStderr()}`);
});
