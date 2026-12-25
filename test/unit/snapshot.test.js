import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  describeChanges,
  diffSnapshots,
  isIgnoredRelativePath,
  scanExtension,
} from '../../src/watch/snapshot.js';

async function createFixture() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'chrome-extension-cli-snapshot-'));
  await fsp.mkdir(path.join(root, 'assets'), { recursive: true });
  await fsp.mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
  await fsp.writeFile(path.join(root, 'manifest.json'), '{"manifest_version":3,"name":"Snap"}\n');
  await fsp.writeFile(path.join(root, 'bg.js'), 'console.log("v1");\n');
  await fsp.writeFile(path.join(root, 'assets', 'icon.txt'), 'icon\n');
  await fsp.writeFile(path.join(root, 'node_modules', 'pkg', 'index.js'), 'ignored\n');
  await fsp.writeFile(path.join(root, '.DS_Store'), 'ignored\n');
  await fsp.writeFile(path.join(root, 'draft.tmp'), 'ignored\n');
  await fsp.writeFile(path.join(root, 'backup~'), 'ignored\n');
  await fsp.writeFile(path.join(root, '.manifest.swp'), 'ignored\n');
  return root;
}

test('isIgnoredRelativePath filters dependencies, VCS files, and editor temp files', () => {
  const ignored = [
    '.git/index',
    'node_modules/pkg/index.js',
    'src/.DS_Store',
    'src/Thumbs.db',
    'draft.tmp',
    'bg.js~',
    '.#bg.js',
    'src/.bg.js.swp',
    'src/bg.js.swo',
    'src/bg.js.swx',
  ];
  for (const relativePath of ignored) {
    assert.equal(isIgnoredRelativePath(relativePath), true, relativePath);
  }

  const kept = [
    'manifest.json',
    'bg.js',
    'src/content.js',
    'assets/tmp/keep.txt',
    'assets/icon.png',
    'swipe.js',
  ];
  for (const relativePath of kept) {
    assert.equal(isIgnoredRelativePath(relativePath), false, relativePath);
  }
});

test('scanExtension hashes only relevant files', async (t) => {
  const root = await createFixture();
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const snapshot = await scanExtension(root);
  assert.equal(snapshot.fileCount, 3);
  assert.deepEqual([...snapshot.files.keys()], ['assets/icon.txt', 'bg.js', 'manifest.json']);
  assert.match(snapshot.digest, /^[0-9a-f]{64}$/);
  assert.match(snapshot.files.get('bg.js'), /^[0-9a-f]{64}$/);

  await fsp.appendFile(path.join(root, 'node_modules', 'pkg', 'index.js'), 'more\n');
  await fsp.appendFile(path.join(root, 'draft.tmp'), 'more\n');
  const ignoredChange = await scanExtension(root);
  assert.equal(ignoredChange.digest, snapshot.digest);
  assert.equal(diffSnapshots(snapshot, ignoredChange).changed, false);
});

test('diffSnapshots detects content changes, additions, and removals', async (t) => {
  const root = await createFixture();
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const initial = await scanExtension(root);

  const future = new Date(Date.now() + 10_000);
  await fsp.utimes(path.join(root, 'bg.js'), future, future);
  const touched = await scanExtension(root);
  assert.equal(touched.digest, initial.digest);
  assert.equal(diffSnapshots(initial, touched).changed, false);

  await fsp.writeFile(path.join(root, 'bg.js'), 'console.log("v2");\n');
  await fsp.writeFile(path.join(root, 'content.js'), 'document.body.dataset.ready = "1";\n');
  await fsp.rm(path.join(root, 'assets', 'icon.txt'));

  const changed = await scanExtension(root);
  const diff = diffSnapshots(initial, changed);
  assert.equal(diff.changed, true);
  assert.deepEqual(diff.added, ['content.js']);
  assert.deepEqual(diff.modified, ['bg.js']);
  assert.deepEqual(diff.removed, ['assets/icon.txt']);
  assert.equal(diff.count, 3);
  assert.notEqual(changed.digest, initial.digest);
});

test('scanExtension does not follow directory symlink loops', async (t) => {
  if (process.platform === 'win32') {
    t.skip('symlink creation requires extra privileges on Windows');
    return;
  }

  const root = await createFixture();
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  await fsp.symlink(root, path.join(root, 'assets', 'loop'), 'dir');

  const snapshot = await scanExtension(root);
  assert.equal(snapshot.fileCount, 3);
});

test('describeChanges summarizes large change sets', () => {
  assert.equal(
    describeChanges({ modified: ['a.js'], added: [], removed: [] }),
    'a.js',
  );
  assert.equal(
    describeChanges({ modified: ['a.js', 'b.js'], added: ['c.js'], removed: ['d.js'] }),
    'a.js, b.js, c.js and 1 more (4 files)',
  );
});
