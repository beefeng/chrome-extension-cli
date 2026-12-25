import test from 'node:test';
import assert from 'node:assert/strict';
import { matchChromeUrlPattern } from '../../src/core/chrome.js';
import {
  formatRemoteObject,
  formatStackTrace,
  formatTargetLabel,
  resolveOpenUrl,
} from '../../src/inspectors/target-inspector.js';

test('matchChromeUrlPattern matches Chrome manifest match patterns and wildcards', () => {
  assert.equal(matchChromeUrlPattern('<all_urls>', 'https://example.com/a'), true);
  assert.equal(matchChromeUrlPattern('<all_urls>', 'chrome://extensions/'), false);
  assert.equal(matchChromeUrlPattern('*://*.example.com/*', 'https://sub.example.com/path?x=1'), true);
  assert.equal(matchChromeUrlPattern('*://*.example.com/*', 'http://example.com/'), true);
  assert.equal(matchChromeUrlPattern('*://*.example.com/*', 'https://notexample.com/'), false);
  assert.equal(matchChromeUrlPattern('http://127.0.0.1/*', 'http://127.0.0.1:8080/test'), true);
  assert.equal(matchChromeUrlPattern('http://127.0.0.1/*', 'https://127.0.0.1:8080/test'), false);
  assert.equal(matchChromeUrlPattern('example.com', 'https://app.example.com/page'), true);
});

test('formatRemoteObject formats primitives, errors, and previews', () => {
  assert.equal(formatRemoteObject({ type: 'undefined' }), 'undefined');
  assert.equal(formatRemoteObject({ type: 'object', subtype: 'null' }), 'null');
  assert.equal(formatRemoteObject({ type: 'string', value: 'hello' }), 'hello');
  assert.equal(formatRemoteObject({ type: 'number', value: 42 }), '42');
  assert.equal(
    formatRemoteObject({ type: 'object', subtype: 'error', description: 'Error: boom' }),
    'Error: boom',
  );
  assert.equal(
    formatRemoteObject({
      type: 'object',
      preview: {
        type: 'object',
        properties: [
          { name: 'a', value: '1' },
          { name: 'b', value: 'ok' },
        ],
        overflow: false,
      },
    }),
    '{a: 1, b: ok}',
  );
});

test('formatStackTrace and formatTargetLabel produce concise debug labels', () => {
  const stack = formatStackTrace({
    callFrames: [
      { functionName: 'init', url: 'chrome-extension://abc/bg.js', lineNumber: 9, columnNumber: 4 },
    ],
  });
  assert.deepEqual(stack, ['init (chrome-extension://abc/bg.js:10:5)']);

  assert.equal(formatTargetLabel({ type: 'service_worker', url: 'chrome-extension://abc/bg.js' }, 'abc'), 'sw');
  assert.equal(
    formatTargetLabel({ type: 'page', url: 'chrome-extension://abc/sidepanel.html?tab=1' }, 'abc'),
    'sidepanel.html',
  );
  assert.equal(
    formatTargetLabel({ type: 'page', url: 'http://127.0.0.1:3000/demo' }, 'abc'),
    'page:127.0.0.1:3000/demo',
  );
});

test('resolveOpenUrl expands relative extension paths and preserves full URLs', () => {
  assert.equal(resolveOpenUrl('https://example.com', 'abc'), 'https://example.com');
  assert.equal(resolveOpenUrl('sidepanel.html', 'abc'), 'chrome-extension://abc/sidepanel.html');
  assert.equal(resolveOpenUrl('/options.html?x=1', 'abc'), 'chrome-extension://abc/options.html?x=1');
  assert.throws(() => resolveOpenUrl('options.html', null), /without an extension ID/);
});
