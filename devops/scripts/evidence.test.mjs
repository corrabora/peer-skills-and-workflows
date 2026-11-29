import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { reportFailure } from './evidence.mjs';
import { withAbortRecord } from './evidence/abort.mjs';
import { METADATA_FILE_LIMIT } from './evidence/metadata-files.mjs';
import { FORGED_LINE, LINE_UNSAFE_CODES, holdsLineUnsafe } from './evidence/test-display.mjs';
import * as support from './evidence/test-support.mjs';
import { verificationEnvironment } from './git-environment.mjs';
import { spawnLimited } from './test-spawn.mjs';

const cli = fileURLToPath(new URL('./evidence.mjs', import.meta.url));

// Usage errors must be decided before any Git inspection, store write or check,
// so a typo or a scoped proof request can never start the canonical suite.
for (const argv of [[], ['unknown'], ['capture', '--only=tests'], ['capture', '--skip=tests'], ['capture', 'extra']]) {
  test(`evidence ${argv.join(' ') || '(no command)'} is a usage error that runs nothing`, (t) => {
    const scratch = fs.mkdtempSync(path.join(tmpdir(), 'evidence cli-'));
    t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
    const out = path.join(scratch, 'store');
    const args = argv[0] === 'capture' ? [...argv, `--out=${out}`] : argv;
    const env = verificationEnvironment();
    const result = spawnLimited(process.execPath, [cli, ...args], { cwd: scratch, env, encoding: 'utf8' });
    assert.equal(result.status, 2, `exit status; stderr: ${result.stderr}`);
    assert.match(result.stderr, /usage: node devops\/scripts\/evidence\.mjs/u);
    if (argv.length > 1) assert.ok(result.stderr.includes(argv[1]), `names the rejected argument: ${result.stderr}`);
    assert.equal(fs.existsSync(out), false, 'no store is created');
  });
}

const identity = { checkout: '/checkout', sequence: 1, head: 'a'.repeat(40), indexTree: 'b'.repeat(40) };
const rendered = (failure, command = 'capture') => {
  const lines = [];
  reportFailure(failure, command, (line) => lines.push(line));
  return lines;
};
const aborted = (directory, failure) => {
  try {
    withAbortRecord(directory, identity, () => {
      throw failure;
    });
  } catch (error) {
    return error;
  }
  throw new Error('withAbortRecord must rethrow');
};

// The retained-attempt line follows the retention outcome, not the attempted
// path: it is printed when the abort record was written, and a failed
// retention says so at the attempted path without naming a surviving artifact.
test('a failure whose abort record was retained is reported with its retained attempt directory', (t) => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'evidence abort-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const failure = aborted(
    directory,
    Object.assign(new Error('EISDIR: illegal operation on a directory'), { code: 'EISDIR' }),
  );
  assert.equal(failure.attemptDirectory, directory);
  const abort = JSON.parse(fs.readFileSync(path.join(directory, 'aborted.json'), 'utf8'));
  assert.deepEqual(abort.error, { code: 'EISDIR', message: 'EISDIR: illegal operation on a directory' });
  assert.deepEqual(rendered(failure), [
    'evidence: capture refused [EISDIR]: EISDIR: illegal operation on a directory',
    `evidence: aborted attempt retained at ${directory}`,
  ]);
});

for (const [kind, prepare, member] of [
  [
    'a regular file at the attempted path',
    (file) => fs.writeFileSync(file, ''),
    /^evidence: capture refused: attempt is not a real directory: /u,
  ],
  [
    'an abort record already present',
    (directory) => {
      fs.mkdirSync(directory);
      fs.writeFileSync(path.join(directory, 'aborted.json'), 'already here\n');
    },
    /^evidence: capture refused \[EEXIST\]: /u,
  ],
]) {
  test(`a failure whose abort record could not be retained because of ${kind} is reported without a retained attempt`, (t) => {
    const outer = fs.mkdtempSync(path.join(tmpdir(), 'evidence abort-'));
    t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
    const attempted = path.join(outer, 'attempt');
    prepare(attempted);
    const before = fs.existsSync(path.join(attempted, 'aborted.json'))
      ? fs.readFileSync(path.join(attempted, 'aborted.json'))
      : null;
    const failure = aborted(
      attempted,
      Object.assign(new Error('EISDIR: illegal operation on a directory'), { code: 'EISDIR' }),
    );
    assert.equal(failure.code, 'EISDIR', 'the original cause keeps its code');
    assert.equal(failure.attemptDirectory, undefined, 'no retained directory is claimed');
    assert.equal(failure.errors[0].code, 'EISDIR', 'the original failure is the first member');
    if (before === null)
      assert.equal(fs.existsSync(path.join(attempted, 'aborted.json')), false, 'no abort record exists');
    else
      assert.deepEqual(fs.readFileSync(path.join(attempted, 'aborted.json')), before, 'the existing file is untouched');
    const lines = rendered(failure);
    assert.equal(lines[0], 'evidence: capture refused [EISDIR]: EISDIR: illegal operation on a directory');
    assert.match(lines[1], member);
    assert.equal(
      lines[2],
      `evidence: capture refused [EISDIR]: capture failed and its abort record could not be retained at ${attempted}`,
    );
    assert.equal(lines.length, 3, `no line claims a retained attempt: ${lines.join('\n')}`);
  });
}

test('an abort record that would exceed the metadata bound is not retained, and the failure says so without claiming an artifact', (t) => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'evidence abort-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const message = `git status failed: ${'"'.repeat(METADATA_FILE_LIMIT / 2)}`;
  const failure = aborted(directory, Object.assign(new Error(message), { code: 'git-exit' }));
  assert.equal(failure.code, 'git-exit', 'the original cause keeps its code');
  assert.equal(failure.attemptDirectory, undefined);
  assert.equal(failure.errors[0].message, message, 'the original message is kept whole');
  assert.equal(failure.errors[1].code, 'metadata-too-large');
  assert.ok(failure.errors[1].bytes > METADATA_FILE_LIMIT, 'the member names the serialized size');
  assert.equal(fs.readdirSync(directory).length, 0, 'nothing was written to the attempt');
  const lines = rendered(failure);
  assert.equal(lines.length, 3, lines.map((line) => line.slice(0, 120)).join('\n'));
  assert.match(
    lines[1],
    /^evidence: capture refused \[metadata-too-large\]: aborted\.json would hold \d+ bytes, more than the 16777216-byte bound/u,
  );
  assert.equal(
    lines[2],
    `evidence: capture refused [git-exit]: capture failed and its abort record could not be retained at ${directory}`,
  );
});

test('an aggregate failure is reported member by member, nested aggregates included, before its own summary', (t) => {
  const outer = fs.mkdtempSync(path.join(tmpdir(), 'evidence abort-'));
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
  const attempted = path.join(outer, 'a.partial');
  fs.writeFileSync(attempted, '');
  const abort = aborted(
    attempted,
    Object.assign(new Error('EISDIR: illegal operation on a directory'), { code: 'EISDIR' }),
  );
  const lock = Object.assign(new Error('capture lock at /store/x.lock cannot be decoded'), {
    code: 'store-lock-changed',
  });
  const lines = rendered(new AggregateError([abort, lock], 'capture and lock cleanup both failed'));
  assert.deepEqual(lines, [
    'evidence: capture refused [EISDIR]: EISDIR: illegal operation on a directory',
    `evidence: capture refused: attempt is not a real directory: ${attempted}`,
    `evidence: capture refused [EISDIR]: capture failed and its abort record could not be retained at ${attempted}`,
    'evidence: capture refused [store-lock-changed]: capture lock at /store/x.lock cannot be decoded',
    'evidence: capture refused: capture and lock cleanup both failed',
  ]);
});

test('a single failure keeps its existing diagnostic lines: examined record, findings, verdict and retained attempt', () => {
  const lines = [];
  const failure = Object.assign(new Error('the latest matching capture does not validate'), {
    code: 'latest-invalid',
    directory: '/store/capture-000001-x',
    findings: [{ code: 'artifact-missing', path: 'logs/first.stdout.log', message: 'listed but absent' }],
  });
  reportFailure(failure, 'select', (line) => lines.push(line));
  assert.deepEqual(lines, [
    'evidence: select examined /store/capture-000001-x',
    'evidence: logs/first.stdout.log: [artifact-missing] listed but absent',
    'evidence: select refused [latest-invalid]: the latest matching capture does not validate',
  ]);
});

// The text reportFailure quotes comes from the store, so a line break or a
// control character in it must not split a diagnostic or print as a line of
// its own. Each emitted line is displayed single-line: the line-unsafe code
// points of the test fixtures, and no others, are shown as escapes.

test('reportFailure displays line breaks, controls and separators in finding, member and pointer text as single-line escapes, leaving the objects, codes, paths and order unchanged', () => {
  const findings = [
    {
      code: 'selection-file',
      path: 'selection.json',
      message: `selection.json is not valid UTF-8 JSON (Unexpected token 'x', "x\n${FORGED_LINE}" is not valid JSON)`,
    },
    {
      code: 'artifact-mismatch',
      path: 'logs/first.stdout.log',
      pointer: 'a\r\nb',
      message: 'bytes do not match\u2028sha256:0',
    },
    { code: 'record-field', path: 'record.json', pointer: '/after/head', message: 'x\u001b[31mred' },
  ];
  const refusal = Object.assign(new Error('the latest matching capture does not validate\u2029resolve each finding'), {
    code: 'latest-invalid',
    directory: '/store/capture-000002-x\ny',
    findings,
  });
  const member = Object.assign(new Error(`capture lock at /store/x.lock cannot be decoded\u001b[0m\n${FORGED_LINE}`), {
    code: 'store-lock-changed\u0085',
    attemptDirectory: '/store/capture-000003-x\ty.partial',
  });
  const aggregate = new AggregateError([refusal, member], 'capture and lock cleanup both failed');
  const snapshot = () =>
    JSON.stringify([
      findings,
      refusal.message,
      refusal.directory,
      refusal.code,
      member.message,
      member.code,
      member.attemptDirectory,
    ]);
  const before = snapshot();
  const lines = rendered(aggregate, 'select');
  assert.deepEqual(lines, [
    'evidence: select examined /store/capture-000002-x\\ny',
    `evidence: selection.json: [selection-file] selection.json is not valid UTF-8 JSON (Unexpected token 'x', "x\\n${FORGED_LINE}" is not valid JSON)`,
    'evidence: logs/first.stdout.log#a\\r\\nb: [artifact-mismatch] bytes do not match\\u2028sha256:0',
    'evidence: record.json#/after/head: [record-field] x\\u001b[31mred',
    'evidence: select refused [latest-invalid]: the latest matching capture does not validate\\u2029resolve each finding',
    `evidence: select refused [store-lock-changed\\u0085]: capture lock at /store/x.lock cannot be decoded\\u001b[0m\\n${FORGED_LINE}`,
    'evidence: aborted attempt retained at /store/capture-000003-x\\ty.partial',
    'evidence: select refused: capture and lock cleanup both failed',
  ]);
  for (const line of lines)
    assert.equal(holdsLineUnsafe(line), false, `no line-unsafe code point reaches the line: ${line}`);
  assert.equal(lines.includes(FORGED_LINE), false, 'the planted text is never a line of its own');
  assert.equal(snapshot(), before, 'the failure and finding objects are unchanged');
});

const SHORT = { 0x0a: '\\n', 0x0d: '\\r', 0x09: '\\t' };
const ADJACENT = [0x20, 0x7e, 0xa0, 0x2027, 0x202a];

test('reportFailure escapes exactly the line-unsafe code points, three as short spellings and the rest as lowercase four-digit escapes, and displays adjacent characters, ordinary Unicode, literal backslashes and native path text unchanged', () => {
  const line = (message) => {
    const lines = rendered(Object.assign(new Error(message), { code: 'latest-not-pass' }), 'select');
    assert.equal(lines.length, 1, lines.join('\n'));
    return lines[0];
  };
  for (const code of LINE_UNSAFE_CODES) {
    const character = String.fromCodePoint(code);
    const escape = SHORT[code] ?? `\\u${code.toString(16).padStart(4, '0')}`;
    const label = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
    const displayed = line(`a${character}b${character}`);
    assert.equal(displayed, `evidence: select refused [latest-not-pass]: a${escape}b${escape}`, label);
    assert.equal(holdsLineUnsafe(displayed), false, label);
  }
  for (const code of ADJACENT) {
    const character = String.fromCodePoint(code);
    const label = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
    assert.equal(
      line(`a${character}b`),
      `evidence: select refused [latest-not-pass]: a${character}b`,
      `${label} is displayed`,
    );
  }
  for (const text of [
    'héllo \u{1F600} ✓ ‐',
    'C:\\store\\capture-000001-x\\record.json',
    'a\\nb is a literal backslash and n, displayed as stored',
    'quotes "double" and \'single\' and `back`',
    path.join('store', 'capture-000001-x', 'logs', 'first.stdout.log'),
  ])
    assert.equal(line(text), `evidence: select refused [latest-not-pass]: ${text}`, 'ordinary text is unchanged');
});

// The scaffolding most evidence tests open with, and the identity they expect
// of a capture, each live once beside `repository`.
test('committedRepository returns a fixture with one clean commit, and expectedIdentity names a record by head, tree and selection digest', (t) => {
  const fixture = support.committedRepository(t);
  assert.equal(fixture.git(['status', '--porcelain']), '', 'the work tree is clean');
  assert.equal(fixture.git(['rev-list', '--count', 'HEAD']), '1', 'one commit');
  assert.equal(fixture.git(['log', '-1', '--format=%s']), 'initial');
  assert.equal(fixture.git(['ls-files']), 'tracked.txt', 'the tracked file is committed');
  const record = {
    head: 'a'.repeat(40),
    indexTree: 'b'.repeat(40),
    selectionDigest: `sha256:${'c'.repeat(64)}`,
    other: 1,
  };
  assert.deepEqual(support.expectedIdentity(record), {
    head: record.head,
    tree: record.indexTree,
    selectionDigest: record.selectionDigest,
  });
  assert.deepEqual(support.expectedIdentity(record, { store: '/store' }), {
    store: '/store',
    head: record.head,
    tree: record.indexTree,
    selectionDigest: record.selectionDigest,
  });
});

// The command fixture runs its child under the shared spawn limit, so a
// command that hangs fails with the helper's diagnostic, not with a missing
// status. The preload keeps the child alive after the command has returned.
test('a command fixture whose child is killed at its limit fails with the command, the limit and the cause', (t) => {
  const fixture = support.commandFixture(t);
  const keepAlive = `data:text/javascript,${encodeURIComponent('setInterval(() => {}, 1000);')}`;
  assert.throws(
    () => fixture.run([], { timeout: 300, env: { ...fixture.env, NODE_OPTIONS: `--import=${keepAlive}` } }),
    (error) => {
      for (const part of [path.join(fixture.root, 'devops/scripts/evidence.mjs'), '300 ms', 'ETIMEDOUT'])
        assert.ok(error.message.includes(part), `${part}: ${error.message}`);
      assert.equal(error.limit, 300);
      return true;
    },
  );
});
