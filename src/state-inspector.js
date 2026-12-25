import { truncateValue } from './budget.js';
import { CliError } from './errors.js';

function buildSummaryExpression(previewChars) {
  return `(async () => {
    const PREVIEW_CHARS = ${Number(previewChars) || 80};
    const encoder = new TextEncoder();

    const byteLen = (val) => {
      if (val === undefined) return 0;
      if (typeof val === 'string') return encoder.encode(val).length;
      try { return encoder.encode(JSON.stringify(val)).length; } catch { return encoder.encode(String(val)).length; }
    };

    const preview = (val) => {
      if (val === undefined) return 'undefined';
      if (val === null) return 'null';
      let text;
      if (typeof val === 'string') {
        text = val.replace(/\\s+/g, ' ').trim();
      } else {
        try { text = JSON.stringify(val); } catch { text = String(val); }
      }
      return text.length <= PREVIEW_CHARS ? text : text.slice(0, Math.max(0, PREVIEW_CHARS - 1)) + '…';
    };

    const summarizeMap = (obj) => {
      if (!obj || typeof obj !== 'object') {
        return { available: true, keyCount: 0, totalBytes: 0, keys: [] };
      }
      const entries = Object.entries(obj).sort(([a], [b]) => a.localeCompare(b, 'en'));
      let totalBytes = 0;
      const keys = entries.map(([key, val]) => {
        const bytes = byteLen(val);
        totalBytes += bytes;
        const type = val === null ? 'null' : (Array.isArray(val) ? 'array' : typeof val);
        const item = { key, type, bytes, preview: preview(val) };
        if (Array.isArray(val)) item.itemCount = val.length;
        else if (type === 'object' && val !== null) item.keyCount = Object.keys(val).length;
        return item;
      });
      return { available: true, keyCount: keys.length, totalBytes, keys };
    };

    const storage = {};
    for (const area of ['local', 'sync', 'session', 'managed']) {
      if (!globalThis.chrome?.storage?.[area]) {
        storage[area] = { available: false, reason: 'storage.' + area + ' 不可用或未声明 storage 权限' };
        continue;
      }
      try {
        const items = await chrome.storage[area].get(null);
        storage[area] = summarizeMap(items);
      } catch (err) {
        storage[area] = { available: false, reason: String((err && err.message) || err) };
      }
    }

    const inspectIdb = async () => {
      if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') {
        return { supported: false, databases: [] };
      }
      const dbs = await indexedDB.databases();
      const results = [];
      for (const info of dbs) {
        if (!info?.name) continue;
        const entry = { name: info.name, version: info.version || 0, stores: [] };
        try {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open(info.name);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error('open failed'));
            req.onblocked = () => reject(new Error('database blocked'));
          });
          try {
            const storeNames = [...db.objectStoreNames];
            if (storeNames.length > 0) {
              const tx = db.transaction(storeNames, 'readonly');
              for (const storeName of storeNames) {
                const os = tx.objectStore(storeName);
                const count = await new Promise((resolve, reject) => {
                  const req = os.count();
                  req.onsuccess = () => resolve(req.result);
                  req.onerror = () => reject(req.error);
                });
                entry.stores.push({
                  name: storeName,
                  count,
                  keyPath: os.keyPath ?? null,
                  autoIncrement: Boolean(os.autoIncrement),
                  indexNames: [...os.indexNames],
                });
              }
            }
          } finally {
            db.close();
          }
        } catch (err) {
          entry.error = String((err && err.message) || err);
        }
        results.push(entry);
      }
      return { supported: true, databases: results };
    };

    const indexedDBSummary = await inspectIdb();

    const runtime = {};
    if (globalThis.chrome?.alarms?.getAll) {
      try {
        const alarms = await chrome.alarms.getAll();
        runtime.alarms = alarms.map((a) => ({
          name: a.name,
          scheduledTime: a.scheduledTime,
          periodInMinutes: a.periodInMinutes ?? null,
        }));
      } catch {
      }
    }
    if (globalThis.chrome?.permissions?.getAll) {
      try {
        runtime.permissions = await chrome.permissions.getAll();
      } catch {
      }
    }
    if (globalThis.chrome?.tabs?.query) {
      try {
        const tabs = await chrome.tabs.query({});
        runtime.tabsCount = tabs.length;
      } catch {
      }
    }

    return { storage, indexedDB: indexedDBSummary, runtime };
  })()`;
}

function buildIndexedDbDrillExpression({ dbName, storeName = null, key = null, limit = 10, offset = 0 }) {
  return `(async () => {
    if (typeof indexedDB === 'undefined') {
      throw new Error('当前上下文不支持 IndexedDB');
    }
    const dbName = ${JSON.stringify(dbName)};
    const storeName = ${JSON.stringify(storeName)};
    const rawKey = ${JSON.stringify(key)};
    const limit = ${Math.max(1, Number(limit) || 10)};
    const offset = ${Math.max(0, Number(offset) || 0)};

    if (typeof indexedDB.databases === 'function') {
      const dbs = await indexedDB.databases();
      if (!dbs.some((d) => d.name === dbName)) {
        throw new Error('未找到 IndexedDB 数据库：' + dbName);
      }
    }

    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('无法打开数据库'));
      req.onblocked = () => reject(new Error('数据库被阻塞'));
    });

    try {
      const storeNames = [...db.objectStoreNames];
      if (!storeName) {
        const stores = [];
        if (storeNames.length > 0) {
          const tx = db.transaction(storeNames, 'readonly');
          for (const name of storeNames) {
            const os = tx.objectStore(name);
            const count = await new Promise((resolve, reject) => {
              const req = os.count();
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error);
            });
            stores.push({
              name,
              count,
              keyPath: os.keyPath ?? null,
              autoIncrement: Boolean(os.autoIncrement),
              indexNames: [...os.indexNames],
            });
          }
        }
        return { mode: 'indexeddb-db', db: dbName, version: db.version, stores };
      }

      if (!storeNames.includes(storeName)) {
        throw new Error('数据库 ' + dbName + ' 中不存在对象存储：' + storeName + '（可选：' + storeNames.join(', ') + '）');
      }

      const tx = db.transaction([storeName], 'readonly');
      const os = tx.objectStore(storeName);

      if (rawKey !== null) {
        let parsedKey = rawKey;
        try {
          const candidate = JSON.parse(rawKey);
          if (typeof candidate === 'number' || typeof candidate === 'string' || Array.isArray(candidate)) {
            parsedKey = candidate;
          }
        } catch {
        }

        const getByKey = (lookupKey) => new Promise((resolve, reject) => {
          try {
            const req = os.get(lookupKey);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          } catch (err) {
            resolve(undefined);
          }
        });

        let value = await getByKey(parsedKey);
        let matchedKey = parsedKey;
        if (value === undefined && parsedKey !== rawKey) {
          value = await getByKey(rawKey);
          matchedKey = rawKey;
        }
        return {
          mode: 'indexeddb-record',
          db: dbName,
          store: storeName,
          key: matchedKey,
          found: value !== undefined,
          value: value === undefined ? null : value,
        };
      }

      const totalCount = await new Promise((resolve, reject) => {
        const req = os.count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });

      const items = await new Promise((resolve, reject) => {
        const collected = [];
        let skipped = false;
        const req = os.openCursor();
        req.onerror = () => reject(req.error);
        req.onsuccess = (event) => {
          const cursor = event.target.result;
          if (!cursor) {
            resolve(collected);
            return;
          }
          if (offset > 0 && !skipped) {
            skipped = true;
            cursor.advance(offset);
            return;
          }
          collected.push({ key: cursor.key, value: cursor.value });
          if (collected.length >= limit) {
            resolve(collected);
            return;
          }
          cursor.continue();
        };
      });

      return {
        mode: 'indexeddb-store',
        db: dbName,
        store: storeName,
        totalCount,
        offset,
        limit,
        hasMore: offset + items.length < totalCount,
        items,
      };
    } finally {
      db.close();
    }
  })()`;
}

export async function inspectExtensionData({
  client,
  controller,
  extension,
  manifestMetadata = null,
  db = null,
  store = null,
  key = null,
  limit = 10,
  offset = 0,
  maxChars = 4000,
  previewChars = 80,
}) {
  return controller.withExtensionTargetSession(
    extension.id,
    async (sessionId, target, meta) => {
      const expression = db
        ? buildIndexedDbDrillExpression({ dbName: db, storeName: store, key, limit, offset })
        : buildSummaryExpression(previewChars);

      const response = await client.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      }, { sessionId, timeoutMs: 15000 });

      if (response.exceptionDetails) {
        const detail = response.exceptionDetails.exception?.description ||
          response.exceptionDetails.text ||
          '读取扩展数据失败';
        throw new CliError(detail);
      }

      const raw = response.result?.value || {};
      const header = {
        extension: {
          id: extension.id,
          name: extension.name,
          version: extension.version || '',
        },
        context: {
          type: target.type,
          url: target.url,
          wokenServiceWorker: Boolean(meta.wokenSw),
          temporaryPage: Boolean(meta.temporaryPage),
        },
      };

      if (!db) {
        return {
          mode: 'summary',
          ...header,
          storage: raw.storage || {},
          indexedDB: raw.indexedDB || { supported: false, databases: [] },
          runtime: raw.runtime || {},
        };
      }

      if (raw.mode === 'indexeddb-record') {
        const bounded = raw.found ? truncateValue(raw.value, { maxChars }) : { value: null, truncated: false, originalBytes: 0 };
        return {
          ...header,
          mode: 'indexeddb-record',
          db: raw.db,
          store: raw.store,
          key: raw.key,
          found: raw.found,
          value: bounded.value,
          truncated: bounded.truncated,
          originalBytes: bounded.originalBytes,
        };
      }

      if (raw.mode === 'indexeddb-store') {
        const boundedItems = (raw.items || []).map((item) => {
          const bounded = truncateValue(item.value, { maxChars });
          return {
            key: item.key,
            value: bounded.value,
            ...(bounded.truncated ? { truncated: true, originalBytes: bounded.originalBytes } : {}),
          };
        });
        return {
          ...header,
          mode: 'indexeddb-store',
          db: raw.db,
          store: raw.store,
          totalCount: raw.totalCount,
          offset: raw.offset,
          limit: raw.limit,
          hasMore: raw.hasMore,
          items: boundedItems,
        };
      }

      return {
        ...header,
        ...raw,
      };
    },
    { manifestMetadata },
  );
}

function buildPageStateExpression({ selector = null, maxText = 2000, maxElements = 80, includeShadow = true, previewChars = 80 }) {
  return `(() => {
    const SELECTOR = ${JSON.stringify(selector)};
    const MAX_TEXT = ${Math.max(0, Number(maxText) || 0)};
    const MAX_ELEMENTS = ${Math.max(0, Number(maxElements) || 0)};
    const INCLUDE_SHADOW = ${Boolean(includeShadow)};
    const PREVIEW_CHARS = ${Number(previewChars) || 80};
    const encoder = new TextEncoder();

    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG']);
    const INTERACTIVE_ROLES = new Set([
      'button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio',
      'switch', 'tab', 'menuitem', 'combobox', 'option', 'slider',
    ]);

    const shortText = (value, max = 100) => {
      if (!value) return '';
      const clean = String(value).replace(/\\s+/g, ' ').trim();
      return clean.length <= max ? clean : clean.slice(0, Math.max(0, max - 1)) + '…';
    };

    const isVisible = (el) => {
      if (!el || el.nodeType !== 1) return false;
      if (el.hidden) return false;
      try {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 || rect.height > 0;
      } catch {
        return true;
      }
    };

    const describeSelectorPart = (el) => {
      if (!el || !el.tagName) return '';
      const tag = el.tagName.toLowerCase();
      if (el.id) return '#' + CSS.escape(el.id);
      const testId = el.getAttribute?.('data-testid') || el.getAttribute?.('data-test-id');
      if (testId) return tag + '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
      const name = el.getAttribute?.('name');
      if (name) return tag + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
      const classes = typeof el.className === 'string'
        ? el.className.trim().split(/\\s+/).filter((c) => c && c.length < 36).slice(0, 2)
        : [];
      return classes.length > 0 ? tag + '.' + classes.map((c) => CSS.escape(c)).join('.') : tag;
    };

    const buildSelector = (el) => {
      const segments = [];
      let current = el;
      let hops = 0;
      while (current && current.nodeType === 1 && hops < 6) {
        const part = describeSelectorPart(current);
        segments.unshift(part);
        if (current.id) break;
        const parent = current.parentNode;
        if (parent && parent.nodeType === 11 && parent.host) {
          segments.unshift('>>>');
          current = parent.host;
        } else {
          current = current.parentElement;
        }
        hops += 1;
      }
      return segments.join(' ').replace(/\\s+>>>\\s+/g, ' >>> ');
    };

    const queryDeep = (sel) => {
      if (!sel) return null;
      if (sel.includes('>>>')) {
        const parts = sel.split('>>>').map((p) => p.trim()).filter(Boolean);
        let root = document;
        let found = null;
        for (let i = 0; i < parts.length; i += 1) {
          found = root.querySelector(parts[i]);
          if (!found) return null;
          if (i < parts.length - 1) {
            if (!found.shadowRoot) return null;
            root = found.shadowRoot;
          }
        }
        return found;
      }

      const direct = document.querySelector(sel);
      if (direct || !INCLUDE_SHADOW) return direct;

      const queue = [document];
      const seen = new Set();
      while (queue.length > 0) {
        const root = queue.shift();
        if (!root || seen.has(root)) continue;
        seen.add(root);
        try {
          const hit = root.querySelector(sel);
          if (hit) return hit;
        } catch {
          return null;
        }
        const elements = root.querySelectorAll ? root.querySelectorAll('*') : [];
        for (const el of elements) {
          if (el.shadowRoot) queue.push(el.shadowRoot);
        }
      }
      return null;
    };

    let scopeRoot = document.body || document.documentElement;
    let scopeMatched = true;
    let scopeSelector = null;

    if (SELECTOR) {
      const found = queryDeep(SELECTOR);
      if (!found) {
        return { selectorNotFound: true, selector: SELECTOR };
      }
      scopeRoot = found;
      scopeSelector = buildSelector(found);
    }

    const shadowHosts = [];
    const textChunks = [];
    const interactive = [];
    let totalInteractiveCount = 0;

    const isInteractiveElement = (el) => {
      const tag = el.tagName;
      if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'SUMMARY') {
        return !(tag === 'INPUT' && el.type === 'hidden');
      }
      if (tag === 'A' && el.hasAttribute('href')) return true;
      if (el.isContentEditable) return true;
      const role = el.getAttribute?.('role');
      if (role && INTERACTIVE_ROLES.has(role.toLowerCase())) return true;
      return false;
    };

    const getLabel = (el) => {
      const aria = el.getAttribute?.('aria-label');
      if (aria) return shortText(aria, 100);
      if (el.id) {
        try {
          const label = el.getRootNode()?.querySelector?.('label[for="' + CSS.escape(el.id) + '"]');
          if (label?.textContent) return shortText(label.textContent, 100);
        } catch {
        }
      }
      const title = el.getAttribute?.('title');
      if (title) return shortText(title, 100);
      const text = el.innerText || el.textContent || '';
      return shortText(text, 100);
    };

    const walk = (node, inShadow) => {
      if (!node) return;
      if (node.nodeType === 3) {
        const text = node.nodeValue?.replace(/\\s+/g, ' ').trim();
        if (text) textChunks.push(text);
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 11) return;

      if (node.nodeType === 1) {
        if (SKIP_TAGS.has(node.tagName)) return;
        if (node !== scopeRoot && !isVisible(node)) return;

        if (INCLUDE_SHADOW && node.shadowRoot) {
          if (shadowHosts.length < 30) {
            shadowHosts.push({
              selector: buildSelector(node),
              tag: node.tagName.toLowerCase(),
              id: node.id || null,
              childCount: node.shadowRoot.children.length,
              textPreview: shortText(node.shadowRoot.textContent || '', PREVIEW_CHARS),
            });
          }
          walk(node.shadowRoot, true);
        }

        if (isInteractiveElement(node)) {
          totalInteractiveCount += 1;
          if (interactive.length < MAX_ELEMENTS) {
            const rect = node.getBoundingClientRect();
            const tag = node.tagName.toLowerCase();
            const type = node.getAttribute?.('type') || null;
            const item = {
              tag,
              role: node.getAttribute?.('role') || null,
              type,
              id: node.id || null,
              name: node.getAttribute?.('name') || null,
              text: getLabel(node),
              disabled: Boolean(node.disabled || node.getAttribute?.('aria-disabled') === 'true'),
              inShadow,
              selector: buildSelector(node),
              rect: {
                x: Math.round(rect.x),
                y: Math.round(rect.y),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              },
            };
            if (node.placeholder) item.placeholder = shortText(node.placeholder, 80);
            if (tag === 'input' || tag === 'textarea' || tag === 'select') {
              item.value = type === 'password' ? '***' : shortText(node.value ?? '', 120);
            }
            if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
              item.checked = Boolean(node.checked);
            }
            if (tag === 'a' && node.href) {
              item.href = shortText(node.href, 160);
            }
            interactive.push(item);
          }
        }
      }

      for (const child of node.childNodes) {
        walk(child, inShadow);
      }
    };

    if (scopeRoot) {
      walk(scopeRoot, Boolean(scopeRoot.getRootNode && scopeRoot.getRootNode().nodeType === 11));
    }

    const fullText = textChunks.join(' ').replace(/\\s+/g, ' ').trim();
    const textTruncated = MAX_TEXT > 0 && fullText.length > MAX_TEXT;
    const text = MAX_TEXT > 0 ? fullText.slice(0, MAX_TEXT) : fullText;

    // Active element (drilling into shadow roots)
    let active = document.activeElement;
    let activeInShadow = false;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) {
      active = active.shadowRoot.activeElement;
      activeInShadow = true;
    }
    const activeElement = active && active !== document.body && active !== document.documentElement
      ? {
          tag: active.tagName.toLowerCase(),
          id: active.id || null,
          role: active.getAttribute?.('role') || null,
          type: active.getAttribute?.('type') || null,
          name: active.getAttribute?.('name') || null,
          text: getLabel(active),
          inShadow: activeInShadow,
          selector: buildSelector(active),
        }
      : null;

    const summarizeWebStorage = (storeObj) => {
      try {
        const keys = [];
        let totalBytes = 0;
        for (let i = 0; i < storeObj.length; i += 1) {
          const key = storeObj.key(i);
          const val = storeObj.getItem(key) ?? '';
          const bytes = encoder.encode(val).length;
          totalBytes += bytes;
          keys.push({ key, bytes, preview: shortText(val, PREVIEW_CHARS) });
        }
        keys.sort((a, b) => a.key.localeCompare(b.key, 'en'));
        return { available: true, keyCount: keys.length, totalBytes, keys };
      } catch (err) {
        return { available: false, reason: String((err && err.message) || err) };
      }
    };

    return {
      page: {
        url: location.href,
        title: document.title,
        readyState: document.readyState,
        visibilityState: document.visibilityState,
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight,
          scrollX: Math.round(window.scrollX),
          scrollY: Math.round(window.scrollY),
          scrollWidth: document.documentElement?.scrollWidth || 0,
          scrollHeight: document.documentElement?.scrollHeight || 0,
        },
        activeElement,
      },
      scope: {
        selector: SELECTOR,
        resolvedSelector: scopeSelector,
        includeShadow: INCLUDE_SHADOW,
        matched: scopeMatched,
      },
      shadowHosts,
      text,
      textLength: fullText.length,
      textTruncated,
      interactiveElements: interactive,
      totalInteractiveCount,
      elementsTruncated: totalInteractiveCount > interactive.length,
      webStorage: {
        localStorage: summarizeWebStorage(window.localStorage),
        sessionStorage: summarizeWebStorage(window.sessionStorage),
      },
    };
  })()`;
}

export async function inspectPageState({
  client,
  target,
  selector = null,
  maxText = 2000,
  maxElements = 80,
  includeShadow = true,
  previewChars = 80,
}) {
  const attached = await client.send('Target.attachToTarget', {
    targetId: target.targetId,
    flatten: true,
  }, { timeoutMs: 5000 });
  const sessionId = attached?.sessionId;
  if (!sessionId) {
    throw new CliError(`无法附加到页面目标：${target.targetId}`);
  }

  try {
    const response = await client.send('Runtime.evaluate', {
      expression: buildPageStateExpression({ selector, maxText, maxElements, includeShadow, previewChars }),
      awaitPromise: false,
      returnByValue: true,
    }, { sessionId, timeoutMs: 15000 });

    if (response.exceptionDetails) {
      const detail = response.exceptionDetails.exception?.description ||
        response.exceptionDetails.text ||
        '采集页面状态失败';
      throw new CliError(detail);
    }

    const value = response.result?.value;
    if (value?.selectorNotFound) {
      throw new CliError(`页面 ${target.url} 中未找到匹配选择器 "${selector}" 的元素`);
    }

    return {
      target: {
        targetId: target.targetId,
        type: target.type,
        url: target.url,
        title: target.title || value?.page?.title || '',
      },
      ...value,
    };
  } finally {
    await client.send('Target.detachFromTarget', { sessionId }, { timeoutMs: 1000 }).catch(() => {});
  }
}
