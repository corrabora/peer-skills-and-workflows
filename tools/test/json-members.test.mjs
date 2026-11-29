import assert from 'node:assert/strict';
import { test } from 'node:test';
import { repeatedMember } from '../lib/json-members.mjs';

// JSON.parse keeps only the last of repeated members, so the scan reads the
// text itself: it finds the first member name an object repeats, compared
// after escapes are decoded, with where it sits.
test('the first repeated member name is found with its position and its path of decoded steps', () => {
  const nested = '{"a":1,"b":{"c":1,"\\u0063":2}}';
  assert.deepEqual(repeatedMember(nested), { name: 'c', position: nested.indexOf('"\\u0063"'), path: ['b', 'c'] });
  const inArray = '{"p":[{"x":1},{"x":1,"y":[],"x":2}]}';
  assert.deepEqual(repeatedMember(inArray), { name: 'x', position: inArray.lastIndexOf('"x"'), path: ['p', 1, 'x'] });
  const root = '{"k":"a\\"b","k":0}';
  assert.deepEqual(repeatedMember(root), { name: 'k', position: root.lastIndexOf('"k"'), path: ['k'] });
});

test('unique names, the same name in sibling objects and names inside strings are not repeats', () => {
  for (const text of ['{}', '[]', '"x"', '{"a":{"a":1},"b":[{"a":1},{"a":2}]}', '{"a":"{\\"a\\":1,\\"a\\":2}"}']) {
    assert.equal(repeatedMember(text), null, text);
  }
});

test('deep nesting is scanned without recursion', () => {
  const depth = 10_000;
  assert.equal(repeatedMember(`{"profiles":${'['.repeat(depth)}"x"${']'.repeat(depth)}}`), null);
  assert.deepEqual(repeatedMember(`${'['.repeat(depth)}{"a":1,"a":2}${']'.repeat(depth)}`)?.path, [
    ...Array(depth).fill(0),
    'a',
  ]);
});
