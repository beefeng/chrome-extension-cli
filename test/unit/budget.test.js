import test from 'node:test';
import assert from 'node:assert/strict';
import {
  byteLength,
  previewValue,
  summarizeKeyValueMap,
  truncateValue,
} from '../../src/utils/budget.js';

test('previewValue and byteLength handle primitives, objects, and long strings', () => {
  assert.equal(byteLength('hello'), 5);
  assert.equal(byteLength('café'), 5);
  assert.equal(previewValue('short text', 40), 'short text');
  assert.equal(previewValue('a'.repeat(100), 10), `${'a'.repeat(9)}…`);
  assert.equal(previewValue({ a: 1 }, 40), '{"a":1}');
});

test('summarizeKeyValueMap reports key counts, byte sizes, and bounded previews', () => {
  const big = 'x'.repeat(5000);
  const summary = summarizeKeyValueMap({
    big,
    list: [1, 2, 3],
    obj: { a: 1, b: 2 },
  }, { previewChars: 20 });

  assert.equal(summary.keyCount, 3);
  assert.ok(summary.totalBytes > 5000);
  const bigEntry = summary.keys.find((k) => k.key === 'big');
  assert.equal(bigEntry.type, 'string');
  assert.equal(bigEntry.bytes, 5000);
  assert.equal(bigEntry.preview.length, 20);

  const listEntry = summary.keys.find((k) => k.key === 'list');
  assert.equal(listEntry.type, 'array');
  assert.equal(listEntry.itemCount, 3);

  const objEntry = summary.keys.find((k) => k.key === 'obj');
  assert.equal(objEntry.type, 'object');
  assert.equal(objEntry.keyCount, 2);
});

test('truncateValue bounds large strings, arrays, and nested objects while tracking originalBytes', () => {
  const small = truncateValue({ ok: true }, { maxChars: 200 });
  assert.equal(small.truncated, false);
  assert.deepEqual(small.value, { ok: true });

  const hugeString = truncateValue('z'.repeat(2000), { maxChars: 100 });
  assert.equal(hugeString.truncated, true);
  assert.equal(hugeString.originalBytes, 2000);
  assert.ok(String(hugeString.value).includes('truncated'));

  const hugeArray = truncateValue(Array.from({ length: 100 }, (_, i) => i), {
    maxChars: 5000,
    maxArrayItems: 5,
  });
  assert.equal(hugeArray.truncated, true);
  assert.equal(hugeArray.value.length, 6);

  const unlimited = truncateValue('w'.repeat(5000), { maxChars: 0 });
  assert.equal(unlimited.truncated, false);
  assert.equal(unlimited.value.length, 5000);
});
