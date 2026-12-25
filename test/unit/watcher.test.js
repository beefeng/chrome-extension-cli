import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scanExtension } from '../../src/watch/snapshot.js';
import { ExtensionWatcher } from '../../src/watch/watcher.js';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeout = 3000, interval = 20, description = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) {
      return value;
    }
    await delay(interval);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function withTimeout(promise, timeout, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeout);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function createExtension() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'chrome-extension-cli-watch-'));
  await fsp.writeFile(path.join(root, 'manifest.json'), '{"manifest_version":3,"name":"Watch"}\n');
  await fsp.writeFile(path.join(root, 'bg.js'), 'console.log("v1");\n');
  return root;
}

test('watcher reloads only when file content changes, not on metadata-only changes', async (t) => {
  const root = await createExtension();
  const changes = [];
  let watcher;
  t.after(async () => {
    await watcher?.close();
    await fsp.rm(root, { recursive: true, force: true });
  });

  const baseline = await scanExtension(root);
  watcher = new ExtensionWatcher(root, {
    debounceMs: 40,
    baseline,
    onChange: (diff) => {
      changes.push(diff);
    },
  });
  await watcher.start();

  const future = new Date(Date.now() + 10_000);
  await fsp.utimes(path.join(root, 'bg.js'), future, future);
  await delay(220);
  assert.equal(changes.length, 0);

  await fsp.writeFile(path.join(root, 'bg.js'), 'console.log("v2");\n');
  await waitFor(() => changes.length > 0, { description: 'content change event' });
  assert.deepEqual(changes[0].modified, ['bg.js']);
});

test('watcher ignores dependency directories and editor temp files', async (t) => {
  const root = await createExtension();
  const changes = [];
  let watcher;
  t.after(async () => {
    await watcher?.close();
    await fsp.rm(root, { recursive: true, force: true });
  });

  const baseline = await scanExtension(root);
  watcher = new ExtensionWatcher(root, {
    debounceMs: 40,
    baseline,
    onChange: (diff) => {
      changes.push(diff);
    },
  });
  await watcher.start();

  await fsp.mkdir(path.join(root, 'node_modules'), { recursive: true });
  await fsp.writeFile(path.join(root, 'node_modules', 'pkg.js'), 'ignored\n');
  await fsp.writeFile(path.join(root, '.DS_Store'), 'ignored\n');
  await fsp.writeFile(path.join(root, 'draft.tmp'), 'ignored\n');
  await fsp.writeFile(path.join(root, 'bg.js~'), 'ignored\n');
  await delay(250);
  assert.equal(changes.length, 0);

  await fsp.writeFile(path.join(root, 'content.js'), 'console.log("real change");\n');
  await waitFor(() => changes.length > 0, { description: 'real added file' });
  assert.deepEqual(changes[0].added, ['content.js']);
});

test('watcher catches changes that arrive while reload is in progress', async (t) => {
  const root = await createExtension();
  const diffs = [];
  let watcher;
  let firstStarted;
  let releaseFirst;
  let secondFinished;

  const firstStartedPromise = new Promise((resolve) => {
    firstStarted = resolve;
  });
  const releaseFirstPromise = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  const secondFinishedPromise = new Promise((resolve) => {
    secondFinished = resolve;
  });

  t.after(async () => {
    releaseFirst();
    await watcher?.close();
    await fsp.rm(root, { recursive: true, force: true });
  });

  const baseline = await scanExtension(root);
  watcher = new ExtensionWatcher(root, {
    debounceMs: 40,
    baseline,
    onChange: async (diff) => {
      diffs.push(diff);
      if (diffs.length === 1) {
        firstStarted();
        await releaseFirstPromise;
      } else if (diffs.length === 2) {
        secondFinished();
      }
    },
  });
  await watcher.start();

  await fsp.writeFile(path.join(root, 'bg.js'), 'console.log("v2");\n');
  await firstStartedPromise;

  await fsp.writeFile(path.join(root, 'bg.js'), 'console.log("v3");\n');
  await delay(120);
  releaseFirst();

  await withTimeout(secondFinishedPromise, 3000, 'watcher did not rescan after the in-progress change');

  assert.equal(diffs.length, 2);
  assert.deepEqual(diffs[0].modified, ['bg.js']);
  assert.deepEqual(diffs[1].modified, ['bg.js']);
});

test('watcher falls back to polling when fs.watch is unavailable', async (t) => {
  const root = await createExtension();
  const changes = [];
  let fallbackError = null;
  let watcher;
  t.after(async () => {
    await watcher?.close();
    await fsp.rm(root, { recursive: true, force: true });
  });

  const baseline = await scanExtension(root);
  watcher = new ExtensionWatcher(root, {
    debounceMs: 20,
    pollIntervalMs: 30,
    baseline,
    watchImpl: () => {
      throw new Error('fs.watch unavailable');
    },
    onFallback: (error) => {
      fallbackError = error;
    },
    onChange: (diff) => {
      changes.push(diff);
    },
  });
  await watcher.start();

  assert.equal(fallbackError?.message, 'fs.watch unavailable');
  await fsp.writeFile(path.join(root, 'bg.js'), 'console.log("polled change");\n');
  await waitFor(() => changes.length > 0, { timeout: 2000, description: 'polling fallback change' });
  assert.deepEqual(changes[0].modified, ['bg.js']);
});
