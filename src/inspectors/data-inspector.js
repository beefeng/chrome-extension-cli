import { truncateValue } from '../utils/budget.js';
import { CliError } from '../utils/errors.js';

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
        storage[area] = { available: false, reason: 'storage.' + area + ' is unavailable or storage permission is not declared' };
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
      throw new Error('IndexedDB is not available in this context');
    }
    const dbName = ${JSON.stringify(dbName)};
    const storeName = ${JSON.stringify(storeName)};
    const rawKey = ${JSON.stringify(key)};
    const limit = ${Math.max(1, Number(limit) || 10)};
    const offset = ${Math.max(0, Number(offset) || 0)};

    if (typeof indexedDB.databases === 'function') {
      const dbs = await indexedDB.databases();
      if (!dbs.some((d) => d.name === dbName)) {
        throw new Error('IndexedDB database not found: ' + dbName);
      }
    }

    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Failed to open database'));
      req.onblocked = () => reject(new Error('Database open blocked'));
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
        throw new Error('Object store "' + storeName + '" not found in database ' + dbName + ' (available: ' + storeNames.join(', ') + ')');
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
          } catch {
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
          'Failed to inspect extension data';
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
