import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  expandHome,
  findChrome,
  parseAttachEndpoint,
  readDevToolsActivePort,
} from '../../src/core/chrome.js';

test('parseAttachEndpoint handles ports, host:port, and URLs', () => {
  assert.deepEqual(parseAttachEndpoint('9222'), {
    baseUrl: 'http://127.0.0.1:9222',
    wsUrl: null,
    label: '127.0.0.1:9222',
  });
  assert.equal(parseAttachEndpoint('localhost:9333').baseUrl, 'http://localhost:9333');
  assert.equal(parseAttachEndpoint('http://localhost').baseUrl, 'http://localhost:9222');
  assert.equal(parseAttachEndpoint('https://devtools.example.com').baseUrl, 'https://devtools.example.com');
  assert.equal(
    parseAttachEndpoint('ws://127.0.0.1:9222/devtools/browser/abc').wsUrl,
    'ws://127.0.0.1:9222/devtools/browser/abc',
  );
});

test('parseAttachEndpoint rejects invalid endpoints', () => {
  assert.throws(() => parseAttachEndpoint(''), /requires a port or URL/);
  assert.throws(() => parseAttachEndpoint('0'), /port out of range/);
  assert.throws(() => parseAttachEndpoint('65536'), /port out of range/);
  assert.throws(() => parseAttachEndpoint('not-an-endpoint'), /Invalid --attach address/);
  assert.throws(() => parseAttachEndpoint('http://127.0.0.1:9222/devtools'), /must not contain a path/);
});

test('readDevToolsActivePort parses Chrome port files', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'chrome-extension-cli-port-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const portFile = path.join(root, 'DevToolsActivePort');
  await fsp.writeFile(portFile, '9333\n/devtools/browser/abc-123\n');
  assert.deepEqual(await readDevToolsActivePort(portFile), {
    port: 9333,
    wsPath: '/devtools/browser/abc-123',
  });

  await fsp.writeFile(portFile, 'not-a-port\n');
  assert.equal(await readDevToolsActivePort(portFile), null);
  assert.equal(await readDevToolsActivePort(path.join(root, 'missing')), null);
});

test('expandHome expands a leading tilde and findChrome validates explicit paths', () => {
  assert.equal(expandHome('~'), os.homedir());
  assert.equal(expandHome('~/chrome-extension-cli'), path.join(os.homedir(), 'chrome-extension-cli'));
  assert.equal(expandHome('/tmp/chrome-extension-cli'), '/tmp/chrome-extension-cli');
  assert.throws(
    () => findChrome('/definitely/missing/chrome'),
    /Chrome executable does not exist or is not executable/,
  );
});
