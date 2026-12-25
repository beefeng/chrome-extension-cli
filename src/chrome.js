import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CliError, errorMessage } from './errors.js';

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function expandHome(value) {
  if (value === '~') {
    return os.homedir();
  }
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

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
      throw new CliError(`Chrome 可执行文件不存在或不可执行：${resolved}\n请检查 --chrome 或环境变量 CHROME_PATH。`);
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

  throw new CliError('未找到 Chrome/Chromium。请使用 --chrome <路径> 或设置环境变量 CHROME_PATH。');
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

function canonicalizeExisting(filePath) {
  const resolved = path.resolve(filePath);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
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
  const canonicalChild = canonicalizeExisting(child);
  const canonicalParent = canonicalizeExisting(parent);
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
  if (process.env.CHROME_CLI_HOME) {
    return path.resolve(expandHome(process.env.CHROME_CLI_HOME));
  }
  return path.join(os.homedir(), '.chrome-cli');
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

  // Standard Chrome match pattern: <scheme>://<host><path>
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

  // Glob or substring fallback for user-supplied patterns
  if (trimmed.includes('*')) {
    const regex = new RegExp(`^${trimmed.split('*').map(escapeRegex).join('.*')}$`, 'i');
    return regex.test(targetUrl);
  }
  return targetUrl.toLowerCase().includes(trimmed.toLowerCase());
}

export function parseAttachEndpoint(raw = '9222') {
  const value = String(raw).trim();
  if (!value) {
    throw new CliError('--attach 需要一个端口或 URL');
  }

  if (/^\d+$/.test(value)) {
    const port = Number(value);
    if (port < 1 || port > 65535) {
      throw new CliError(`--attach 端口超出范围：${value}`);
    }
    return { baseUrl: `http://127.0.0.1:${port}`, wsUrl: null, label: `127.0.0.1:${port}` };
  }

  if (/^wss?:\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new CliError(`无效的 --attach 地址：${value}`);
    }
    return { baseUrl: null, wsUrl: url.toString(), label: url.host };
  }

  let normalized = value;
  if (!/^https?:\/\//i.test(normalized)) {
    if (!/^[^\s/:]+:\d+$/.test(normalized)) {
      throw new CliError(`无效的 --attach 地址：${value}\n请使用端口（如 9222）、host:port 或 http(s)://host:port。`);
    }
    normalized = `http://${normalized}`;
  }

  let url;
  try {
    url = new URL(normalized);
  } catch {
    throw new CliError(`无效的 --attach 地址：${value}`);
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new CliError(`--attach HTTP 地址不能包含路径：${value}`);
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
    const reason = detail ? `${errorMessage(error)}（${detail}）` : errorMessage(error);
    throw new CliError(
      `无法连接现有 Chrome（${endpoint.label}）：${reason}\n请确认 Chrome 已使用 --remote-debugging-port 启动，并保持运行。`,
      { cause: error },
    );
  }

  if (!response.ok) {
    throw new CliError(`无法连接现有 Chrome（${endpoint.label}）：/json/version 返回 HTTP ${response.status}`);
  }

  let info;
  try {
    info = await response.json();
  } catch {
    throw new CliError(`现有 Chrome（${endpoint.label}）返回了无效的 /json/version 响应`);
  }

  if (!info.webSocketDebuggerUrl) {
    throw new CliError(`现有 Chrome（${endpoint.label}）未返回 webSocketDebuggerUrl`);
  }
  return { wsUrl: info.webSocketDebuggerUrl, label: endpoint.label };
}

export async function prepareProfile({ profileOption, fresh = false, extensionDir, realExtensionDir }) {
  if (fresh) {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'chrome-cli-'));
    return { dir, ephemeral: true };
  }

  let candidate;
  if (profileOption) {
    candidate = path.resolve(expandHome(profileOption));
  } else {
    candidate = defaultProfileDirForExtension(realExtensionDir);
  }

  const canonicalCandidate = await canonicalizeCandidate(candidate);
  if (defaultChromeProfileDirs().some((dir) => isInsideOrEqualCanonical(canonicalCandidate, dir))) {
    throw new CliError(
      `不能把 Chrome 默认用户配置目录用作 --profile：${candidate}\nChrome 不允许对默认用户目录开启远程调试，请使用单独目录（例如 --profile ~/.chrome-cli/attach-profile）或 --fresh。`,
    );
  }

  const canonicalExtensionDir = await canonicalizeCandidate(extensionDir);
  if (isPathInside(canonicalCandidate, canonicalExtensionDir)) {
    throw new CliError(
      `配置目录不能位于扩展目录内部：${candidate}\n否则 Chrome 会向扩展目录写入文件并触发无限重载。`,
    );
  }

  try {
    await fsp.mkdir(candidate, { recursive: true });
  } catch (error) {
    throw new CliError(`无法创建配置目录（${candidate}）：${errorMessage(error)}`, { cause: error });
  }

  const activePort = await readDevToolsActivePort(path.join(candidate, 'DevToolsActivePort'));
  if (activePort && await isDebugEndpointAlive(activePort.port)) {
    throw new CliError(
      `配置目录正在被另一个 Chrome 实例使用（DevTools 端口 ${activePort.port}）。\n可以改用 --attach ${activePort.port} 继续使用该实例，或使用 --fresh / --profile 另开实例。\n配置目录：${candidate}`,
    );
  }

  return { dir: candidate, ephemeral: false };
}

function formatExit(exitResult) {
  if (exitResult.signal) {
    return `信号 ${exitResult.signal}`;
  }
  return `退出码 ${exitResult.code}`;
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
      `配置目录正在被另一个 Chrome 实例使用（DevTools 端口 ${activePort.port}）。\n可以改用 --attach ${activePort.port} 继续使用该实例，或使用 --fresh / --profile 另开实例。\n配置目录：${profileDir}`,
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
    throw new CliError(`无法启动 Chrome：${errorMessage(error)}`, { cause: error });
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
      throw new CliError(`无法启动 Chrome（${chromePath}）：${spawnError.message}`, { cause: spawnError });
    }
    if (exited) {
      const details = summarizeStderr(stderrTail);
      throw new CliError(
        `Chrome 启动后立即退出（${formatExit(exitResult)}）。\n配置目录可能正被另一个 Chrome 进程占用，或当前环境无法启动 Chrome。\n配置目录：${profileDir}${details ? `\nChrome 输出：\n${details}` : ''}`,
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
      `等待 Chrome 调试端口超时（15 秒）。\n配置目录：${profileDir}${details ? `\nChrome 输出：\n${details}` : ''}`,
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
