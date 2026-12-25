import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { CdpClient } from '../../src/core/cdp.js';
import { samePath } from '../../src/utils/fs.js';
import {
  delay,
  detectChromePath,
  spawnCli,
  stopCli,
  waitFor,
  waitForBrowserWs,
  waitForOutput,
} from './helpers.js';

const chromePath = detectChromePath();

async function startMarkerServer() {
  const markers = [];
  const server = http.createServer((request, response) => {
    const requestUrl = new URL(request.url, 'http://127.0.0.1');
    const value = requestUrl.searchParams.get('value');
    if (requestUrl.pathname === '/marker' && value) {
      markers.push(value);
    }
    response.writeHead(200, {
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
    });
    response.end('{"ok":true}');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    port: address.port,
    markers,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function manifestSource() {
  return `${JSON.stringify({
    manifest_version: 3,
    name: 'Chrome CLI E2E',
    version: '1.0.0',
    permissions: ['storage'],
    host_permissions: ['http://127.0.0.1/*'],
    background: { service_worker: 'bg.js' },
  }, null, 2)}\n`;
}

async function writeManifest(extensionDir) {
  await fsp.writeFile(path.join(extensionDir, 'manifest.json'), manifestSource());
}

async function writeBackground(extensionDir, port, marker) {
  const url = `http://127.0.0.1:${port}/marker?value=${marker}`;
  const source = `fetch(${JSON.stringify(url)}, { cache: "no-store" }).catch(() => {});\n`;
  await fsp.writeFile(path.join(extensionDir, 'bg.js'), source);
}

async function writeExtension(extensionDir, port, marker) {
  await fsp.mkdir(extensionDir, { recursive: true });
  await writeManifest(extensionDir);
  await writeBackground(extensionDir, port, marker);
}

async function findExtension(client, extensionDir) {
  const result = await client.send('Extensions.getExtensions');
  return (result.extensions || []).find((extension) => samePath(extension.path, extensionDir)) || null;
}

test('new Chrome mode loads an extension and reloads on content changes', { timeout: 45000 }, async (t) => {
  if (!chromePath) {
    t.skip('Chrome/Chromium not found');
    return;
  }

  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'chrome-extension-cli-e2e-new-'));
  const extensionDir = path.join(root, 'extension');
  const profileDir = path.join(root, 'profile');
  const server = await startMarkerServer();
  let cli = null;
  let client = null;

  t.after(async () => {
    if (client && !client.closed) {
      try {
        client.send('Browser.close', {}, { timeoutMs: 1000 }).catch(() => {});
      } catch {
      }
      await delay(200);
    }
    if (cli && cli.child.exitCode === null && cli.child.signalCode === null) {
      cli.child.kill('SIGKILL');
    }
    client?.close();
    await server.close().catch(() => {});
    await fsp.rm(root, { recursive: true, force: true });
  });

  await writeExtension(extensionDir, server.port, 'v1');
  cli = spawnCli(['--headless', '--profile', profileDir, '--debounce', '60', extensionDir]);

  await waitForOutput(cli.getStdout, 'Watching:', { timeout: 20000 });
  const endpoint = await waitForBrowserWs(profileDir, cli.child, cli.getStderr);
  client = new CdpClient(endpoint.wsUrl);
  await client.connect();

  await waitFor(() => server.markers.includes('v1'), {
    timeout: 8000,
    description: 'initial extension background script to report v1',
  });

  const extension = await waitFor(() => findExtension(client, extensionDir), {
    timeout: 5000,
    description: 'extension in CDP extension list',
  });
  assert.equal(extension.enabled, true);

  let stdoutCursor = cli.getStdout().length;
  await writeBackground(extensionDir, server.port, 'v2');
  const reloadLine = await waitForOutput(cli.getStdout, 'Reloaded:', { from: stdoutCursor });
  stdoutCursor = reloadLine.end;
  await waitFor(() => server.markers.includes('v2'), {
    timeout: 8000,
    description: 'reloaded background script to report v2',
  });

  const stderrCursor = cli.getStderr().length;
  await fsp.writeFile(path.join(extensionDir, 'manifest.json'), '{"manifest_version":3,"name":"Broken"');
  await waitForOutput(cli.getStderr, 'Reload failed:', { from: stderrCursor });

  await writeBackground(extensionDir, server.port, 'v3');
  await writeManifest(extensionDir);
  const recoveryLine = await waitForOutput(cli.getStdout, 'Reloaded:', { from: stdoutCursor });
  stdoutCursor = recoveryLine.end;
  await waitFor(() => server.markers.includes('v3'), {
    timeout: 8000,
    description: 'fixed background script to report v3',
  });

  const exit = await stopCli(cli);
  assert.equal(exit.code, 0, `CLI exited with ${JSON.stringify(exit)}\nstderr:\n${cli.getStderr()}`);

  await waitFor(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${endpoint.port}/json/version`, {
        signal: AbortSignal.timeout(400),
      });
      return !response.ok;
    } catch {
      return true;
    }
  }, { timeout: 6000, description: 'launched Chrome endpoint to close' });
});

test('attach mode loads and reloads in an existing Chrome without closing it', { timeout: 45000 }, async (t) => {
  if (!chromePath) {
    t.skip('Chrome/Chromium not found');
    return;
  }

  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'chrome-extension-cli-e2e-attach-'));
  const extensionDir = path.join(root, 'extension');
  const profileDir = path.join(root, 'profile');
  const server = await startMarkerServer();
  let chromeChild = null;
  let chromeStderr = '';
  let cli = null;
  let client = null;

  t.after(async () => {
    if (client && !client.closed) {
      try {
        client.send('Browser.close', {}, { timeoutMs: 1000 }).catch(() => {});
      } catch {
      }
      await delay(300);
    }
    if (chromeChild && chromeChild.exitCode === null && chromeChild.signalCode === null) {
      chromeChild.kill('SIGKILL');
    }
    if (cli && cli.child.exitCode === null && cli.child.signalCode === null) {
      cli.child.kill('SIGKILL');
    }
    client?.close();
    await server.close().catch(() => {});
    await fsp.rm(root, { recursive: true, force: true });
  });

  await writeExtension(extensionDir, server.port, 'attach-v1');
  chromeChild = spawn(chromePath, [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  chromeChild.stderr.setEncoding('utf8');
  chromeChild.stderr.on('data', (chunk) => {
    chromeStderr += chunk;
  });

  const endpoint = await waitForBrowserWs(profileDir, chromeChild, () => chromeStderr);
  client = new CdpClient(endpoint.wsUrl);
  await client.connect();

  cli = spawnCli(['--attach', String(endpoint.port), '--debounce', '60', extensionDir]);
  await waitForOutput(cli.getStdout, 'Watching:', { timeout: 20000 });
  await waitFor(() => server.markers.includes('attach-v1'), {
    timeout: 8000,
    description: 'attach mode background script to report attach-v1',
  });

  const cursor = cli.getStdout().length;
  await writeBackground(extensionDir, server.port, 'attach-v2');
  await waitForOutput(cli.getStdout, 'Reloaded:', { from: cursor });
  await waitFor(() => server.markers.includes('attach-v2'), {
    timeout: 8000,
    description: 'attach mode reloaded background script to report attach-v2',
  });

  const exit = await stopCli(cli);
  assert.equal(exit.code, 0, `CLI exited with ${JSON.stringify(exit)}\nstderr:\n${cli.getStderr()}`);

  const version = await client.send('Browser.getVersion');
  assert.match(version.product, /Chrome/i);
  assert.equal(chromeChild.exitCode, null);
  assert.equal(chromeChild.signalCode, null);
});
