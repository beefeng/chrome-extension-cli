import fsp from 'node:fs/promises';
import path from 'node:path';
import { CliError, errorMessage } from '../utils/errors.js';
import { sleep } from '../utils/fs.js';

export function formatRemoteObject(remoteObject) {
  if (!remoteObject || typeof remoteObject !== 'object') {
    return String(remoteObject);
  }
  if (remoteObject.type === 'undefined') {
    return 'undefined';
  }
  if (remoteObject.subtype === 'null') {
    return 'null';
  }
  if ('value' in remoteObject) {
    if (typeof remoteObject.value === 'string') {
      return remoteObject.value;
    }
    try {
      return JSON.stringify(remoteObject.value);
    } catch {
      return String(remoteObject.value);
    }
  }
  if (remoteObject.subtype === 'error' && remoteObject.description) {
    return remoteObject.description;
  }
  if (remoteObject.preview && Array.isArray(remoteObject.preview.properties)) {
    const props = remoteObject.preview.properties.map((prop) => {
      const value = prop.value !== undefined ? prop.value : (prop.subtype || prop.type || '');
      return remoteObject.preview.subtype === 'array' ? value : `${prop.name}: ${value}`;
    });
    const suffix = remoteObject.preview.overflow ? ', ...' : '';
    if (remoteObject.preview.subtype === 'array') {
      return `[${props.join(', ')}${suffix}]`;
    }
    return `{${props.join(', ')}${suffix}}`;
  }
  if (remoteObject.unserializableValue) {
    return remoteObject.unserializableValue;
  }
  if (remoteObject.description) {
    return remoteObject.description;
  }
  return `[${remoteObject.className || remoteObject.type || 'object'}]`;
}

export function formatStackTrace(stackTrace) {
  if (!stackTrace || !Array.isArray(stackTrace.callFrames)) {
    return [];
  }
  return stackTrace.callFrames.slice(0, 12).map((frame) => {
    const fn = frame.functionName || '(anonymous)';
    const line = typeof frame.lineNumber === 'number' ? frame.lineNumber + 1 : '';
    const col = typeof frame.columnNumber === 'number' ? frame.columnNumber + 1 : '';
    const loc = [frame.url, line, col].filter((part) => part !== '' && part !== undefined).join(':');
    return loc ? `${fn} (${loc})` : fn;
  });
}

export function formatTargetLabel(targetInfo, extensionId) {
  const url = targetInfo?.url || '';
  const type = targetInfo?.type || 'target';
  const extPrefix = extensionId ? `chrome-extension://${extensionId}/` : null;

  if (type === 'service_worker') {
    return 'sw';
  }
  if (type === 'background_page') {
    return 'background';
  }
  if (extPrefix && url.startsWith(extPrefix)) {
    const rel = url.slice(extPrefix.length).split(/[?#]/)[0] || 'extension';
    return rel;
  }
  if (type === 'page') {
    try {
      const parsed = new URL(url);
      return `page:${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
    } catch {
      return `page:${url.slice(0, 48)}`;
    }
  }
  return type;
}

export async function listTargets(client, extensionId = null) {
  const { targetInfos = [] } = await client.send('Target.getTargets');
  const extPrefix = extensionId ? `chrome-extension://${extensionId}/` : null;

  const serviceWorkers = [];
  const extensionPages = [];
  const webPages = [];

  for (const target of targetInfos) {
    const url = target.url || '';
    const entry = {
      targetId: target.targetId,
      type: target.type,
      url,
      title: target.title || '',
      attached: Boolean(target.attached),
    };
    if (extPrefix && url.startsWith(extPrefix)) {
      if (target.type === 'service_worker' || target.type === 'background_page' || target.type === 'worker') {
        serviceWorkers.push(entry);
      } else {
        extensionPages.push(entry);
      }
    } else if (target.type === 'page' && !url.startsWith('chrome://') && !url.startsWith('devtools://')) {
      webPages.push(entry);
    }
  }

  return {
    serviceWorkers,
    extensionPages,
    webPages,
    all: targetInfos.map((target) => ({
      targetId: target.targetId,
      type: target.type,
      url: target.url || '',
      title: target.title || '',
    })),
  };
}

export async function resolveTarget(client, { extensionId = null, selector = 'sw', manifestMetadata = null } = {}) {
  const normalized = String(selector || 'sw').trim();
  const lower = normalized.toLowerCase();
  const targets = await listTargets(client, extensionId);

  const byId = targets.all.find((item) => item.targetId === normalized);
  if (byId) {
    return byId;
  }

  if (lower === 'sw' || lower === 'service_worker' || lower === 'service-worker' || lower === 'background') {
    if (targets.serviceWorkers.length > 0) {
      return targets.serviceWorkers[0];
    }
    throw new CliError(
      'No running extension Service Worker or background page found (it may be inactive/idle, or the extension defines no background script).',
    );
  }

  if (lower === 'options' && manifestMetadata?.optionsPage) {
    const suffix = manifestMetadata.optionsPage.replace(/^\//, '');
    const found = targets.extensionPages.find((item) => item.url.includes(suffix));
    if (found) return found;
  }
  if (lower === 'sidepanel' && manifestMetadata?.sidePanelPath) {
    const suffix = manifestMetadata.sidePanelPath.replace(/^\//, '');
    const found = targets.extensionPages.find((item) => item.url.includes(suffix));
    if (found) return found;
  }
  if (lower === 'popup' && manifestMetadata?.popupPath) {
    const suffix = manifestMetadata.popupPath.replace(/^\//, '');
    const found = targets.extensionPages.find((item) => item.url.includes(suffix));
    if (found) return found;
  }

  if (lower === 'active' || lower === 'page' || lower === 'tab') {
    const nonBlank = targets.webPages.find((item) => item.url && item.url !== 'about:blank');
    if (nonBlank) {
      return nonBlank;
    }
    if (targets.webPages.length > 0) {
      return targets.webPages[0];
    }
    throw new CliError('No open web tab found. Open one first with `chrome-extension-cli open <url>`.');
  }

  const pools = [targets.extensionPages, targets.webPages, targets.serviceWorkers, targets.all];
  for (const pool of pools) {
    const match = pool.find((item) =>
      item.url.toLowerCase().includes(lower) ||
      item.title.toLowerCase().includes(lower));
    if (match) {
      return match;
    }
  }

  throw new CliError(`No target matching "${selector}" found. Run \`chrome-extension-cli status\` to list active targets.`);
}

function wrapEvalExpression(expression, awaitPromise) {
  if (!awaitPromise) {
    return expression;
  }
  const trimmed = String(expression || '').trim();
  if (/\bawait\b/.test(trimmed)) {
    return `(async () => {\nreturn (${trimmed});\n})()`;
  }
  return expression;
}

export async function evalInTarget(client, {
  targetId,
  expression,
  awaitPromise = true,
  timeoutMs = 15000,
}) {
  const attached = await client.send('Target.attachToTarget', {
    targetId,
    flatten: true,
  }, { timeoutMs: 5000 });
  const sessionId = attached.sessionId;
  if (!sessionId) {
    throw new CliError(`Failed to attach to target: ${targetId}`);
  }

  const runRaw = async (expr) => {
    try {
      return await client.send('Runtime.evaluate', {
        expression: expr,
        awaitPromise,
        returnByValue: true,
        userGesture: true,
      }, { sessionId, timeoutMs });
    } catch (error) {
      if (/Object reference chain is too long|could not be cloned|serializ/i.test(errorMessage(error))) {
        return await client.send('Runtime.evaluate', {
          expression: expr,
          awaitPromise,
          returnByValue: false,
          userGesture: true,
        }, { sessionId, timeoutMs });
      }
      throw error;
    }
  };

  try {
    const wrapped = wrapEvalExpression(expression, awaitPromise);
    let response = await runRaw(wrapped);

    if (
      response.exceptionDetails &&
      wrapped !== expression &&
      /SyntaxError/i.test(response.exceptionDetails.exception?.description || response.exceptionDetails.text || '')
    ) {
      response = await runRaw(`(async () => {\n${expression}\n})()`);
    }

    if (response.exceptionDetails) {
      const ex = response.exceptionDetails;
      const message = ex.exception?.description || ex.text || 'Expression threw an exception';
      return {
        ok: false,
        value: undefined,
        description: message,
        exception: {
          message,
          lineNumber: ex.lineNumber,
          columnNumber: ex.columnNumber,
          stack: formatStackTrace(ex.stackTrace),
        },
      };
    }

    const result = response.result || {};
    return {
      ok: true,
      type: result.type || typeof result.value,
      subtype: result.subtype || null,
      value: 'value' in result ? result.value : undefined,
      description: formatRemoteObject(result),
      exception: null,
    };
  } finally {
    client.send('Target.detachFromTarget', { sessionId }, { timeoutMs: 1000 }).catch(() => {});
  }
}

export function resolveOpenUrl(rawUrl, extensionId = null) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new CliError('Please provide a URL or relative extension page path to open.');
  }
  if (/^(?:https?|chrome|chrome-extension|file|about|data):/i.test(trimmed)) {
    return trimmed;
  }
  if (!extensionId) {
    throw new CliError(`Cannot resolve relative path "${trimmed}" without an extension ID. Pass a full URL or specify an extension directory.`);
  }
  const cleanPath = trimmed.replace(/^\/+/, '');
  return `chrome-extension://${extensionId}/${cleanPath}`;
}

export async function openTarget(client, {
  url,
  extensionId = null,
  waitLoad = true,
  timeoutMs = 15000,
}) {
  const resolvedUrl = resolveOpenUrl(url, extensionId);
  const created = await client.send('Target.createTarget', { url: resolvedUrl });
  const targetId = created?.targetId;
  if (!targetId) {
    throw new CliError(`Failed to open page in Chrome: ${resolvedUrl}`);
  }

  let finalUrl = resolvedUrl;
  let title = '';

  if (waitLoad) {
    let sessionId = null;
    try {
      const attached = await client.send('Target.attachToTarget', {
        targetId,
        flatten: true,
      }, { timeoutMs: 5000 });
      sessionId = attached.sessionId;
      if (sessionId) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          try {
            const evalRes = await client.send('Runtime.evaluate', {
              expression: '({ readyState: document.readyState, href: location.href, title: document.title })',
              returnByValue: true,
            }, { sessionId, timeoutMs: 2000 });
            const info = evalRes?.result?.value;
            if (info) {
              finalUrl = info.href || finalUrl;
              title = info.title || '';
              if (info.readyState === 'complete' && (resolvedUrl === 'about:blank' || info.href !== 'about:blank')) {
                break;
              }
            }
          } catch {
          }
          await sleep(100);
        }
      }
    } catch {
    } finally {
      if (sessionId) {
        client.send('Target.detachFromTarget', { sessionId }, { timeoutMs: 1000 }).catch(() => {});
      }
    }
  }

  return {
    targetId,
    url: finalUrl,
    title,
  };
}

export async function captureScreenshot(client, {
  targetId,
  outputPath,
  fullPage = false,
  format = 'png',
  timeoutMs = 15000,
}) {
  const resolvedOutput = path.resolve(outputPath);
  let sessionId = null;
  try {
    await client.send('Target.activateTarget', { targetId }, { timeoutMs: 3000 }).catch(() => {});
    const attached = await client.send('Target.attachToTarget', {
      targetId,
      flatten: true,
    }, { timeoutMs: 5000 });
    sessionId = attached.sessionId;
    if (!sessionId) {
      throw new CliError(`Failed to attach to target for screenshot: ${targetId}`);
    }

    await client.send('Page.enable', {}, { sessionId, timeoutMs: 3000 }).catch(() => {});
    const result = await client.send('Page.captureScreenshot', {
      format,
      captureBeyondViewport: Boolean(fullPage),
    }, { sessionId, timeoutMs });

    if (!result?.data) {
      throw new CliError('Chrome did not return screenshot data.');
    }

    const buffer = Buffer.from(result.data, 'base64');
    await fsp.mkdir(path.dirname(resolvedOutput), { recursive: true });
    await fsp.writeFile(resolvedOutput, buffer);

    return {
      targetId,
      outputPath: resolvedOutput,
      bytes: buffer.length,
    };
  } finally {
    if (sessionId) {
      client.send('Target.detachFromTarget', { sessionId }, { timeoutMs: 1000 }).catch(() => {});
    }
  }
}

export class LogCollector {
  constructor({
    client,
    extensionId,
    includePages = false,
    pageTargetIds = null,
    onEntry = null,
  }) {
    this.client = client;
    this.extensionId = extensionId;
    this.includePages = includePages;
    this.pageTargetIds = pageTargetIds ? new Set(pageTargetIds) : null;
    this.onEntry = onEntry;
    this.sessions = new Map();
    this.attachedTargetIds = new Set();
    this.attachingTargetIds = new Set();
    this.entries = [];
    this.unsubscribers = [];
    this.closed = false;
  }

  addPageTargetId(targetId) {
    if (!this.pageTargetIds) {
      this.pageTargetIds = new Set();
    }
    this.pageTargetIds.add(targetId);
    this.syncTargets().catch(() => {});
  }

  shouldTrackTarget(targetInfo) {
    if (!targetInfo || !targetInfo.targetId) {
      return false;
    }
    const url = targetInfo.url || '';
    const extPrefix = this.extensionId ? `chrome-extension://${this.extensionId}/` : null;

    if (extPrefix && url.startsWith(extPrefix)) {
      return true;
    }
    if (this.pageTargetIds?.has(targetInfo.targetId)) {
      return true;
    }
    if (this.includePages && targetInfo.type === 'page') {
      if (url.startsWith('chrome://') || url.startsWith('devtools://') || url === 'about:blank') {
        return false;
      }
      return true;
    }
    return false;
  }

  async start() {
    this.unsubscribers.push(
      this.client.on('Target.targetCreated', ({ params }) => {
        if (this.closed) return;
        const info = params?.targetInfo;
        if (this.shouldTrackTarget(info)) {
          this.attachTarget(info).catch(() => {});
        }
      }),
      this.client.on('Target.targetInfoChanged', ({ params }) => {
        if (this.closed) return;
        const info = params?.targetInfo;
        if (!info) return;
        for (const [sessionId, existing] of this.sessions) {
          if (existing.targetId === info.targetId) {
            this.sessions.set(sessionId, { ...existing, ...info });
          }
        }
        if (this.shouldTrackTarget(info)) {
          this.attachTarget(info).catch(() => {});
        }
      }),
      this.client.on('Target.targetDestroyed', ({ params }) => {
        const targetId = params?.targetId;
        if (!targetId) return;
        this.attachedTargetIds.delete(targetId);
        for (const [sessionId, existing] of this.sessions) {
          if (existing.targetId === targetId) {
            this.sessions.delete(sessionId);
          }
        }
      }),
      this.client.on('Target.detachedFromTarget', ({ params }) => {
        const sessionId = params?.sessionId;
        if (!sessionId) return;
        const existing = this.sessions.get(sessionId);
        if (existing) {
          this.attachedTargetIds.delete(existing.targetId);
          this.sessions.delete(sessionId);
        }
      }),
      this.client.on('Runtime.consoleAPICalled', ({ params, sessionId }) => {
        if (this.closed || !sessionId || !this.sessions.has(sessionId)) return;
        const targetInfo = this.sessions.get(sessionId);
        const args = Array.isArray(params?.args) ? params.args : [];
        const text = args.map(formatRemoteObject).join(' ');
        const level = params?.type === 'warning' ? 'warn' : (params?.type || 'log');
        this.record({
          timestamp: new Date().toISOString(),
          kind: 'console',
          level,
          source: formatTargetLabel(targetInfo, this.extensionId),
          targetType: targetInfo.type || 'target',
          targetUrl: targetInfo.url || '',
          text,
          stack: level === 'error' ? formatStackTrace(params?.stackTrace) : [],
        });
      }),
      this.client.on('Runtime.exceptionThrown', ({ params, sessionId }) => {
        if (this.closed || !sessionId || !this.sessions.has(sessionId)) return;
        const targetInfo = this.sessions.get(sessionId);
        const details = params?.exceptionDetails || {};
        const text = details.exception?.description || details.text || 'Uncaught exception';
        this.record({
          timestamp: new Date().toISOString(),
          kind: 'exception',
          level: 'error',
          source: formatTargetLabel(targetInfo, this.extensionId),
          targetType: targetInfo.type || 'target',
          targetUrl: targetInfo.url || '',
          text,
          stack: formatStackTrace(details.stackTrace),
        });
      }),
      this.client.on('Log.entryAdded', ({ params, sessionId }) => {
        if (this.closed || !sessionId || !this.sessions.has(sessionId)) return;
        const entry = params?.entry;
        if (!entry) return;
        const targetInfo = this.sessions.get(sessionId);
        const level = entry.level === 'warning' ? 'warn' : (entry.level || 'info');
        this.record({
          timestamp: new Date().toISOString(),
          kind: 'log',
          level,
          source: formatTargetLabel(targetInfo, this.extensionId),
          targetType: targetInfo.type || 'target',
          targetUrl: targetInfo.url || '',
          text: entry.text || '',
          stack: formatStackTrace(entry.stackTrace),
        });
      }),
    );

    await this.client.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
    await this.syncTargets();
  }

  async syncTargets() {
    if (this.closed) {
      return;
    }
    const { targetInfos = [] } = await this.client.send('Target.getTargets').catch(() => ({ targetInfos: [] }));
    await Promise.all(
      targetInfos
        .filter((info) => this.shouldTrackTarget(info))
        .map((info) => this.attachTarget(info).catch(() => {})),
    );
  }

  async attachTarget(targetInfo) {
    if (this.closed || !targetInfo?.targetId) {
      return;
    }
    if (this.attachedTargetIds.has(targetInfo.targetId) || this.attachingTargetIds.has(targetInfo.targetId)) {
      return;
    }
    this.attachingTargetIds.add(targetInfo.targetId);
    try {
      const attached = await this.client.send('Target.attachToTarget', {
        targetId: targetInfo.targetId,
        flatten: true,
      }, { timeoutMs: 3000 });
      const sessionId = attached?.sessionId;
      if (!sessionId || this.closed) {
        if (sessionId) {
          this.client.send('Target.detachFromTarget', { sessionId }, { timeoutMs: 1000 }).catch(() => {});
        }
        return;
      }
      this.attachedTargetIds.add(targetInfo.targetId);
      this.sessions.set(sessionId, targetInfo);
      await this.client.send('Runtime.enable', {}, { sessionId, timeoutMs: 3000 }).catch(() => {});
      await this.client.send('Log.enable', {}, { sessionId, timeoutMs: 3000 }).catch(() => {});
    } finally {
      this.attachingTargetIds.delete(targetInfo.targetId);
    }
  }

  record(entry) {
    this.entries.push(entry);
    try {
      this.onEntry?.(entry);
    } catch {
    }
  }

  async close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const unsub of this.unsubscribers) {
      try {
        unsub();
      } catch {
      }
    }
    this.unsubscribers = [];
    const sessionIds = [...this.sessions.keys()];
    this.sessions.clear();
    this.attachedTargetIds.clear();
    await Promise.all(
      sessionIds.map((sessionId) =>
        this.client.send('Target.detachFromTarget', { sessionId }, { timeoutMs: 1000 }).catch(() => {})),
    );
  }
}
