import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FILE_READ_ERROR, readOrRecord } from './source-read.mjs';

test('the read code keeps its published spelling', () => {
  assert.equal(FILE_READ_ERROR, 'file-read-error');
});

test('the shared read step returns text, or records one read finding and returns undefined', () => {
  const missing = () => {
    throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
  };
  const findings = [];
  assert.equal(
    readOrRecord(() => 'text', 'a\\b.mjs', findings, { path: 'a/b.mjs' }),
    'text',
  );
  assert.equal(
    readOrRecord(() => 7, 'a\\b.mjs', findings, { path: 'a/b.mjs' }),
    undefined,
  );
  assert.equal(readOrRecord(missing, 'c.json', findings), undefined);
  assert.equal(readOrRecord(missing, 'd.json', findings, { reader: 'the reader', absent: null }), null);
  assert.equal(
    readOrRecord(() => null, 'e.json', findings, { reader: 'the reader', absent: null }),
    undefined,
  );
  assert.deepEqual(findings, [
    {
      code: 'file-read-error',
      path: 'a/b.mjs',
      line: 1,
      message: 'cannot read: the source reader did not return text',
    },
    { code: 'file-read-error', path: 'c.json', line: 1, message: 'cannot read: no such file' },
    { code: 'file-read-error', path: 'e.json', line: 1, message: 'cannot read: the reader did not return text' },
  ]);
});
