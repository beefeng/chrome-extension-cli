import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const IGNORED_DIR_NAMES = new Set([
  '.git',
  '.hg',
  '.svn',
  '.idea',
  '.vscode',
  'node_modules',
]);

const IGNORED_FILE_NAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
]);

export function isIgnoredRelativePath(relativePath) {
  const normalized = String(relativePath).replaceAll('\\', '/').replace(/^\.\//, '');
  if (!normalized) {
    return false;
  }

  const parts = normalized.split('/').filter(Boolean);
  if (parts.some((part) => IGNORED_DIR_NAMES.has(part))) {
    return true;
  }

  const name = parts[parts.length - 1];
  if (IGNORED_FILE_NAMES.has(name)) {
    return true;
  }
  if (name.startsWith('.#') || name.endsWith('~')) {
    return true;
  }
  return /\.(?:sw[opx]|tmp)$/i.test(name);
}

async function hashFile(filePath) {
  const hash = crypto.createHash('sha256');
  try {
    const stream = fs.createReadStream(filePath);
    for await (const chunk of stream) {
      hash.update(chunk);
    }
    return hash.digest('hex');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    return `unreadable:${error.code || 'ERR'}`;
  }
}

function computeDigest(files) {
  const hash = crypto.createHash('sha256');
  for (const [relativePath, contentHash] of files) {
    hash.update(relativePath);
    hash.update('\0');
    hash.update(contentHash);
    hash.update('\n');
  }
  return hash.digest('hex');
}

export async function scanExtension(rootDir) {
  const files = new Map();
  const visitedDirs = new Set();

  async function walk(absoluteDir, relativeDir) {
    let realDir;
    try {
      realDir = await fsp.realpath(absoluteDir);
    } catch (error) {
      if (error.code === 'ENOENT') {
        return;
      }
      throw error;
    }

    if (visitedDirs.has(realDir)) {
      return;
    }
    visitedDirs.add(realDir);

    let entries;
    try {
      entries = await fsp.readdir(absoluteDir, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') {
        return;
      }
      throw error;
    }

    entries.sort((left, right) => left.name.localeCompare(right.name, 'en'));

    for (const entry of entries) {
      const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (isIgnoredRelativePath(relativePath)) {
        continue;
      }

      const absolutePath = path.join(absoluteDir, entry.name);
      let stats;
      try {
        stats = await fsp.stat(absolutePath);
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ELOOP') {
          continue;
        }
        throw error;
      }

      if (stats.isDirectory()) {
        await walk(absolutePath, relativePath);
      } else if (stats.isFile()) {
        const contentHash = await hashFile(absolutePath);
        if (contentHash !== null) {
          files.set(relativePath, contentHash);
        }
      }
    }
  }

  await walk(rootDir, '');

  return {
    rootDir,
    files,
    fileCount: files.size,
    digest: computeDigest(files),
  };
}

export function diffSnapshots(previous, next) {
  const added = [];
  const modified = [];
  const removed = [];

  for (const [relativePath, contentHash] of next.files) {
    const oldHash = previous.files.get(relativePath);
    if (oldHash === undefined) {
      added.push(relativePath);
    } else if (oldHash !== contentHash) {
      modified.push(relativePath);
    }
  }

  for (const relativePath of previous.files.keys()) {
    if (!next.files.has(relativePath)) {
      removed.push(relativePath);
    }
  }

  const count = added.length + modified.length + removed.length;
  return {
    changed: count > 0,
    added,
    modified,
    removed,
    count,
  };
}

export function describeChanges(diff) {
  const names = [...diff.modified, ...diff.added, ...diff.removed];
  if (names.length <= 3) {
    return names.join(', ');
  }
  return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more (${names.length} files)`;
}
