import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  defaultProfileDirForExtension,
  expandHome,
  getProfilesBaseDir,
  getStateHomeDir,
  probeDebugEndpoint,
  readDevToolsActivePort,
  resolveAttachBrowser,
} from './chrome.js';
import { CliError } from './errors.js';

export function getSessionsDir() {
  return path.join(getStateHomeDir(), 'sessions');
}

function canonicalPath(value) {
  if (!value) {
    return '';
  }
  const resolved = path.resolve(expandHome(value));
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function samePath(left, right) {
  if (!left || !right) {
    return false;
  }
  const a = canonicalPath(left);
  const b = canonicalPath(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export async function registerSession({
  port,
  wsUrl,
  httpUrl,
  profileDir = null,
  extensionId = null,
  extensionName = null,
  extensionDir = null,
  pid = process.pid,
}) {
  const sessionsDir = getSessionsDir();
  await fsp.mkdir(sessionsDir, { recursive: true });

  const keySource = `${port}:${profileDir || ''}:${extensionDir || ''}:${pid}`;
  const fileName = `${crypto.createHash('sha256').update(keySource).digest('hex').slice(0, 12)}.json`;
  const filePath = path.join(sessionsDir, fileName);

  const payload = {
    pid,
    port,
    wsUrl,
    httpUrl: httpUrl || (port ? `http://127.0.0.1:${port}` : null),
    profileDir: profileDir ? canonicalPath(profileDir) : null,
    extensionId,
    extensionName,
    extensionDir: extensionDir ? canonicalPath(extensionDir) : null,
    startedAt: new Date().toISOString(),
  };

  try {
    await fsp.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  } catch {
    return async () => {};
  }

  return async () => {
    try {
      await fsp.rm(filePath, { force: true });
    } catch {
    }
  };
}

export async function listActiveSessions() {
  const candidatesByPort = new Map();

  // 1. Read registered session files
  const sessionsDir = getSessionsDir();
  let sessionEntries = [];
  try {
    sessionEntries = await fsp.readdir(sessionsDir, { withFileTypes: true });
  } catch {
  }

  await Promise.all(
    sessionEntries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map(async (entry) => {
        const filePath = path.join(sessionsDir, entry.name);
        try {
          const data = JSON.parse(await fsp.readFile(filePath, 'utf8'));
          if (!Number.isInteger(data?.port)) {
            await fsp.rm(filePath, { force: true }).catch(() => {});
            return;
          }
          const probed = await probeDebugEndpoint(data.port);
          if (!probed) {
            await fsp.rm(filePath, { force: true }).catch(() => {});
            return;
          }
          candidatesByPort.set(data.port, {
            ...data,
            wsUrl: probed.wsUrl,
            httpUrl: probed.httpUrl,
            browser: probed.browser,
            source: 'session',
          });
        } catch {
          await fsp.rm(filePath, { force: true }).catch(() => {});
        }
      }),
  );

  // 2. Scan managed profile dirs for live DevToolsActivePort files
  const profilesDir = getProfilesBaseDir();
  let profileEntries = [];
  try {
    profileEntries = await fsp.readdir(profilesDir, { withFileTypes: true });
  } catch {
  }

  await Promise.all(
    profileEntries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const profileDir = path.join(profilesDir, entry.name);
        const portInfo = await readDevToolsActivePort(path.join(profileDir, 'DevToolsActivePort'));
        if (!portInfo || candidatesByPort.has(portInfo.port)) {
          return;
        }
        const probed = await probeDebugEndpoint(portInfo.port);
        if (!probed) {
          return;
        }
        candidatesByPort.set(portInfo.port, {
          pid: null,
          port: portInfo.port,
          wsUrl: probed.wsUrl,
          httpUrl: probed.httpUrl,
          browser: probed.browser,
          profileDir: canonicalPath(profileDir),
          extensionId: null,
          extensionName: null,
          extensionDir: null,
          startedAt: null,
          source: 'profile',
        });
      }),
  );

  return [...candidatesByPort.values()].sort((left, right) => {
    const leftTime = left.startedAt ? Date.parse(left.startedAt) : 0;
    const rightTime = right.startedAt ? Date.parse(right.startedAt) : 0;
    return rightTime - leftTime;
  });
}

async function resolveFromProfileDir(profileDir) {
  const resolved = canonicalPath(profileDir);
  const portInfo = await readDevToolsActivePort(path.join(resolved, 'DevToolsActivePort'));
  if (!portInfo) {
    throw new CliError(`配置目录中未找到运行中的 Chrome 调试端口：${resolved}`);
  }
  const probed = await probeDebugEndpoint(portInfo.port);
  if (!probed) {
    throw new CliError(`配置目录对应的 Chrome 调试端口已失效（${portInfo.port}）：${resolved}`);
  }
  return {
    wsUrl: probed.wsUrl,
    httpUrl: probed.httpUrl,
    port: probed.port,
    label: `127.0.0.1:${probed.port}`,
    profileDir: resolved,
    extensionId: null,
    extensionDir: null,
  };
}

export async function resolveRunningBrowser({ attach = null, profile = null, dir = null } = {}) {
  if (attach !== null && attach !== undefined) {
    const resolved = await resolveAttachBrowser(attach);
    let port = null;
    try {
      const parsed = new URL(resolved.wsUrl);
      port = parsed.port ? Number(parsed.port) : null;
    } catch {
    }
    return {
      wsUrl: resolved.wsUrl,
      httpUrl: port ? `http://127.0.0.1:${port}` : null,
      port,
      label: resolved.label,
      profileDir: null,
      extensionId: null,
      extensionDir: dir ? canonicalPath(dir) : null,
    };
  }

  if (profile) {
    return resolveFromProfileDir(profile);
  }

  const activeSessions = await listActiveSessions();

  if (dir) {
    const realDir = canonicalPath(dir);
    const matching = activeSessions.find((session) => samePath(session.extensionDir, realDir));
    if (matching) {
      return {
        wsUrl: matching.wsUrl,
        httpUrl: matching.httpUrl,
        port: matching.port,
        label: `127.0.0.1:${matching.port}`,
        profileDir: matching.profileDir,
        extensionId: matching.extensionId,
        extensionDir: matching.extensionDir,
      };
    }

    const defaultProfile = defaultProfileDirForExtension(realDir);
    const portInfo = await readDevToolsActivePort(path.join(defaultProfile, 'DevToolsActivePort'));
    if (portInfo) {
      const probed = await probeDebugEndpoint(portInfo.port);
      if (probed) {
        return {
          wsUrl: probed.wsUrl,
          httpUrl: probed.httpUrl,
          port: probed.port,
          label: `127.0.0.1:${probed.port}`,
          profileDir: defaultProfile,
          extensionId: null,
          extensionDir: realDir,
        };
      }
    }
  }

  if (activeSessions.length === 1) {
    const session = activeSessions[0];
    return {
      wsUrl: session.wsUrl,
      httpUrl: session.httpUrl,
      port: session.port,
      label: `127.0.0.1:${session.port}`,
      profileDir: session.profileDir,
      extensionId: session.extensionId,
      extensionDir: session.extensionDir,
    };
  }

  if (activeSessions.length > 1) {
    const lines = activeSessions.map((session) => {
      const name = session.extensionName ? ` ${session.extensionName}` : '';
      const extDir = session.extensionDir ? ` (${session.extensionDir})` : '';
      return `  - 端口 ${session.port}${name}${extDir}`;
    });
    throw new CliError(
      `检测到多个运行中的 Chrome 实例，请使用 --attach <端口> 或指定扩展目录：\n${lines.join('\n')}`,
    );
  }

  // Fallback convenience: probe default remote debugging port 9222
  const defaultPort = await probeDebugEndpoint(9222);
  if (defaultPort) {
    return {
      wsUrl: defaultPort.wsUrl,
      httpUrl: defaultPort.httpUrl,
      port: 9222,
      label: '127.0.0.1:9222',
      profileDir: null,
      extensionId: null,
      extensionDir: dir ? canonicalPath(dir) : null,
    };
  }

  throw new CliError(
    '未找到运行中的 Chrome 调试实例。\n请先运行 `chrome-cli <扩展目录>` 启动会话，或使用 `--attach <端口>` 连接已开启远程调试端口的 Chrome。',
  );
}
