export function byteLength(value) {
  if (value === undefined) {
    return 0;
  }
  if (typeof value === 'string') {
    return Buffer.byteLength(value, 'utf8');
  }
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return Buffer.byteLength(String(value), 'utf8');
  }
}

export function previewValue(value, maxChars = 80) {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  let text;
  if (typeof value === 'string') {
    text = value.replace(/\s+/g, ' ').trim();
  } else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function describeValueType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

export function summarizeKeyValueMap(map, { previewChars = 80 } = {}) {
  if (!map || typeof map !== 'object') {
    return { keyCount: 0, totalBytes: 0, keys: [] };
  }
  const entries = Object.entries(map).sort(([a], [b]) => a.localeCompare(b, 'en'));
  let totalBytes = 0;
  const keys = entries.map(([key, value]) => {
    const bytes = byteLength(value);
    totalBytes += bytes;
    const type = describeValueType(value);
    const info = {
      key,
      type,
      bytes,
      preview: previewValue(value, previewChars),
    };
    if (Array.isArray(value)) {
      info.itemCount = value.length;
    } else if (type === 'object' && value !== null) {
      info.keyCount = Object.keys(value).length;
    }
    return info;
  });

  return {
    keyCount: keys.length,
    totalBytes,
    keys,
  };
}

export function truncateValue(value, {
  maxChars = 4000,
  maxStringChars = 1000,
  maxDepth = 6,
  maxArrayItems = 50,
  maxObjectKeys = 50,
} = {}) {
  const originalBytes = byteLength(value);
  if (maxChars <= 0) {
    return { value, truncated: false, originalBytes };
  }

  let truncated = false;

  const walk = (node, depth) => {
    if (node === null || node === undefined) {
      return node;
    }
    if (typeof node === 'string') {
      const limit = Math.min(maxStringChars, maxChars);
      if (node.length > limit) {
        truncated = true;
        return `${node.slice(0, limit)}… [truncated, ${node.length} chars]`;
      }
      return node;
    }
    if (typeof node !== 'object') {
      return node;
    }
    if (depth >= maxDepth) {
      truncated = true;
      return Array.isArray(node)
        ? `[Array(${node.length}) truncated at depth ${maxDepth}]`
        : `[Object(${Object.keys(node).length} keys) truncated at depth ${maxDepth}]`;
    }
    if (Array.isArray(node)) {
      const sliced = node.slice(0, maxArrayItems).map((item) => walk(item, depth + 1));
      if (node.length > maxArrayItems) {
        truncated = true;
        sliced.push(`… [${node.length - maxArrayItems} more items truncated]`);
      }
      return sliced;
    }
    const keys = Object.keys(node);
    const out = {};
    const limit = Math.min(keys.length, maxObjectKeys);
    for (let i = 0; i < limit; i += 1) {
      const key = keys[i];
      out[key] = walk(node[key], depth + 1);
    }
    if (keys.length > maxObjectKeys) {
      truncated = true;
      out.__truncatedKeys__ = keys.length - maxObjectKeys;
    }
    return out;
  };

  let result = walk(value, 0);
  let serialized;
  try {
    serialized = JSON.stringify(result);
  } catch {
    serialized = String(result);
  }
  if (serialized.length > maxChars) {
    truncated = true;
    result = `${serialized.slice(0, maxChars)}… [truncated, original ${originalBytes} bytes]`;
  }

  return {
    value: result,
    truncated,
    originalBytes,
  };
}
