import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CliError, errorMessage } from '../utils/errors.js';
import { canonicalPath, delay, expandHome } from '../utils/fs.js';

export { delay, expandHome };

function isExecutable(filePath) {
  try {
    const stats = fs.statSync(filePath);
    if (!stats.isFile()) {
      return false;
    }
    fs.accessSync(filePath, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findInPath(binaryName) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];

  for (const dir of dirs) {
    for (const extension of extensions) {
      const candidate = path.join(dir, binaryName + extension);
      if (isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function findChrome(explicitPath) {
  const configured = explicitPath ?? process.env.CHROME_PATH;
  if (configured) {
    const resolved = path.resolve(expandHome(configured));
    if (!isExecutable(resolved)) {
      throw new CliError(`Chrome executable does not exist or is not executable: ${resolved}\nCheck --chrome or the CHROME_PATH environment variable.`);
    }
    return resolved;
  }

  const candidates = [];

  if (process.platform === 'darwin') {
    const homeApplications = path.join(os.homedir(), 'Applications');
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      path.join(homeApplications, 'Google Chrome.app/Contents/MacOS/Google Chrome'),
      path.join(homeApplications, 'Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary'),
      path.join(homeApplications, 'Chromium.app/Contents/MacOS/Chromium'),
    );
  } else if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
    for (const root of roots) {
      candidates.push(
        path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(root, 'Chromium', 'Application', 'chrome.exe'),
      );
    }
  } else {
    for (const binaryName of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
      const found = findInPath(binaryName);
      if (found) {
        return found;
      }
    }
  }

  for (const candidate of candidates) {
    if (isExecutable(candidate)) {
      return candidate;
    }
  }

  throw new CliError('Chrome/Chromium not found. Pass --chrome <path> or set the CHROME_PATH environment variable.');
}

function defaultChromeProfileDirs() {
  const dirs = [];
  if (process.platform === 'darwin') {
    dirs.push(path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome'));
  } else if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data'));
  } else if (process.platform !== 'win32') {
    dirs.push(
      path.join(os.homedir(), '.config', 'google-chrome'),
      path.join(os.homedir(), '.config', 'chromium'),
    );
  }
  return dirs;
}

async function canonicalizeCandidate(filePath) {
  const resolved = path.resolve(filePath);
  try {
    return await fsp.realpath(resolved);
  } catch {
  }
  const parent = path.dirname(resolved);
  try {
    const realParent = await fsp.realpath(parent);
    return path.join(realParent, path.basename(resolved));
  } catch {
    return resolved;
  }
}

function isInsideOrEqualCanonical(child, parent) {
  const canonicalChild = canonicalPath(child);
  const canonicalParent = canonicalPath(parent);
  const relative = process.platform === 'win32'
    ? path.relative(canonicalParent.toLowerCase(), canonicalChild.toLowerCase())
    : path.relative(canonicalParent, canonicalChild);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function isPathInside(child, parent) {
  const relative = process.platform === 'win32'
    ? path.relative(parent.toLowerCase(), child.toLowerCase())
    : path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export async function readDevToolsActivePort(portFile) {
  try {
    const content = await fsp.readFile(portFile, 'utf8');
    const [firstLine = '', secondLine = ''] = content.trim().split(/\r?\n/);
    const port = Number(firstLine);
    const wsPath = secondLine.trim();
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !wsPath) {
      return null;
    }
    return { port, wsPath };
  } catch {
    return null;
  }
}

export function getStateHomeDir() {
  if (process.env.CHROME_EXTENSION_CLI_HOME) {
    return path.resolve(expandHome(process.env.CHROME_EXTENSION_CLI_HOME));
  }
  return path.join(os.homedir(), '.chrome-extension-cli');
}

export function getProfilesBaseDir() {
  return path.join(getStateHomeDir(), 'profiles');
}

export function defaultProfileDirForExtension(realExtensionDir) {
  const baseName = path.basename(realExtensionDir).replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 40) || 'extension';
  const hash = crypto.createHash('sha256').update(realExtensionDir).digest('hex').slice(0, 8);
  return path.join(getProfilesBaseDir(), `${baseName}-${hash}`);
}

export async function isDebugEndpointAlive(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(700),
    });
    if (!response.ok) {
      return false;
    }
    const info = await response.json();
    return typeof info.webSocketDebuggerUrl === 'string';
  } catch {
    return false;
  }
}

export async function probeDebugEndpoint(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(700),
    });
    if (!response.ok) {
      return null;
    }
    const info = await response.json();
    if (typeof info.webSocketDebuggerUrl !== 'string') {
      return null;
    }
    return {
      port,
      wsUrl: info.webSocketDebuggerUrl,
      httpUrl: `http://127.0.0.1:${port}`,
      browser: info.Browser || info.product || 'Chrome',
    };
  } catch {
    return null;
  }
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matchChromeUrlPattern(pattern, targetUrl) {
  if (!pattern || !targetUrl) {
    return false;
  }
  const trimmed = String(pattern).trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed === '<all_urls>' || trimmed === '*' || trimmed === 'all') {
    return /^(?:https?|file|ftp):\/\//i.test(targetUrl);
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(targetUrl);
  } catch {
    return false;
  }

  const matchPattern = /^(\*|https?|file|ftp):\/\/([^/]+)(\/.*)$/i.exec(trimmed);
  if (matchPattern) {
    const [, schemePattern, hostPattern, pathPattern] = matchPattern;
    const scheme = parsedUrl.protocol.replace(/:$/, '').toLowerCase();
    if (schemePattern === '*') {
      if (scheme !== 'http' && scheme !== 'https') {
        return false;
      }
    } else if (scheme !== schemePattern.toLowerCase()) {
      return false;
    }

    const host = parsedUrl.hostname.toLowerCase();
    const normalizedHostPattern = hostPattern.toLowerCase();
    if (normalizedHostPattern !== '*') {
      if (normalizedHostPattern.startsWith('*.')) {
        const suffix = normalizedHostPattern.slice(2);
        if (host !== suffix && !host.endsWith(`.${suffix}`)) {
          return false;
        }
      } else {
        const [expectedHost, expectedPort] = normalizedHostPattern.split(':');
        if (host !== expectedHost) {
          return false;
        }
        if (expectedPort && parsedUrl.port !== expectedPort) {
          return false;
        }
      }
    }

    const pathRegex = new RegExp(`^${pathPattern.split('*').map(escapeRegex).join('.*')}$`);
    const urlPathWithSearch = `${parsedUrl.pathname}${parsedUrl.search}`;
    return pathRegex.test(parsedUrl.pathname) || pathRegex.test(urlPathWithSearch);
  }

  if (trimmed.includes('*')) {
    const regex = new RegExp(`^${trimmed.split('*').map(escapeRegex).join('.*')}$`, 'i');
    return regex.test(targetUrl);
  }
  return targetUrl.toLowerCase().includes(trimmed.toLowerCase());
}

export function parseAttachEndpoint(raw = '9222') {
  const value = String(raw).trim();
  if (!value) {
    throw new CliError('--attach requires a port or URL');
  }

  if (/^\d+$/.test(value)) {
    const port = Number(value);
    if (port < 1 || port > 65535) {
      throw new CliError(`--attach port out of range: ${value}`);
    }
    return { baseUrl: `http://127.0.0.1:${port}`, wsUrl: null, label: `127.0.0.1:${port}` };
  }

  if (/^wss?:\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new CliError(`Invalid --attach URL: ${value}`);
    }
    return { baseUrl: null, wsUrl: url.toString(), label: url.host };
  }

  let normalized = value;
  if (!/^https?:\/\//i.test(normalized)) {
    if (!/^[^\s/:]+:\d+$/.test(normalized)) {
      throw new CliError(`Invalid --attach address: ${value}\nUse a port (e.g. 9222), host:port, or http(s)://host:port.`);
    }
    normalized = `http://${normalized}`;
  }

  let url;
  try {
    url = new URL(normalized);
  } catch {
    throw new CliError(`Invalid --attach address: ${value}`);
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new CliError(`--attach HTTP address must not contain a path: ${value}`);
  }
  if (!url.port && url.protocol === 'http:') {
    url.port = '9222';
  }
  return { baseUrl: url.origin, wsUrl: null, label: url.host };
}

export async function resolveAttachBrowser(raw) {
  const endpoint = parseAttachEndpoint(raw);
  if (endpoint.wsUrl) {
    return { wsUrl: endpoint.wsUrl, label: endpoint.label };
  }

  let response;
  try {
    response = await fetch(`${endpoint.baseUrl}/json/version`, {
      signal: AbortSignal.timeout(3000),
    });
  } catch (error) {
    const cause = error?.cause;
    const detail = cause?.code || cause?.message;
    const reason = detail ? `${errorMessage(error)} (${detail})` : errorMessage(error);
    throw new CliError(
      `Failed to connect to existing Chrome (${endpoint.label}): ${reason}\nEnsure Chrome is running with --remote-debugging-port enabled.`,
      { cause: error },
    );
  }

  if (!response.ok) {
    throw new CliError(`Failed to connect to existing Chrome (${endpoint.label}): /json/version returned HTTP ${response.status}`);
  }

  let info;
  try {
    info = await response.json();
  } catch {
    throw new CliError(`Existing Chrome (${endpoint.label}) returned an invalid /json/version response`);
  }

  if (!info.webSocketDebuggerUrl) {
    throw new CliError(`Existing Chrome (${endpoint.label}) did not return webSocketDebuggerUrl`);
  }
  return { wsUrl: info.webSocketDebuggerUrl, label: endpoint.label };
}

export async function prepareProfile({ profileOption, fresh = false, extensionDir, realExtensionDir }) {
  if (fresh) {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'chrome-extension-cli-'));
    return { dir, ephemeral: true };
  }

  const candidate = profileOption
    ? path.resolve(expandHome(profileOption))
    : defaultProfileDirForExtension(realExtensionDir);

  const canonicalCandidate = await canonicalizeCandidate(candidate);
  if (defaultChromeProfileDirs().some((dir) => isInsideOrEqualCanonical(canonicalCandidate, dir))) {
    throw new CliError(
      `Cannot use Chrome's default user data directory as --profile: ${candidate}\nChrome 136+ forbids remote debugging on the default profile. Use a separate directory (e.g. --profile ~/.chrome-extension-cli/attach-profile) or --fresh.`,
    );
  }

  const canonicalExtensionDir = await canonicalizeCandidate(extensionDir);
  if (isPathInside(canonicalCandidate, canonicalExtensionDir)) {
    throw new CliError(
      `Profile directory cannot be inside the extension directory: ${candidate}\nChrome writes runtime files into the profile directory, which would trigger infinite reloads.`,
    );
  }

  try {
    await fsp.mkdir(candidate, { recursive: true });
  } catch (error) {
    throw new CliError(`Failed to create profile directory (${candidate}): ${errorMessage(error)}`, { cause: error });
  }

  const activePort = await readDevToolsActivePort(path.join(candidate, 'DevToolsActivePort'));
  if (activePort && await isDebugEndpointAlive(activePort.port)) {
    throw new CliError(
      `Profile directory is already in use by another Chrome instance (DevTools port ${activePort.port}).\nUse --attach ${activePort.port} to reuse it, or use --fresh / --profile to start a separate instance.\nProfile directory: ${candidate}`,
    );
  }

  return { dir: candidate, ephemeral: false };
}

function formatExit(exitResult) {
  if (exitResult.signal) {
    return `signal ${exitResult.signal}`;
  }
  return `exit code ${exitResult.code}`;
}

function summarizeStderr(buffer) {
  const lines = buffer
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line &&
      !line.includes('CVDisplayLinkCreateWithCGDisplay failed') &&
      !line.startsWith('Trying to load the allocator'));
  return lines.slice(-8).map((line) => line.slice(0, 300)).join('\n');
}

function resolvesWithin(promise, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
    }, timeoutMs);

    Promise.resolve(promise).then(
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(true);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(false);
        }
      },
    );
  });
}

export async function launchChrome({
  chromePath,
  extensionDir,
  profileDir,
  headless = false,
  debug = false,
  port = 0,
}) {
  const portFile = path.join(profileDir, 'DevToolsActivePort');
  await fsp.mkdir(profileDir, { recursive: true });

  const activePort = await readDevToolsActivePort(portFile);
  if (activePort && await isDebugEndpointAlive(activePort.port)) {
    throw new CliError(
      `Profile directory is already in use by another Chrome instance (DevTools port ${activePort.port}).\nUse --attach ${activePort.port} to reuse it, or use --fresh / --profile to start a separate instance.\nProfile directory: ${profileDir}`,
    );
  }

  await fsp.rm(portFile, { force: true });

  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    `--load-extension=${extensionDir}`,
  ];
  if (headless) {
    args.push('--headless=new');
  }
  args.push('about:blank');

  let child;
  try {
    child = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (error) {
    throw new CliError(`Failed to launch Chrome: ${errorMessage(error)}`, { cause: error });
  }

  let spawnError = null;
  child.on('error', (error) => {
    spawnError = error;
  });

  let stderrTail = '';
  if (child.stderr) {
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      if (debug) {
        process.stderr.write(chunk);
      }
      stderrTail += chunk;
      if (stderrTail.length > 12000) {
        stderrTail = stderrTail.slice(-12000);
      }
    });
  }

  let exited = false;
  let exitResult = null;
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exited = true;
      exitResult = { code, signal };
      resolve(exitResult);
    });
  });

  const deadline = Date.now() + 15000;
  let portInfo = null;

  while (Date.now() < deadline) {
    if (spawnError) {
      throw new CliError(`Failed to launch Chrome (${chromePath}): ${spawnError.message}`, { cause: spawnError });
    }
    if (exited) {
      const details = summarizeStderr(stderrTail);
      throw new CliError(
        `Chrome exited immediately after launch (${formatExit(exitResult)}).\nThe profile directory may be locked by another Chrome process, or Chrome failed to start in this environment.\nProfile directory: ${profileDir}${details ? `\nChrome output:\n${details}` : ''}`,
      );
    }

    portInfo = await readDevToolsActivePort(portFile);
    if (portInfo) {
      break;
    }
    await delay(50);
  }

  if (!portInfo) {
    try {
      child.kill('SIGTERM');
    } catch {
    }
    await resolvesWithin(exitPromise, 1500);
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
      }
    }
    const details = summarizeStderr(stderrTail);
    throw new CliError(
      `Timed out waiting for Chrome debug port (15s).\nProfile directory: ${profileDir}${details ? `\nChrome output:\n${details}` : ''}`,
    );
  }

  const wsPath = portInfo.wsPath.startsWith('/') ? portInfo.wsPath : `/${portInfo.wsPath}`;
  return {
    child,
    exitPromise,
    port: portInfo.port,
    httpUrl: `http://127.0.0.1:${portInfo.port}`,
    wsUrl: `ws://127.0.0.1:${portInfo.port}${wsPath}`,
  };
}

export async function closeChromeProcess(handle, client) {
  const { child, exitPromise } = handle;
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  let closeRequested = false;
  if (client && !client.closed && client.socket?.readyState === 1) {
    try {
      client.send('Browser.close', {}, { timeoutMs: 2000 }).catch(() => {});
      closeRequested = true;
    } catch {
    }
  }

  if (closeRequested && await resolvesWithin(exitPromise, 2500)) {
    return;
  }

  try {
    child.kill('SIGTERM');
  } catch {
  }
  if (await resolvesWithin(exitPromise, 1500)) {
    return;
  }

  try {
    child.kill('SIGKILL');
  } catch {
  }
  await resolvesWithin(exitPromise, 1000);
}
