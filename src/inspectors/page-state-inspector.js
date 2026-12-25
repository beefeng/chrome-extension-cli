import { CliError } from '../utils/errors.js';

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
    throw new CliError(`Failed to attach to page target: ${target.targetId}`);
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
        'Failed to inspect page state';
      throw new CliError(detail);
    }

    const value = response.result?.value;
    if (value?.selectorNotFound) {
      throw new CliError(`No element matching selector "${selector}" found on ${target.url}`);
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
