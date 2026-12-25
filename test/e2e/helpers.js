import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome, readDevToolsActivePort } from '../../src/core/chrome.js';
import { delay } from '../../src/utils/fs.js';

export const binPath = fileURLToPath(new URL('../../bin/chrome-extension-cli.js', import.meta.url));

export function detectChromePath() {
  try {
    return findChrome();
  } catch {
    return null;
  }
}

export { delay };

export async function waitFor(predicate, { timeout = 15000, interval = 50, description = 'condition' } = {}) {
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

export function waitForExit(child, timeout = 10000) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for child process to exit'));
    }, timeout);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

export function runCli(args, { env = {} } = {}) {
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

export function spawnCli(args, { env = {} } = {}) {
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

export function waitForOutput(getText, needle, { from = 0, timeout = 15000 } = {}) {
  return waitFor(() => {
    const text = getText();
    const index = text.indexOf(needle, from);
    return index === -1 ? null : { index, end: index + needle.length };
  }, { timeout, description: `output "${needle}"` });
}

export async function stopCli(cli) {
  if (cli.child.exitCode === null && cli.child.signalCode === null) {
    cli.child.kill('SIGINT');
  }
  return waitForExit(cli.child, 10000);
}

export async function waitForBrowserWs(profileDir, child = null, getStderr = null) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      const stderr = getStderr ? getStderr().slice(-2000) : '';
      throw new Error(`Chrome exited early (code=${child.exitCode}, signal=${child.signalCode})\n${stderr}`);
    }
    const info = await readDevToolsActivePort(path.join(profileDir, 'DevToolsActivePort'));
    if (info) {
      const wsPath = info.wsPath.startsWith('/') ? info.wsPath : `/${info.wsPath}`;
      return {
        port: info.port,
        wsUrl: `ws://127.0.0.1:${info.port}${wsPath}`,
      };
    }
    await delay(50);
  }
  throw new Error('Timed out waiting for Chrome DevToolsActivePort');
}

export function waitForNdjsonEvent(getStdout, predicate, { timeout = 20000, description = 'NDJSON event' } = {}) {
  return waitFor(() => {
    const lines = getStdout().split('\n').filter(Boolean);
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (predicate(parsed)) return parsed;
      } catch {
      }
    }
    return null;
  }, { timeout, description });
}
