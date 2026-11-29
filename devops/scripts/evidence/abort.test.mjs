import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { withAbortRecord } from './abort.mjs';
import { METADATA_FILE_LIMIT, serializeMetadata } from './metadata-files.mjs';

const identity = {
  checkout: '/checkout',
  sequence: 3,
  head: 'a'.repeat(40),
  indexTree: 'b'.repeat(40),
  selectionDigest: `sha256:${'c'.repeat(64)}`,
};
const failing = (directory, failure) => {
  try {
    withAbortRecord(directory, identity, () => {
      throw failure;
    });
  } catch (error) {
    return error;
  }
  throw new Error('withAbortRecord must rethrow');
};

test('a completed run returns its value and writes no abort record', (t) => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'evidence abort-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  assert.equal(
    withAbortRecord(directory, identity, () => 'done'),
    'done',
  );
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('a failure is retained whole as the abort record, with the retained directory on the rethrown error', (t) => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'evidence abort-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  // A complete message well within the bound, with the characters JSON escapes, round-trips unchanged.
  const message = `git status failed: ${'"\\\n'.repeat(300_000)}`;
  const failure = failing(directory, Object.assign(new Error(message), { code: 'git-exit' }));
  assert.equal(failure.code, 'git-exit');
  assert.equal(failure.message, message, 'the original failure is rethrown unchanged');
  assert.equal(failure.attemptDirectory, directory, 'the retained directory is named');
  const bytes = fs.readFileSync(path.join(directory, 'aborted.json'));
  assert.ok(
    bytes.length > 1024 * 1024 && bytes.length <= METADATA_FILE_LIMIT,
    `an in-bound record: ${bytes.length} bytes`,
  );
  const abort = JSON.parse(bytes.toString('utf8'));
  assert.equal(abort.schema, 'verification-abort');
  assert.equal(abort.version, 1);
  assert.deepEqual(
    {
      checkout: abort.checkout,
      sequence: abort.sequence,
      head: abort.head,
      indexTree: abort.indexTree,
      selectionDigest: abort.selectionDigest,
    },
    identity,
  );
  assert.deepEqual(abort.error, { code: 'git-exit', message }, 'the complete message round-trips');
  assert.deepEqual(bytes, serializeMetadata(abort), 'the stored bytes are the exact serialized form');
});

test('a failure whose abort record would exceed the bound is rethrown with the refusal and leaves no artifact', (t) => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'evidence abort-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const message = `git status failed: ${'"'.repeat(METADATA_FILE_LIMIT / 2)}`;
  const failure = failing(directory, Object.assign(new Error(message), { code: 'git-exit' }));
  assert.ok(failure instanceof AggregateError);
  assert.equal(failure.code, 'git-exit', 'the original cause keeps its code');
  assert.equal(failure.attemptDirectory, undefined, 'no retained directory is claimed');
  assert.equal(failure.message, `capture failed and its abort record could not be retained at ${directory}`);
  assert.equal(failure.errors[0].message, message, 'the original message is neither truncated nor replaced');
  assert.equal(failure.errors[1].code, 'metadata-too-large');
  assert.ok(
    failure.errors[1].bytes > METADATA_FILE_LIMIT,
    `the refusal names the serialized size: ${failure.errors[1].bytes}`,
  );
  assert.equal(failure.errors[1].file, path.join(directory, 'aborted.json'));
  assert.deepEqual(fs.readdirSync(directory), [], 'nothing was written');
});

test('an oversized failure that carries no code is rethrown as capture-aborted', (t) => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'evidence abort-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const failure = failing(directory, new Error(`no code: ${'"'.repeat(METADATA_FILE_LIMIT / 2)}`));
  assert.ok(failure instanceof AggregateError);
  assert.equal(failure.code, 'capture-aborted');
  assert.equal(failure.errors[1].code, 'metadata-too-large');
});
