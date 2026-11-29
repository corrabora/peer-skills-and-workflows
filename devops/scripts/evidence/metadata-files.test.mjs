import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  METADATA_FILE_LIMIT,
  decodeMetadata,
  readMetadata,
  readMetadataValue,
  serializeMetadata,
  writeMetadata,
} from './metadata-files.mjs';
import { paddedTo } from './test-bytes.mjs';

// The one decoding rule for in-bound bytes, which every consumer of the five
// parsed files applies: strict UTF-8, then one JSON value. Invalid bytes are
// refused with the decoder's own error, never replaced; a byte order mark,
// an empty file and trailing content are refused by the parser; valid text,
// an encoded U+FFFD included, is admitted as it is.
test('the shared decoder admits valid UTF-8 JSON and refuses invalid bytes, a byte order mark, an empty file and trailing content', () => {
  const text = (string) => Buffer.from(string, 'utf8');
  assert.deepEqual(decodeMetadata(text('{"host":"plain"}\n')), { host: 'plain' });
  assert.deepEqual(decodeMetadata(text('{"host":"héllo 😀"}')), { host: 'héllo 😀' });
  assert.deepEqual(
    decodeMetadata(Buffer.concat([text('{"host":"a'), Buffer.from([0xef, 0xbf, 0xbd]), text('b"}')])),
    { host: 'a\uFFFDb' },
    'an encoded U+FFFD is the character it encodes',
  );
  for (const [what, sequence] of [
    ['an invalid byte', [0xff]],
    ['a truncated sequence', [0xe2, 0x82]],
    ['an overlong sequence', [0xc0, 0xaf]],
  ]) {
    const bytes = Buffer.concat([text('{"host":"a'), Buffer.from(sequence), text('b"}')]);
    assert.throws(
      () => decodeMetadata(bytes),
      (error) => error instanceof TypeError && error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA',
      `${what} is refused by the decoder, not replaced`,
    );
    assert.deepEqual(
      JSON.parse(bytes.toString('utf8')),
      { host: `a${'\uFFFD'.repeat(sequence.length === 2 && sequence[0] === 0xc0 ? 2 : 1)}b` },
      'the lossy conversion would have accepted it',
    );
  }
  for (const [what, bytes] of [
    ['a byte order mark', text('\uFEFF{"host":"plain"}')],
    ['an empty file', Buffer.alloc(0)],
    ['trailing content', text('{"host":"plain"}\n{}')],
    ['malformed JSON', text('not json {')],
  ]) {
    assert.throws(() => decodeMetadata(bytes), SyntaxError, `${what} is refused by the parser`);
  }
});

// JSON.parse keeps the last of two values silently, so the decoder refuses an
// object that names a member twice, at any depth and however the name is
// escaped. The same name in different objects, a name that only looks
// like a member inside a string, and distinct names are admitted.
test('the shared decoder refuses a repeated member name at any depth and admits the neighbors', () => {
  const text = (string) => Buffer.from(string, 'utf8');
  for (const [what, json] of [
    ['at the top level', '{"result":"fail","result":"pass"}'],
    ['in a nested object', '{"runtime":{"platform":"a","x":1,"platform":"b"}}'],
    ['in an object inside an array', '[{"name":"a"},{"name":"b","args":[],"name":"c"}]'],
    ['after a nested value', '{"a":{"b":[1,{"c":2}]},"a":3}'],
    ['spelled with an escape', '{"result":1,"\\u0072esult":2}'],
    ['with whitespace around it', '{ "a" : 1 ,\n  "a" : 2 }'],
  ]) {
    assert.throws(
      () => decodeMetadata(text(json)),
      (error) => error instanceof SyntaxError && /Repeated member name/u.test(error.message),
      `a repeated name ${what} is refused`,
    );
  }
  for (const [what, json, value] of [
    ['the same name in sibling objects', '[{"a":1},{"a":2}]', [{ a: 1 }, { a: 2 }]],
    ['the same name at different depths', '{"a":{"a":1}}', { a: { a: 1 } }],
    ['a name inside a string value', '{"a":"\\",\\"a\\":","b":"a"}', { a: '","a":', b: 'a' }],
    ['names differing only by case', '{"a":1,"A":2}', { a: 1, A: 2 }],
  ]) {
    assert.deepEqual(decodeMetadata(text(json)), value, `${what} is admitted`);
  }
});

test('the bound is 16 MiB and the serialized form is two-space JSON with a final newline, counted as UTF-8 bytes', () => {
  assert.equal(METADATA_FILE_LIMIT, 16_777_216);
  const bytes = serializeMetadata({ a: 'é' });
  assert.equal(bytes.toString('utf8'), '{\n  "a": "é"\n}\n');
  assert.equal(bytes.length, '{\n  "a": "é"\n}\n'.length + 1, 'a two-byte character counts twice');
});

test('a writer stores exact bytes at the bound and refuses one byte more before writing anything', (t) => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'evidence metadata-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const at = path.join(directory, 'at.json');
  const value = paddedTo(METADATA_FILE_LIMIT);
  assert.equal(writeMetadata(at, value), METADATA_FILE_LIMIT);
  assert.deepEqual(fs.readFileSync(at), serializeMetadata(value), 'the stored bytes are the serialized form');
  assert.equal(
    Buffer.byteLength(JSON.stringify(value, null, 2), 'utf8'),
    METADATA_FILE_LIMIT - 1,
    'the final newline is the last byte of the count',
  );
  const above = path.join(directory, 'above.json');
  assert.throws(
    () => writeMetadata(above, paddedTo(METADATA_FILE_LIMIT + 1), { flag: 'wx' }),
    (error) =>
      error.code === 'metadata-too-large' &&
      error.file === above &&
      error.bytes === METADATA_FILE_LIMIT + 1 &&
      error.limit === METADATA_FILE_LIMIT &&
      error.message.includes('above.json would hold 16777217 bytes, more than the 16777216-byte bound'),
  );
  assert.equal(fs.existsSync(above), false, 'nothing is written for a refused value');
  // Formatting is counted: a value whose compact form fits but whose stored form does not is refused.
  const compact = { list: Array.from({ length: 2_500_000 }, (_, index) => index % 10) };
  assert.ok(JSON.stringify(compact).length < METADATA_FILE_LIMIT, 'compact form fits');
  assert.ok(serializeMetadata(compact).length > METADATA_FILE_LIMIT, 'stored form does not');
  assert.throws(() => writeMetadata(path.join(directory, 'compact.json'), compact), { code: 'metadata-too-large' });
  assert.equal(fs.existsSync(path.join(directory, 'compact.json')), false);
});

/**
 * Run `action` while test-local wrappers stand in for `fs.openSync`,
 * `fs.readSync` and `fs.closeSync`: each delegates to the real operation and
 * records the descriptors the action opens and closes. With `failRead`, a
 * read on a descriptor the action opened throws that error instead of
 * reading, which induces a failure after the open. The real operations are
 * restored before this returns, whether the action returned or threw, so no
 * wrapper outlives its call.
 */
function observingDescriptors(action, { failRead } = {}) {
  const real = { openSync: fs.openSync, readSync: fs.readSync, closeSync: fs.closeSync };
  const opened = [];
  const closed = [];
  fs.openSync = function openSync(file, ...rest) {
    const descriptor = real.openSync.call(this, file, ...rest);
    opened.push({ descriptor, file });
    return descriptor;
  };
  fs.readSync = function readSync(descriptor, ...rest) {
    if (failRead && opened.some((entry) => entry.descriptor === descriptor)) throw failRead;
    return real.readSync.call(this, descriptor, ...rest);
  };
  fs.closeSync = function closeSync(descriptor, ...rest) {
    closed.push(descriptor);
    return real.closeSync.call(this, descriptor, ...rest);
  };
  let outcome;
  try {
    outcome = { value: action() };
  } catch (error) {
    outcome = { error };
  } finally {
    Object.assign(fs, real);
  }
  return { ...outcome, opened, closed };
}

test('a reader returns the whole buffer at or below the bound and overflow without decoding above it', (t) => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'evidence metadata-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const [name, size] of [
    ['below', METADATA_FILE_LIMIT - 1],
    ['at', METADATA_FILE_LIMIT],
  ]) {
    const file = path.join(directory, name);
    const content = Buffer.alloc(size, 0x7b);
    fs.writeFileSync(file, content);
    const read = readMetadata(file);
    assert.equal(read.overflow, false);
    assert.equal(read.bytes.length, size);
    assert.deepEqual(read.bytes, content);
  }
  const above = path.join(directory, 'above');
  fs.writeFileSync(above, Buffer.alloc(METADATA_FILE_LIMIT + 1, 0x7b));
  assert.deepEqual(readMetadata(above), { bytes: null, overflow: true });
  const far = path.join(directory, 'far');
  fs.writeFileSync(far, Buffer.alloc(3 * METADATA_FILE_LIMIT, 0x7b));
  assert.deepEqual(readMetadata(far), { bytes: null, overflow: true });
  assert.throws(() => readMetadata(path.join(directory, 'absent')), { code: 'ENOENT' });
});

// Every consumer of a parsed file reads it through one sequence: the bounded
// read, the overflow test and the shared decoder. The tagged result says which
// step stopped, so each consumer maps it to its own finding, code or reason.
test('the tagged reader names a read failure, an overflow, an undecodable file or the value with its bytes', (t) => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'evidence metadata-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const valid = path.join(directory, 'valid.json');
  const bytes = serializeMetadata({ sequence: 1 });
  fs.writeFileSync(valid, bytes);
  assert.deepEqual(readMetadataValue(valid), { kind: 'value', value: { sequence: 1 }, bytes });
  const above = path.join(directory, 'above.json');
  fs.writeFileSync(above, Buffer.alloc(METADATA_FILE_LIMIT + 1, 0x20));
  assert.deepEqual(readMetadataValue(above), { kind: 'too-large' }, 'nothing beyond the bound is decoded');
  const undecodable = path.join(directory, 'undecodable.json');
  fs.writeFileSync(undecodable, 'not a json value');
  const refused = readMetadataValue(undecodable);
  assert.equal(refused.kind, 'undecodable');
  assert.ok(refused.error instanceof SyntaxError, 'the decoder error is kept');
  const absent = readMetadataValue(path.join(directory, 'absent.json'));
  assert.equal(absent.kind, 'unreadable');
  assert.equal(absent.error.code, 'ENOENT', 'the read error is kept as it occurred');
});

// The descriptor the reader opens is observed through the operations it
// calls, not through a host directory such as `/dev/fd`, so the observation
// holds on every platform the collector matrix selects.
test('a reader closes the descriptor it opened, on far overflow and on a read failure after opening', (t) => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'evidence metadata-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const far = path.join(directory, 'far');
  fs.writeFileSync(far, Buffer.alloc(3 * METADATA_FILE_LIMIT, 0x7b));
  const real = { openSync: fs.openSync, readSync: fs.readSync, closeSync: fs.closeSync };
  const overflow = observingDescriptors(() => readMetadata(far));
  assert.deepEqual(overflow.value, { bytes: null, overflow: true });
  assert.deepEqual(
    overflow.opened.map(({ file }) => file),
    [far],
    'the reader opened the file once and nothing else',
  );
  assert.deepEqual(overflow.closed, [overflow.opened[0].descriptor], 'that descriptor was closed, and no other');
  const induced = Object.assign(new Error('induced read failure'), { code: 'EIO' });
  const failed = observingDescriptors(() => readMetadata(far), { failRead: induced });
  assert.equal(failed.error, induced, 'the read failure propagates as it occurred');
  assert.deepEqual(
    failed.opened.map(({ file }) => file),
    [far],
  );
  assert.deepEqual(failed.closed, [failed.opened[0].descriptor], 'the descriptor is closed on the failure path too');
  assert.deepEqual(
    { openSync: fs.openSync, readSync: fs.readSync, closeSync: fs.closeSync },
    real,
    'the real operations are restored after a returning and after a throwing action',
  );
  assert.deepEqual(readMetadata(far), { bytes: null, overflow: true }, 'the real operations serve again');
});
