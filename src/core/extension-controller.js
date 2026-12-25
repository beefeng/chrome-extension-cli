import fsp from 'node:fs/promises';
import path from 'node:path';
import { CdpError, CliError, errorMessage, isMethodNotFound } from '../utils/errors.js';
import { samePath, sleep } from '../utils/fs.js';
import { matchChromeUrlPattern } from './chrome.js';

const EXTENSIONS_URL_PATTERN = /^chrome:\/\/extensions(?:\/|\?|$)/;
const VALID_STORAGE_AREAS = new Set(['local', 'sync', 'session', 'managed']);

export async function readManifestMetadata(extensionDir) {
  if (!extensionDir) {
    return {
      contentScriptMatches: [],
      optionsPage: null,
      sidePanelPath: null,
      popupPath: null,
      serviceWorker: null,
    };
  }
  try {
    const raw = await fsp.readFile(path.join(extensionDir, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(raw.replace(/^\uFEFF/, ''));
    const contentScriptMatches = [];
    if (Array.isArray(manifest.content_scripts)) {
      for (const script of manifest.content_scripts) {
        if (Array.isArray(script?.matches)) {
          for (const match of script.matches) {
            if (typeof match === 'string' && !contentScriptMatches.includes(match)) {
              contentScriptMatches.push(match);
            }
          }
        }
      }
    }
    return {
      contentScriptMatches,
      optionsPage: manifest.options_page || manifest.options_ui?.page || null,
      sidePanelPath: manifest.side_panel?.default_path || null,
      popupPath: manifest.action?.default_popup || manifest.browser_action?.default_popup || null,
      serviceWorker: manifest.background?.service_worker || null,
    };
  } catch {
    return {
      contentScriptMatches: [],
      optionsPage: null,
      sidePanelPath: null,
      popupPath: null,
      serviceWorker: null,
    };
  }
}

export class ExtensionController {
  constructor({ client, realExtensionDir = null, extensionId = null }) {
    this.client = client;
    this.realExtensionDir = realExtensionDir;
    this.requestedExtensionId = extensionId;
    this.extension = null;
    this.sessionId = null;
    this.targetId = null;
    this.createdTargetId = null;
    this.pageReady = false;
  }

  async resolveExistingExtension({ extensionId = this.requestedExtensionId, realExtensionDir = this.realExtensionDir } = {}) {
    await this.ensurePage();
    const extensions = await this.getInstalledExtensions();

    if (extensionId) {
      const matched = extensions.find((item) => item.id === extensionId);
      if (!matched) {
        throw new CliError(`Extension ID not found in running Chrome: ${extensionId}`);
      }
      this.extension = matched;
      return matched;
    }

    if (realExtensionDir) {
      const matched = extensions.find((item) => samePath(item.path, realExtensionDir));
      if (!matched) {
        throw new CliError(`No installed extension matches directory: ${realExtensionDir}`);
      }
      this.extension = matched;
      return matched;
    }

    const unpacked = extensions.filter((item) => item.location === 'UNPACKED');
    if (unpacked.length === 1) {
      this.extension = unpacked[0];
      return unpacked[0];
    }
    if (unpacked.length === 0) {
      throw new CliError('No unpacked extension is currently loaded in Chrome. Load one first or pass an extension directory.');
    }

    const list = unpacked.map((item) => `  - ${item.name} (${item.id})${item.path ? ` -> ${item.path}` : ''}`);
    throw new CliError(
      `Multiple unpacked extensions are loaded in Chrome. Specify --ext <id> or pass an extension directory:\n${list.join('\n')}`,
    );
  }

  async initialize() {
    await this.ensurePage();
    await this.enableDeveloperMode();

    const existing = await this.findInstalledExtension();
    if (existing) {
      this.extension = existing;
      await this.reload();
      return this.extension;
    }

    return this.loadExtension();
  }

  async ensurePage() {
    if (!this.sessionId) {
      await this.ensureAttachedPage();
    }
    if (!this.pageReady) {
      await this.waitForPageReady();
    }
  }

  async ensureAttachedPage() {
    if (this.sessionId) {
      return;
    }

    const attached = await this.findAndAttachExtensionsTarget();
    if (attached) {
      this.targetId = attached.targetId;
      this.sessionId = attached.sessionId;
      this.pageReady = false;
      return;
    }

    const created = await this.client.send('Target.createTarget', {
      url: 'chrome://extensions/',
      background: true,
    });
    if (!created.targetId) {
      throw new CliError('Failed to open chrome://extensions in Chrome');
    }

    const { sessionId } = await this.client.send('Target.attachToTarget', {
      targetId: created.targetId,
      flatten: true,
    });
    if (!sessionId) {
      throw new CliError('Failed to attach to chrome://extensions page');
    }

    this.targetId = created.targetId;
    this.createdTargetId = created.targetId;
    this.sessionId = sessionId;
    this.pageReady = false;
  }

  async findAndAttachExtensionsTarget() {
    const { targetInfos = [] } = await this.client.send('Target.getTargets');
    const targets = targetInfos.filter((target) =>
      target.type === 'page' &&
      typeof target.url === 'string' &&
      EXTENSIONS_URL_PATTERN.test(target.url));

    for (const target of targets) {
      try {
        const { sessionId } = await this.client.send('Target.attachToTarget', {
          targetId: target.targetId,
          flatten: true,
        });
        if (sessionId) {
          return { targetId: target.targetId, sessionId };
        }
      } catch {
      }
    }
    return null;
  }

  async waitForPageReady() {
    const deadline = Date.now() + 10000;
    let lastError = null;

    while (Date.now() < deadline) {
      try {
        await this.ensureAttachedPage();
        const ready = await this.sendEvaluate(
          'Boolean(globalThis.chrome && chrome.developerPrivate && document.readyState === "complete")',
          { awaitPromise: false, timeoutMs: 1500 },
        );
        if (ready === true) {
          this.pageReady = true;
          return;
        }
      } catch (error) {
        lastError = error;
        if (this.isSessionError(error)) {
          this.resetPageSession();
        }
      }
      await sleep(100);
    }

    const suffix = lastError ? `: ${errorMessage(lastError)}` : '';
    throw new CliError(`Timed out waiting for chrome://extensions to become ready (10s)${suffix}`);
  }

  async sendEvaluate(expression, { awaitPromise = true, returnByValue = true, timeoutMs = 10000 } = {}) {
    const response = await this.client.send(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise,
        returnByValue,
        userGesture: false,
      },
      { sessionId: this.sessionId, timeoutMs },
    );

    if (response.exceptionDetails) {
      const detail = response.exceptionDetails.exception?.description ||
        response.exceptionDetails.text ||
        'Unknown error';
      throw new CliError(`Script evaluation failed on chrome://extensions: ${detail}`);
    }
    return response.result?.value;
  }

  async evaluate(expression, options = {}) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await this.ensurePage();
      try {
        return await this.sendEvaluate(expression, options);
      } catch (error) {
        if (attempt === 0 && this.isSessionError(error)) {
          this.resetPageSession();
          continue;
        }
        throw error;
      }
    }
    throw new CliError('chrome://extensions page is unavailable.');
  }

  isSessionError(error) {
    if (!(error instanceof CdpError)) {
      return false;
    }
    return /session with given id not found|no session with given id|no target with given id|session closed|target closed|inspected target navigated or closed|execution context was destroyed|cannot find context|context with specified id|session.*not found/i.test(error.message);
  }

  resetPageSession() {
    if (this.sessionId) {
      try {
        this.client.send('Target.detachFromTarget', { sessionId: this.sessionId }, { timeoutMs: 1000 }).catch(() => {});
      } catch {
      }
    }
    this.sessionId = null;
    this.targetId = null;
    this.pageReady = false;
  }

  async enableDeveloperMode() {
    const result = await this.evaluate(`(async () => {
      try {
        const profile = await chrome.developerPrivate.getProfileConfiguration();
        if (profile.isDeveloperModeControlledByPolicy) {
          return { enabled: Boolean(profile.inDeveloperMode), controlledByPolicy: true };
        }
        if (!profile.inDeveloperMode) {
          await chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
        }
        const updated = await chrome.developerPrivate.getProfileConfiguration();
        return { enabled: Boolean(updated.inDeveloperMode), controlledByPolicy: false };
      } catch (error) {
        return {
          enabled: false,
          controlledByPolicy: false,
          error: String((error && error.message) || error),
        };
      }
    })()`);

    if (!result?.enabled) {
      const reason = result?.controlledByPolicy
        ? ' (restricted by enterprise policy)'
        : (result?.error ? `: ${result.error}` : '');
      throw new CliError(`Failed to enable Chrome extension developer mode${reason}.`);
    }
  }

  async getInstalledExtensions() {
    const value = await this.evaluate(`(async () => {
      const extensions = await chrome.developerPrivate.getExtensionsInfo({
        includeDisabled: true,
        includeTerminated: true,
      });
      return extensions.map((extension) => ({
        id: extension.id,
        name: extension.name,
        version: extension.version || '',
        path: extension.path || '',
        location: extension.location || '',
        state: extension.state || '',
      }));
    })()`);
    return Array.isArray(value) ? value : [];
  }

  async findInstalledExtension() {
    const extensions = await this.getInstalledExtensions();
    return extensions.find((extension) => samePath(extension.path, this.realExtensionDir)) || null;
  }

  async loadExtension() {
    let result;
    try {
      result = await this.client.send(
        'Extensions.loadUnpacked',
        { path: this.realExtensionDir },
        { timeoutMs: 15000 },
      );
    } catch (error) {
      if (isMethodNotFound(error)) {
        throw new CliError(
          'This Chrome version does not support loading unpacked extensions via CDP.\nUpgrade to a newer Chrome supporting Extensions.loadUnpacked, or load the extension manually in chrome://extensions and use --attach.',
          { cause: error },
        );
      }

      const existing = await this.findInstalledExtension().catch(() => null);
      if (existing) {
        this.extension = existing;
        return existing;
      }

      const message = error instanceof CdpError ? error.detail || error.message : errorMessage(error);
      throw new CliError(`Failed to load extension: ${message}`, { cause: error });
    }

    const extensionId = result?.id;
    if (!extensionId) {
      throw new CliError('Failed to load extension: Chrome did not return an extension ID.');
    }

    let extensionInfo = null;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const extensions = await this.getInstalledExtensions();
      extensionInfo = extensions.find((extension) => extension.id === extensionId) ||
        extensions.find((extension) => samePath(extension.path, this.realExtensionDir)) ||
        null;
      if (extensionInfo) {
        break;
      }
      await sleep(100);
    }

    if (!extensionInfo) {
      extensionInfo = {
        id: extensionId,
        name: path.basename(this.realExtensionDir),
        version: '',
        path: this.realExtensionDir,
        location: 'UNPACKED',
        state: 'ENABLED',
      };
    }

    this.extension = extensionInfo;
    return extensionInfo;
  }

  async reload() {
    if (!this.extension?.id) {
      throw new CliError('Extension is not loaded yet and cannot be reloaded.');
    }

    const extensionId = JSON.stringify(this.extension.id);
    const result = await this.evaluate(`(async () => {
      try {
        const reloadError = await chrome.developerPrivate.reload(${extensionId}, {
          failQuietly: true,
          populateErrorForUnpacked: true,
        });
        if (reloadError) {
          const message = typeof reloadError === 'string'
            ? reloadError
            : (reloadError.error || JSON.stringify(reloadError));
          return { ok: false, error: message };
        }
        return { ok: true };
      } catch (error) {
        return { ok: false, error: String((error && error.message) || error) };
      }
    })()`, { timeoutMs: 15000 });

    if (!result?.ok) {
      throw new CliError(`Reload failed: ${result?.error || 'Unknown error'}`);
    }
    return this.extension;
  }

  async getExtensionDetails(extensionId = this.extension?.id) {
    if (!extensionId) {
      throw new CliError('Extension ID is required to inspect extension details.');
    }
    const idJson = JSON.stringify(extensionId);
    const details = await this.evaluate(`(async () => {
      const extensions = await chrome.developerPrivate.getExtensionsInfo({
        includeDisabled: true,
        includeTerminated: true,
      });
      const ext = extensions.find((item) => item.id === ${idJson});
      if (!ext) {
        return null;
      }
      const normalizeStack = (frames) => Array.isArray(frames)
        ? frames.map((frame) => {
            const fn = frame.functionName || '(anonymous)';
            const loc = [frame.url, frame.lineNumber, frame.columnNumber].filter((v) => v !== undefined && v !== '').join(':');
            return loc ? (fn + ' (' + loc + ')') : fn;
          })
        : [];
      return {
        id: ext.id,
        name: ext.name,
        version: ext.version || '',
        description: ext.description || '',
        path: ext.path || '',
        location: ext.location || '',
        state: ext.state || '',
        enabled: ext.state === 'ENABLED',
        disableReasons: ext.disableReasons || null,
        optionsPage: ext.optionsPage?.url || null,
        views: Array.isArray(ext.views)
          ? ext.views.map((view) => ({
              url: view.url || '',
              type: view.type || '',
              incognito: Boolean(view.incognito),
            }))
          : [],
        manifestErrors: Array.isArray(ext.manifestErrors)
          ? ext.manifestErrors.map((err) => ({
              message: err.message || String(err),
              source: err.source || '',
              manifestKey: err.manifestKey || '',
              manifestSpecific: err.manifestSpecific || '',
            }))
          : [],
        runtimeErrors: Array.isArray(ext.runtimeErrors)
          ? ext.runtimeErrors.map((err) => ({
              id: err.id,
              severity: err.severity || 'ERROR',
              message: err.message || String(err),
              source: err.source || '',
              contextUrl: err.contextUrl || '',
              occurrences: err.occurrences || 1,
              stackTrace: normalizeStack(err.stackTrace),
            }))
          : [],
        runtimeWarnings: Array.isArray(ext.runtimeWarnings) ? ext.runtimeWarnings : [],
        installWarnings: Array.isArray(ext.installWarnings) ? ext.installWarnings : [],
      };
    })()`);

    if (!details) {
      throw new CliError(`Extension info not found in Chrome: ${extensionId}`);
    }
    return details;
  }

  async clearExtensionErrors(extensionId = this.extension?.id) {
    if (!extensionId) {
      throw new CliError('Extension ID is required to clear extension errors.');
    }
    const idJson = JSON.stringify(extensionId);
    const result = await this.evaluate(`(async () => {
      try {
        await chrome.developerPrivate.deleteExtensionErrors({ extensionId: ${idJson} });
        return { ok: true };
      } catch (error) {
        return { ok: false, error: String((error && error.message) || error) };
      }
    })()`);
    if (!result?.ok) {
      throw new CliError(`Failed to clear extension errors: ${result?.error || 'Unknown error'}`);
    }
  }

  async reloadMatchingTabs({ mode = 'auto', manifestMatches = [] } = {}) {
    const patterns = Array.isArray(mode)
      ? mode
      : (mode === 'all'
          ? ['<all_urls>']
          : (mode === 'auto'
              ? manifestMatches
              : String(mode).split(',').map((item) => item.trim()).filter(Boolean)));

    if (!patterns || patterns.length === 0) {
      return [];
    }

    const { targetInfos = [] } = await this.client.send('Target.getTargets');
    const matchingPages = targetInfos.filter((target) => {
      if (target.type !== 'page' || typeof target.url !== 'string') {
        return false;
      }
      if (!/^(?:https?|file|ftp):\/\//i.test(target.url)) {
        return false;
      }
      return patterns.some((pattern) => matchChromeUrlPattern(pattern, target.url));
    });

    const reloaded = [];
    for (const target of matchingPages) {
      let sessionId = null;
      try {
        const attached = await this.client.send('Target.attachToTarget', {
          targetId: target.targetId,
          flatten: true,
        }, { timeoutMs: 3000 });
        sessionId = attached.sessionId;
        if (sessionId) {
          await this.client.send('Page.reload', { ignoreCache: false }, { sessionId, timeoutMs: 5000 });
          reloaded.push({
            targetId: target.targetId,
            url: target.url,
            title: target.title || '',
          });
        }
      } catch {
      } finally {
        if (sessionId) {
          this.client.send('Target.detachFromTarget', { sessionId }, { timeoutMs: 1000 }).catch(() => {});
        }
      }
    }
    return reloaded;
  }

  validateStorageArea(area) {
    const normalized = String(area || 'local').toLowerCase();
    if (!VALID_STORAGE_AREAS.has(normalized)) {
      throw new CliError(`Invalid storage area: ${area} (expected: local, sync, session, managed)`);
    }
    return normalized;
  }

  async wakeServiceWorker(extensionId = this.extension?.id, { timeoutMs = 3000 } = {}) {
    if (!extensionId) {
      return null;
    }
    const extPrefix = `chrome-extension://${extensionId}/`;
    const findSw = async () => {
      const { targetInfos = [] } = await this.client.send('Target.getTargets');
      return targetInfos.find((target) =>
        typeof target.url === 'string' &&
        target.url.startsWith(extPrefix) &&
        (target.type === 'service_worker' || target.type === 'background_page')) || null;
    };

    const alreadyRunning = await findSw();
    if (alreadyRunning) {
      return { target: alreadyRunning, woken: false };
    }

    await this.ensurePage();
    try {
      await this.client.send('ServiceWorker.enable', {}, { sessionId: this.sessionId, timeoutMs: 2000 }).catch(() => {});
      await this.client.send('ServiceWorker.startWorker', {
        scopeURL: extPrefix,
      }, { sessionId: this.sessionId, timeoutMs: 3000 });
    } catch {
      return null;
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const target = await findSw();
      if (target) {
        return { target, woken: true };
      }
      await sleep(80);
    }
    return null;
  }

  async withExtensionTargetSession(extensionId, callback, { manifestMetadata = null } = {}) {
    const extPrefix = `chrome-extension://${extensionId}/`;
    const pickTarget = async () => {
      const { targetInfos = [] } = await this.client.send('Target.getTargets');
      const extensionTargets = targetInfos.filter((target) =>
        typeof target.url === 'string' && target.url.startsWith(extPrefix));
      return extensionTargets.find((target) => target.type === 'service_worker') ||
        extensionTargets.find((target) => target.type === 'background_page') ||
        extensionTargets.find((target) => target.type === 'page') ||
        extensionTargets[0] ||
        null;
    };

    let preferred = await pickTarget();
    let wokenSw = false;
    let tempTargetId = null;

    if (!preferred) {
      const woke = await this.wakeServiceWorker(extensionId);
      if (woke?.target) {
        preferred = woke.target;
        wokenSw = woke.woken;
      }
    }

    if (!preferred) {
      const fallbackPage = manifestMetadata?.optionsPage ||
        manifestMetadata?.sidePanelPath ||
        manifestMetadata?.popupPath ||
        null;
      if (fallbackPage) {
        const cleanPage = String(fallbackPage).replace(/^\/+/, '');
        const created = await this.client.send('Target.createTarget', {
          url: `${extPrefix}${cleanPage}`,
          background: true,
        }).catch(() => null);
        if (created?.targetId) {
          tempTargetId = created.targetId;
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline) {
            preferred = await pickTarget();
            if (preferred) break;
            await sleep(80);
          }
        }
      }
    }

    if (!preferred) {
      throw new CliError(
        `No active target (Service Worker or extension page) found for extension ${extensionId}, and auto-wake did not succeed. Open an extension page (e.g. \`chrome-extension-cli open options.html\`) or reload the extension.`,
      );
    }

    const attached = await this.client.send('Target.attachToTarget', {
      targetId: preferred.targetId,
      flatten: true,
    }, { timeoutMs: 5000 });
    const sessionId = attached?.sessionId;
    if (!sessionId) {
      if (tempTargetId) {
        await this.client.send('Target.closeTarget', { targetId: tempTargetId }, { timeoutMs: 1000 }).catch(() => {});
      }
      throw new CliError(`Failed to attach to extension target: ${preferred.url}`);
    }

    try {
      return await callback(sessionId, preferred, { wokenSw, temporaryPage: Boolean(tempTargetId) });
    } finally {
      await this.client.send('Target.detachFromTarget', { sessionId }, { timeoutMs: 1000 }).catch(() => {});
      if (tempTargetId) {
        await this.client.send('Target.closeTarget', { targetId: tempTargetId }, { timeoutMs: 1000 }).catch(() => {});
      }
    }
  }

  async evalStorageFallback(sessionId, area, expression) {
    const response = await this.client.send('Runtime.evaluate', {
      expression: `(async () => {
        if (!globalThis.chrome?.storage?.[${JSON.stringify(area)}]) {
          throw new Error("Extension lacks storage permission or chrome.storage.${area} is unavailable in this context");
        }
        return await (${expression});
      })()`,
      awaitPromise: true,
      returnByValue: true,
    }, { sessionId, timeoutMs: 10000 });

    if (response.exceptionDetails) {
      const detail = response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'Unknown error';
      throw new CliError(detail);
    }
    return response.result?.value;
  }

  async storageGet({ extensionId = this.extension?.id, area = 'local', keys = null, manifestMetadata = null } = {}) {
    if (!extensionId) {
      throw new CliError('Extension ID is required to read storage.');
    }
    const storageArea = this.validateStorageArea(area);
    const params = { id: extensionId, storageArea };
    if (Array.isArray(keys) && keys.length > 0) {
      params.keys = keys;
    }
    return this.withExtensionTargetSession(extensionId, async (sessionId) => {
      try {
        const result = await this.client.send('Extensions.getStorageItems', params, { sessionId });
        return result?.data ?? {};
      } catch (error) {
        if (isMethodNotFound(error)) {
          const arg = params.keys ? JSON.stringify(params.keys) : 'null';
          return (await this.evalStorageFallback(sessionId, storageArea, `chrome.storage[${JSON.stringify(storageArea)}].get(${arg})`)) ?? {};
        }
        throw new CliError(`Failed to read storage: ${errorMessage(error)}`, { cause: error });
      }
    }, { manifestMetadata });
  }

  async storageSet({ extensionId = this.extension?.id, area = 'local', values, manifestMetadata = null } = {}) {
    if (!extensionId) {
      throw new CliError('Extension ID is required to write storage.');
    }
    const storageArea = this.validateStorageArea(area);
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      throw new CliError('storage set requires a JSON object.');
    }
    return this.withExtensionTargetSession(extensionId, async (sessionId) => {
      try {
        await this.client.send('Extensions.setStorageItems', {
          id: extensionId,
          storageArea,
          values,
        }, { sessionId });
      } catch (error) {
        if (isMethodNotFound(error)) {
          await this.evalStorageFallback(sessionId, storageArea, `chrome.storage[${JSON.stringify(storageArea)}].set(${JSON.stringify(values)})`);
          return;
        }
        throw new CliError(`Failed to write storage: ${errorMessage(error)}`, { cause: error });
      }
    }, { manifestMetadata });
  }

  async storageRemove({ extensionId = this.extension?.id, area = 'local', keys = [], manifestMetadata = null } = {}) {
    if (!extensionId) {
      throw new CliError('Extension ID is required to remove storage keys.');
    }
    const storageArea = this.validateStorageArea(area);
    if (!Array.isArray(keys) || keys.length === 0) {
      throw new CliError('storage remove requires at least one key.');
    }
    return this.withExtensionTargetSession(extensionId, async (sessionId) => {
      try {
        await this.client.send('Extensions.removeStorageItems', {
          id: extensionId,
          storageArea,
          keys,
        }, { sessionId });
      } catch (error) {
        if (isMethodNotFound(error)) {
          await this.evalStorageFallback(sessionId, storageArea, `chrome.storage[${JSON.stringify(storageArea)}].remove(${JSON.stringify(keys)})`);
          return;
        }
        throw new CliError(`Failed to remove storage keys: ${errorMessage(error)}`, { cause: error });
      }
    }, { manifestMetadata });
  }

  async storageClear({ extensionId = this.extension?.id, area = 'local', manifestMetadata = null } = {}) {
    if (!extensionId) {
      throw new CliError('Extension ID is required to clear storage.');
    }
    const storageArea = this.validateStorageArea(area);
    return this.withExtensionTargetSession(extensionId, async (sessionId) => {
      try {
        await this.client.send('Extensions.clearStorageItems', {
          id: extensionId,
          storageArea,
        }, { sessionId });
      } catch (error) {
        if (isMethodNotFound(error)) {
          await this.evalStorageFallback(sessionId, storageArea, `chrome.storage[${JSON.stringify(storageArea)}].clear()`);
          return;
        }
        throw new CliError(`Failed to clear storage: ${errorMessage(error)}`, { cause: error });
      }
    }, { manifestMetadata });
  }

  async resolveTabTargetId(targetId, targetUrl = null) {
    const { targetInfos: tabTargets = [] } = await this.client.send('Target.getTargets', {
      filter: [{ type: 'tab' }],
    }).catch(() => ({ targetInfos: [] }));

    if (tabTargets.length === 0) {
      return targetId;
    }
    const direct = tabTargets.find((item) => item.targetId === targetId);
    if (direct) {
      return direct.targetId;
    }

    let lookupUrl = targetUrl;
    if (!lookupUrl && targetId) {
      const { targetInfos: allTargets = [] } = await this.client.send('Target.getTargets').catch(() => ({ targetInfos: [] }));
      const matched = allTargets.find((item) => item.targetId === targetId);
      lookupUrl = matched?.url || null;
    }

    if (lookupUrl) {
      const byExactUrl = tabTargets.find((item) => item.url === lookupUrl);
      if (byExactUrl) {
        return byExactUrl.targetId;
      }
      const normalized = lookupUrl.replace(/\/$/, '');
      const byNormalized = tabTargets.find((item) => (item.url || '').replace(/\/$/, '') === normalized);
      if (byNormalized) {
        return byNormalized.targetId;
      }
    }

    const nonChrome = tabTargets.find((item) => item.url && !item.url.startsWith('chrome://') && item.url !== 'about:blank');
    return nonChrome?.targetId || tabTargets[0].targetId;
  }

  async triggerAction({ extensionId = this.extension?.id, targetId, targetUrl = null }) {
    if (!extensionId) {
      throw new CliError('Extension ID is required to trigger the extension action.');
    }
    if (!targetId) {
      throw new CliError('No target tab available to trigger the extension action.');
    }
    const tabTargetId = await this.resolveTabTargetId(targetId, targetUrl);
    try {
      await this.client.send('Extensions.triggerAction', {
        id: extensionId,
        targetId: tabTargetId,
      });
    } catch (error) {
      if (isMethodNotFound(error)) {
        throw new CliError('This Chrome version does not support CDP Extensions.triggerAction. Please upgrade Chrome.', { cause: error });
      }
      throw new CliError(`Failed to trigger extension action: ${errorMessage(error)}`, { cause: error });
    }
  }

  async closePage() {
    const createdTargetId = this.createdTargetId;
    this.createdTargetId = null;
    this.sessionId = null;
    this.targetId = null;
    this.pageReady = false;
    if (!createdTargetId) {
      return;
    }

    try {
      const { targetInfos = [] } = await this.client.send('Target.getTargets', {}, { timeoutMs: 1000 });
      const target = targetInfos.find((item) => item.targetId === createdTargetId);
      if (target && typeof target.url === 'string' && EXTENSIONS_URL_PATTERN.test(target.url)) {
        await this.client.send('Target.closeTarget', { targetId: createdTargetId }, { timeoutMs: 1000 });
      }
    } catch {
    }
  }
}
