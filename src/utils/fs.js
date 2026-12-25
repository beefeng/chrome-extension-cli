import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const delay = sleep;

export function expandHome(value) {
  if (value === '~') {
    return os.homedir();
  }
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

export function canonicalPath(filePath) {
  if (!filePath) {
    return '';
  }
  const resolved = path.resolve(expandHome(filePath));
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

export function samePath(left, right) {
  if (!left || !right) {
    return false;
  }
  const a = canonicalPath(left);
  const b = canonicalPath(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function formatUserPath(targetPath) {
  const home = os.homedir();
  if (targetPath === home) {
    return '~';
  }
  if (targetPath.startsWith(home + path.sep)) {
    return `~${path.sep}${path.relative(home, targetPath)}`;
  }
  return targetPath;
}

export function timeStamp(date = new Date()) {
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}
