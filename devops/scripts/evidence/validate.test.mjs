import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { captureEvidence } from './capture.mjs';
import { INVALID_UTF8, paddedTo, withBytes } from './test-bytes.mjs';
import { FIFO_LIMIT_MS, examineWithoutBlocking } from './test-entry-access.mjs';
import { LINK_PRIVILEGE, fileLinksAllowed } from './test-file-links.mjs';
import { MODES_ENFORCED, commandFixture, committedRepository, expectedIdentity, withMode } from './test-support.mjs';
import { artifactDigest, artifactManifest } from './artifacts.mjs';
import { METADATA_FILE_LIMIT, serializeMetadata } from './metadata-files.mjs';
import { validateEvidence } from './validate.mjs';

test('retained-copy validation is read-only and reports independent artifact and candidate defects together', async (t) => {
  const fixture = committedRepository(t);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: [
      { name: 'speak', command: process.execPath, args: ['-e', "console.log('captured')"], cwd: fixture.root },
    ],
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const retained = path.join(fixture.outer, 'retained copy é');
  fs.cpSync(directory, retained, { recursive: true });
  fs.rmSync(directory, { recursive: true });
  const validation = await import('./validate.mjs').catch((error) => ({ loadError: error }));
  assert.equal(typeof validation.validateEvidence, 'function', `validate.mjs: ${validation.loadError?.message}`);
  const expected = { head: record.head, tree: record.indexTree };
  const recordBytes = fs.readFileSync(path.join(retained, 'record.json'));
  const valid = validation.validateEvidence(retained, expected);
  assert.equal(valid.ok, true, JSON.stringify(valid.findings));
  assert.deepEqual(valid.findings, []);
  assert.equal(valid.freshness, 'not-assessed');

  const changed = 'logs/speak.stdout.log';
  const missing = 'logs/speak.stderr.log';
  const extra = 'unexpected.txt';
  fs.writeFileSync(path.join(retained, changed), 'corrupted bytes');
  fs.unlinkSync(path.join(retained, missing));
  fs.writeFileSync(path.join(retained, extra), 'unlisted bytes');
  const invalid = validation.validateEvidence(retained, {
    head: '0'.repeat(record.head.length),
    tree: '0'.repeat(record.indexTree.length),
  });
  assert.equal(invalid.ok, false);
  for (const [code, file] of [
    ['artifact-mismatch', changed],
    ['artifact-missing', missing],
    ['artifact-unlisted', extra],
  ]) {
    assert.ok(
      invalid.findings.some((finding) => finding.code === code && finding.path === file),
      `${code} at ${file}: ${JSON.stringify(invalid.findings)}`,
    );
  }
  for (const code of ['head-mismatch', 'tree-mismatch'])
    assert.ok(
      invalid.findings.some((finding) => finding.code === code),
      JSON.stringify(invalid.findings),
    );
  assert.equal(invalid.freshness, 'not-assessed');
  assert.deepEqual(
    fs.readFileSync(path.join(retained, 'record.json')),
    recordBytes,
    'validation never repairs the record',
  );
  assert.equal(fs.readFileSync(path.join(retained, changed), 'utf8'), 'corrupted bytes');
  assert.equal(fs.existsSync(path.join(retained, missing)), false);
  assert.equal(fs.readFileSync(path.join(retained, extra), 'utf8'), 'unlisted bytes');
});

for (const [result, script] of [
  ['fail', 'process.exitCode = 1'],
  ['invalid', null],
]) {
  test(`an intact copy of a capture whose result is ${result} does not validate as proof`, async (t) => {
    const fixture = committedRepository(t);
    // An invalid result comes from a check that changes the candidate it is proving.
    const source =
      script ?? `require('node:fs').writeFileSync(${JSON.stringify(path.join(fixture.root, 'tracked.txt'))}, 'drift')`;
    const { directory, record } = captureEvidence({
      root: fixture.root,
      registry: [{ name: 'check', command: process.execPath, args: ['-e', source], cwd: fixture.root }],
      out: path.join(fixture.outer, 'captures'),
      env: fixture.env,
    });
    assert.equal(record.result, result, 'fixture must produce the intended result');
    const { validateEvidence } = await import('./validate.mjs');
    const validation = validateEvidence(directory, { head: record.head, tree: record.indexTree });
    assert.equal(validation.ok, false, 'only a passing capture is proof');
    assert.deepEqual(
      validation.findings.map(({ code, path: file }) => ({ code, path: file })),
      [{ code: 'result-not-pass', path: 'record.json' }],
      'the copy is intact, so the result is the only defect',
    );
  });
}

// An artifact that cannot be read is reported with its system code, as every
// other defect is, and the remaining checks still run. The listed files inside
// an unreadable directory were not examined, so none is reported missing.
test(
  'an unreadable artifact file or directory is reported as artifact-unreadable, and the other checks continue',
  { skip: MODES_ENFORCED ? false : 'a mode-0 entry blocks only an unprivileged POSIX user' },
  (t) => {
    const fixture = committedRepository(t);
    const { directory, record } = captureEvidence({
      root: fixture.root,
      registry: [
        { name: 'speak', command: process.execPath, args: ['-e', "console.log('captured')"], cwd: fixture.root },
      ],
      out: path.join(fixture.outer, 'captures'),
      env: fixture.env,
    });
    // A wrong head is an independent defect the examination must still report.
    const expected = { head: '0'.repeat(record.head.length), tree: record.indexTree };
    const summary = (findings) => findings.map(({ code, path: file }) => ({ code, path: file }));
    for (const [label, target, unreadable] of [
      ['a file', path.join(directory, 'logs', 'speak.stdout.log'), 'logs/speak.stdout.log'],
      ['a directory', path.join(directory, 'logs'), 'logs'],
    ]) {
      const result = withMode(target, 0o000, () => validateEvidence(directory, expected));
      assert.equal(result.ok, false, label);
      assert.deepEqual(
        summary(result.findings),
        [
          { code: 'head-mismatch', path: 'record.json' },
          { code: 'artifact-unreadable', path: unreadable },
        ],
        label,
      );
      const finding = result.findings.find(({ code }) => code === 'artifact-unreadable');
      assert.match(finding.message, /EACCES/u, label);
    }
    assert.deepEqual(validateEvidence(directory, { ...expected, head: record.head }).findings, [], 'readable again');
  },
);

/**
 * Run `run` while `fs[method]` throws `error` for `file` and delegates every
 * other call, restoring the real function whether `run` returns or throws. The
 * wrapper answers only for that one path, so it depends on no directory the
 * test does not own.
 */
function withFsFailure(method, file, error, run) {
  const real = fs[method];
  fs[method] = function failing(target, ...rest) {
    if (path.resolve(String(target)) === file) throw error;
    return real.call(this, target, ...rest);
  };
  try {
    return run();
  } finally {
    fs[method] = real;
  }
}

// Only a refusal of access (EACCES, EPERM) is an `artifact-unreadable`
// finding. Any other failure to list a directory or read an artifact is not a
// property of the record, so it stops the examination with its own error. The
// failures are injected through a wrapper that answers for one path, so they
// need neither a mode nor a platform that enforces one. The two guards are
// independent statements, so each has its own row.
function capturedArtifacts(t) {
  const fixture = committedRepository(t);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: [
      { name: 'speak', command: process.execPath, args: ['-e', "console.log('captured')"], cwd: fixture.root },
    ],
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  return {
    directory,
    expected: { head: record.head, tree: record.indexTree },
    listed: { method: 'readdirSync', target: path.join(directory, 'logs'), finding: 'logs' },
    read: {
      method: 'openSync',
      target: path.join(directory, 'logs', 'speak.stdout.log'),
      finding: 'logs/speak.stdout.log',
    },
  };
}

const failure = (code) => Object.assign(new Error(`injected ${code}`), { code });

test('a failure other than a refusal of access while listing an artifact directory stops the examination as it is', (t) => {
  const { directory, expected, listed } = capturedArtifacts(t);
  const other = failure('EIO');
  assert.throws(
    () => withFsFailure(listed.method, listed.target, other, () => validateEvidence(directory, expected)),
    (error) => error === other,
  );
  // A capture writes its own artifacts, so one it cannot list stops it with the original error.
  assert.throws(
    () => withFsFailure(listed.method, listed.target, other, () => artifactManifest(directory)),
    (error) => error === other,
  );
  assert.deepEqual(validateEvidence(directory, expected).findings, [], 'the wrapper left nothing behind');
});

test('a failure other than a refusal of access while reading an artifact stops the examination as it is', (t) => {
  const { directory, expected, read } = capturedArtifacts(t);
  const other = failure('EIO');
  assert.throws(
    () => withFsFailure(read.method, read.target, other, () => validateEvidence(directory, expected)),
    (error) => error === other,
  );
  assert.deepEqual(validateEvidence(directory, expected).findings, [], 'the wrapper left nothing behind');
});

test('EPERM, a refusal of access, is reported as artifact-unreadable at the listing and at the read, like EACCES', (t) => {
  const { directory, expected, listed, read } = capturedArtifacts(t);
  for (const { method, target, finding } of [listed, read]) {
    const result = withFsFailure(method, target, failure('EPERM'), () => validateEvidence(directory, expected));
    assert.deepEqual(
      result.findings.map(({ code, path: file }) => ({ code, path: file })),
      [{ code: 'artifact-unreadable', path: finding }],
      method,
    );
    assert.match(result.findings[0].message, /EPERM/u, method);
  }
});

test('a retained copy is bound to its selection receipt, so a self-consistent record edit is detected', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const { selectEvidence } = await import('./select.mjs');
  const { validateEvidence } = await import('./validate.mjs');
  const captured = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const { directory, receipt } = selectEvidence({
    store,
    head: captured.record.head,
    tree: captured.record.indexTree,
    selectionDigest: captured.record.selectionDigest,
  });
  const retained = path.join(fixture.outer, 'retained copy');
  fs.cpSync(directory, retained, { recursive: true });
  const expected = {
    head: receipt.head,
    tree: receipt.tree,
    selectionDigest: receipt.selectionDigest,
    record: receipt.record,
  };
  assert.deepEqual(validateEvidence(retained, expected).findings, [], 'the receipt validates its own copy');

  // Renumbering the attempt keeps the record well formed and its artifacts intact.
  const record = JSON.parse(fs.readFileSync(path.join(retained, 'record.json'), 'utf8'));
  fs.writeFileSync(path.join(retained, 'record.json'), `${JSON.stringify({ ...record, sequence: 1 }, null, 2)}\n`);
  const edited = validateEvidence(retained, expected);
  assert.equal(edited.ok, false, 'a record that differs from the selected bytes is not the selected proof');
  assert.deepEqual(
    edited.findings.map(({ code, path: file }) => ({ code, path: file })),
    [{ code: 'record-mismatch', path: 'record.json' }],
  );
});

test('the hashed selection artifact must express the same literal scope as the authoritative record', async (t) => {
  const fixture = committedRepository(t);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: [{ name: 'check', command: process.execPath, args: ['-e', ''], cwd: fixture.root }],
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const { validateEvidence } = await import('./validate.mjs');
  const expected = expectedIdentity(record);
  assert.equal(validateEvidence(directory, expected).ok, true, 'the original scope is consistent');
  for (const [name, bytes] of [
    ['contradictory', '[]\n'],
    ['malformed', '{not JSON\n'],
  ]) {
    await t.test(name, () => {
      const copy = path.join(fixture.outer, name);
      fs.cpSync(directory, copy, { recursive: true });
      fs.writeFileSync(path.join(copy, 'selection.json'), bytes);
      const altered = structuredClone(record);
      altered.artifacts.find((artifact) => artifact.path === 'selection.json').sha256 = artifactDigest(
        copy,
        'selection.json',
      );
      fs.writeFileSync(path.join(copy, 'record.json'), JSON.stringify(altered));
      const result = validateEvidence(copy, expected);
      assert.equal(result.ok, false, 'hash closure alone cannot establish a consistent scope claim');
      assert.ok(
        result.findings.some((finding) => finding.code === 'selection-file' && finding.path === 'selection.json'),
        JSON.stringify(result.findings),
      );
      assert.equal(fs.readFileSync(path.join(copy, 'selection.json'), 'utf8'), bytes, 'validation is read-only');
    });
  }
});

// A missing tool cannot be started, so the check fails with its spawn error
// and a dependent is blocked; an advisory failure stays visible without
// failing the result, and a justified skip names its absent signals.
const MISSING_TOOL = 'evidence-fixture-missing-tool-6c1f';
for (const [scenario, registry, expected] of [
  [
    'a justified skip',
    (root) => [
      {
        name: 'skipped',
        command: process.execPath,
        args: ['-e', ''],
        cwd: root,
        applies: () => ({ applies: false, rationale: 'no applicable inputs' }),
      },
    ],
    { result: 'pass', outcomes: [['skipped', 'skipped', 'no applicable inputs']] },
  ],
  [
    'a missing tool',
    (root) => [{ name: 'missing', command: MISSING_TOOL, cwd: root }],
    { result: 'fail', outcomes: [['missing', 'failed', /^could not start: /u]] },
  ],
  [
    'an advisory missing tool',
    (root) => [{ name: 'advice', command: MISSING_TOOL, cwd: root, advisory: true }],
    { result: 'pass', outcomes: [['advice', 'failed', /^could not start: /u]] },
  ],
  [
    'a check blocked by a missing tool',
    (root) => [
      { name: 'tool', command: MISSING_TOOL, cwd: root },
      { name: 'dependent', command: process.execPath, args: ['-e', ''], cwd: root, requires: ['tool'] },
    ],
    {
      result: 'fail',
      outcomes: [
        ['tool', 'failed', /^could not start: /u],
        ['dependent', 'blocked', 'prerequisite tool did not pass'],
      ],
    },
  ],
]) {
  test(`a capture with ${scenario} records it truthfully and validates as exactly that result`, (t) => {
    const fixture = committedRepository(t);
    const { directory, record } = captureEvidence({
      root: fixture.root,
      registry: registry(fixture.root),
      out: path.join(fixture.outer, 'captures'),
      env: fixture.env,
    });
    assert.equal(record.result, expected.result);
    assert.equal(record.outcomes.length, expected.outcomes.length);
    expected.outcomes.forEach(([name, outcome, detail], index) => {
      const actual = record.outcomes[index];
      assert.deepEqual({ name: actual.name, outcome: actual.outcome }, { name, outcome });
      const text = actual.rationale ?? actual.error;
      if (detail instanceof RegExp) assert.match(text, detail);
      else assert.equal(text, detail);
    });
    const validation = validateEvidence(directory, { head: record.head, tree: record.indexTree });
    assert.deepEqual(
      validation.findings.map(({ code }) => code),
      expected.result === 'pass' ? [] : ['result-not-pass'],
      'the record is well formed; only a non-passing result keeps it from being proof',
    );
  });
}

// The record is admitted by its own entry type before any byte is read: a
// link is not followed, a directory or special file is not opened. The same
// copy with a regular record.json is the control.
const special = (fixture, retained) => ({
  'a symbolic link': () => {
    const elsewhere = path.join(fixture.outer, 'record elsewhere.json');
    fs.renameSync(path.join(retained, 'record.json'), elsewhere);
    fs.symlinkSync(elsewhere, path.join(retained, 'record.json'), process.platform === 'win32' ? 'file' : undefined);
  },
  'a directory': () => {
    fs.rmSync(path.join(retained, 'record.json'));
    fs.mkdirSync(path.join(retained, 'record.json'));
  },
});
for (const kind of ['a symbolic link', 'a directory']) {
  test(`a retained copy whose record.json is ${kind} is refused by type without being followed or opened`, (t) => {
    const fixture = committedRepository(t);
    const { directory, record } = captureEvidence({
      root: fixture.root,
      registry: [],
      out: path.join(fixture.outer, 'captures'),
      env: fixture.env,
    });
    const retained = path.join(fixture.outer, 'retained copy');
    fs.cpSync(directory, retained, { recursive: true });
    const expected = { head: record.head, tree: record.indexTree, record: artifactDigest(directory, 'record.json') };
    assert.deepEqual(validateEvidence(retained, expected).findings, [], 'the regular copy is the control');
    if (kind === 'a symbolic link' && !fileLinksAllowed(retained)) return t.skip(LINK_PRIVILEGE);
    special(fixture, retained)[kind]();
    const result = validateEvidence(retained, expected);
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.findings.map(({ code, path: file }) => ({ code, path: file })),
      [{ code: 'record-type', path: 'record.json' }],
    );
    assert.match(result.findings[0].message, /not a regular file/u);
    assert.match(result.findings[0].message, /nothing else was examined/u);
    assert.equal(result.freshness, 'not-assessed');
  });
}

// Any other entry of a retained copy that is neither a regular file nor a
// directory, such as a symbolic link, is reported at its path and never
// followed, so a copy cannot vouch for a file outside itself.
test('a symbolic link in a retained copy is reported as artifact-type at its path and not followed', (t) => {
  const fixture = committedRepository(t);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: [],
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const retained = path.join(fixture.outer, 'retained copy');
  fs.cpSync(directory, retained, { recursive: true });
  const expected = { head: record.head, tree: record.indexTree, record: artifactDigest(directory, 'record.json') };
  assert.deepEqual(validateEvidence(retained, expected).findings, [], 'the regular copy is the control');
  const outside = path.join(fixture.outer, 'outside the copy.txt');
  fs.writeFileSync(outside, 'not part of the record\n');
  try {
    fs.symlinkSync(outside, path.join(retained, 'linked.txt'), 'file');
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('creating a symbolic link needs a privilege here');
    throw error;
  }
  const result = validateEvidence(retained, expected);
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.findings.map(({ code, path: file }) => ({ code, path: file })),
    [{ code: 'artifact-type', path: 'linked.txt' }],
  );
  assert.match(result.findings[0].message, /not followed/u);
});

// A named pipe with no writer is the entry that would block a validator which
// opened it, so the real command examines it in a child process under a short
// limit: a validator that opens the pipe fails there, naming the open, instead
// of hanging the suite.
test(
  'a retained copy whose record.json is a FIFO with no writer is refused by type by the command, without opening it',
  { skip: process.platform === 'win32' ? 'named pipes are not files on Windows; mkfifo is unavailable' : false },
  (t) => {
    const fixture = commandFixture(t);
    const captured = fixture.run(['capture']);
    assert.equal(captured.status, 0, captured.stderr);
    const { directory } = JSON.parse(captured.stdout);
    const record = JSON.parse(fs.readFileSync(path.join(directory, 'record.json'), 'utf8'));
    const retained = path.join(fixture.outer, 'retained copy');
    fs.cpSync(directory, retained, { recursive: true });
    const args = [
      'validate',
      retained,
      '--head',
      record.head,
      '--tree',
      record.indexTree,
      `--record=${artifactDigest(directory, 'record.json')}`,
    ];
    assert.equal(fixture.run(args).status, 0, 'the regular copy is the control');
    fs.rmSync(path.join(retained, 'record.json'));
    execFileSync('mkfifo', [path.join(retained, 'record.json')]);
    const result = examineWithoutBlocking('record.json as a FIFO with no writer', () =>
      fixture.run(args, { timeout: FIFO_LIMIT_MS }),
    );
    assert.equal(result.status, 1, result.stderr);
    const outcome = JSON.parse(result.stdout);
    assert.equal(outcome.ok, false);
    assert.deepEqual(
      outcome.findings.map(({ code, path: file }) => ({ code, path: file })),
      [{ code: 'record-type', path: 'record.json' }],
    );
    assert.match(outcome.findings[0].message, /not a regular file/u);
    assert.match(outcome.findings[0].message, /nothing else was examined/u);
    assert.equal(outcome.freshness, 'not-assessed');
  },
);

test('the receipt digest is checked against the same bytes the validator decoded', (t) => {
  const fixture = committedRepository(t);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: [],
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const retained = path.join(fixture.outer, 'retained copy');
  fs.cpSync(directory, retained, { recursive: true });
  const expected = { head: record.head, tree: record.indexTree, record: artifactDigest(directory, 'record.json') };
  assert.equal(validateEvidence(retained, expected).ok, true);
  // A byte-identical restatement of the same claims is a different record.
  fs.writeFileSync(
    path.join(retained, 'record.json'),
    JSON.stringify(JSON.parse(fs.readFileSync(path.join(retained, 'record.json'), 'utf8'))),
  );
  const changed = validateEvidence(retained, expected);
  assert.deepEqual(
    changed.findings.map(({ code }) => code),
    ['record-mismatch'],
    'the decoded claims still validate; only the pinned bytes differ',
  );
  assert.equal(validateEvidence(retained, { head: record.head, tree: record.indexTree }).ok, true);
});

// A record.json that is not valid UTF-8, with selection.json untouched, is
// refused as record-unreadable before anything else is examined, whether or
// not a receipt digest is expected: a malformed-byte refusal is distinct from
// the readable changed-record mismatch the receipt detects. A byte order
// mark, an empty record and trailing content are refused by the parser;
// valid multibyte text with an encoded U+FFFD is decoded.
test('a retained copy whose record.json alone holds invalid UTF-8 is refused as unreadable, examining nothing else', (t) => {
  const fixture = committedRepository(t);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: [],
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const retained = path.join(fixture.outer, 'retained copy');
  fs.cpSync(directory, retained, { recursive: true });
  const file = path.join(retained, 'record.json');
  const selectionBytes = fs.readFileSync(path.join(retained, 'selection.json'));
  const pinned = { head: record.head, tree: record.indexTree, record: artifactDigest(directory, 'record.json') };
  assert.equal(validateEvidence(retained, pinned).ok, true, 'the untouched copy is the control');
  // `runtime` is permissive to extra keys, so the planted bytes sit in an otherwise conformant record.
  const shaped = serializeMetadata({ ...record, runtime: { ...record.runtime, padding: 'a?b' } }).toString('utf8');
  const unreadable = (planted, what) => {
    fs.writeFileSync(file, planted);
    for (const expected of [{ head: record.head, tree: record.indexTree }, pinned]) {
      const result = validateEvidence(retained, expected);
      assert.equal(result.ok, false, what);
      assert.deepEqual(
        result.findings.map(({ code, path: at }) => ({ code, path: at })),
        [{ code: 'record-unreadable', path: 'record.json' }],
        `${what}: the refusal is the one finding, whether or not a digest is expected`,
      );
      assert.match(result.findings[0].message, /cannot be read as UTF-8 JSON .*nothing else was examined$/su);
      assert.equal(result.freshness, 'not-assessed');
    }
    assert.deepEqual(fs.readFileSync(file), planted, 'validation is read-only');
    assert.deepEqual(
      fs.readFileSync(path.join(retained, 'selection.json')),
      selectionBytes,
      'the selection file was not touched',
    );
  };
  for (const [what, sequence] of INVALID_UTF8) unreadable(withBytes(shaped, '?', sequence), what);
  unreadable(Buffer.from(`\uFEFF${shaped}`, 'utf8'), 'a byte order mark');
  unreadable(Buffer.alloc(0), 'an empty record');
  unreadable(Buffer.from(`${shaped}{}`, 'utf8'), 'trailing content');
  // Parsing alone keeps the last of two values; the record states its result twice.
  assert.ok(shaped.includes('\n  "result": "pass",\n'), 'the record states its result once');
  unreadable(Buffer.from(shaped.replace(/^\{\n/u, '{\n  "result": "fail",\n'), 'utf8'), 'a repeated member name');
  // A readable record whose bytes differ from the receipt is the distinct mismatch finding, not a refusal.
  fs.writeFileSync(file, withBytes(shaped, '?', Buffer.from('é\uFFFD', 'utf8')));
  assert.equal(
    validateEvidence(retained, { head: record.head, tree: record.indexTree }).ok,
    true,
    'valid multibyte text with an encoded U+FFFD decodes',
  );
  assert.deepEqual(
    validateEvidence(retained, pinned).findings.map(({ code }) => code),
    ['record-mismatch'],
    'a readable changed record is a mismatch against the receipt, not an unreadable one',
  );
});

// A selection.json that is not valid UTF-8 or repeats a member name, with
// record.json untouched and the selection artifact digest matching the planted
// bytes, is the one selection-file finding: the record is decoded and judged
// as usual.
test('a retained copy whose selection.json alone holds invalid UTF-8 or a repeated member reports the selection file and nothing else', (t) => {
  const fixture = committedRepository(t);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: [{ name: 'check', command: process.execPath, args: ['-e', ''], cwd: fixture.root }],
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const expected = expectedIdentity(record);
  const shaped = serializeMetadata(record.selection).toString('utf8');
  assert.ok(shaped.includes('"check"'), 'the check name is the string the bytes are planted in');
  const planted = [
    ...INVALID_UTF8.map(([what, sequence]) => [
      what,
      withBytes(shaped, 'check', Buffer.concat([Buffer.from('ch'), Buffer.from(sequence), Buffer.from('eck')])),
    ]),
    // Parsing alone keeps the last value, which would equal the record's selection.
    [
      'a repeated member name',
      Buffer.from(shaped.replace('"name": "check"', '"name": "other",\n    "name": "check"'), 'utf8'),
    ],
  ];
  assert.notEqual(planted.at(-1)[1].toString('utf8'), shaped, 'the member is repeated');
  for (const [what, bytes] of planted) {
    const copy = path.join(fixture.outer, what);
    fs.cpSync(directory, copy, { recursive: true });
    fs.writeFileSync(path.join(copy, 'selection.json'), bytes);
    const altered = structuredClone(record);
    altered.artifacts.find((artifact) => artifact.path === 'selection.json').sha256 = artifactDigest(
      copy,
      'selection.json',
    );
    fs.writeFileSync(path.join(copy, 'record.json'), serializeMetadata(altered));
    const result = validateEvidence(copy, expected);
    assert.equal(result.ok, false, what);
    assert.deepEqual(
      result.findings.map(({ code, path: at }) => ({ code, path: at })),
      [{ code: 'selection-file', path: 'selection.json' }],
      `${what}: the selection file is the one finding; the record was decoded and judged`,
    );
    assert.match(result.findings[0].message, /is not valid UTF-8 JSON/u);
    assert.deepEqual(fs.readFileSync(path.join(copy, 'selection.json')), bytes, 'validation is read-only');
  }
});

// A directory at selection.json holds no selection bytes to compare with the
// record, so it is the selection-file finding whether or not the manifest
// lists the name; the artifact inventory adds its own findings beside it.
test('a directory at selection.json is reported as the selection file, with and without its manifest entry', (t) => {
  const fixture = committedRepository(t);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: [{ name: 'check', command: process.execPath, args: ['-e', ''], cwd: fixture.root }],
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const expected = expectedIdentity(record);
  const selectionFile = {
    code: 'selection-file',
    path: 'selection.json',
    message: 'selection.json is a directory, not a regular file',
  };
  const missing = { code: 'artifact-missing', path: 'selection.json', message: 'listed in the record but absent' };
  for (const [listed, findings] of [
    [true, [missing, selectionFile]],
    [false, [selectionFile]],
  ]) {
    const copy = path.join(fixture.outer, listed ? 'directory-listed' : 'directory-unlisted');
    fs.cpSync(directory, copy, { recursive: true });
    fs.rmSync(path.join(copy, 'selection.json'));
    fs.mkdirSync(path.join(copy, 'selection.json'));
    const altered = structuredClone(record);
    if (!listed) altered.artifacts = altered.artifacts.filter((artifact) => artifact.path !== 'selection.json');
    fs.writeFileSync(path.join(copy, 'record.json'), serializeMetadata(altered));
    const result = validateEvidence(copy, expected);
    assert.equal(result.ok, false, `listed: ${listed}`);
    assert.deepEqual(result.findings, findings, `listed: ${listed}`);
    assert.ok(fs.statSync(path.join(copy, 'selection.json')).isDirectory(), 'validation is read-only');
  }
});

// The parsed metadata bound at the consumer: a record or selection file at
// the bound is decoded and judged as usual; one byte more is refused before
// any conversion or decoding, with a stable code and nothing else examined.
test('validate decodes record.json at the metadata bound and refuses it one byte above, examining nothing else', (t) => {
  const fixture = committedRepository(t);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: [],
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const expected = { head: record.head, tree: record.indexTree };
  // `runtime` is permissive to extra keys, so padding there keeps the record conformant.
  for (const [name, size, ok] of [
    ['below', METADATA_FILE_LIMIT - 1, true],
    ['at', METADATA_FILE_LIMIT, true],
    ['above', METADATA_FILE_LIMIT + 1, false],
  ]) {
    const copy = path.join(fixture.outer, name);
    fs.cpSync(directory, copy, { recursive: true });
    const padded = paddedTo(size, (padding) => ({ ...record, runtime: { ...record.runtime, padding } }));
    assert.equal(serializeMetadata(padded).length, size);
    fs.writeFileSync(path.join(copy, 'record.json'), serializeMetadata(padded));
    const result = validateEvidence(copy, expected);
    assert.equal(result.ok, ok, `${name}: ${JSON.stringify(result.findings).slice(0, 300)}`);
    if (!ok) {
      assert.deepEqual(
        result.findings.map(({ code, path: file }) => ({ code, path: file })),
        [{ code: 'record-too-large', path: 'record.json' }],
      );
      assert.match(result.findings[0].message, /more than 16777216 bytes.*not decoded; nothing else was examined/u);
    }
    assert.equal(result.freshness, 'not-assessed');
  }
});

test('validate decodes selection.json at the metadata bound and reports it one byte above without decoding', (t) => {
  const fixture = committedRepository(t);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: [{ name: 'check', command: process.execPath, args: ['-e', ''], cwd: fixture.root }],
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const expected = { head: record.head, tree: record.indexTree };
  for (const [name, size, ok] of [
    ['at', METADATA_FILE_LIMIT, true],
    ['above', METADATA_FILE_LIMIT + 1, false],
  ]) {
    const copy = path.join(fixture.outer, name);
    fs.cpSync(directory, copy, { recursive: true });
    // JSON whitespace keeps the selection deep-equal to the record's while reaching the size.
    const original = serializeMetadata(record.selection);
    const bytes = Buffer.concat([original, Buffer.alloc(size - original.length, 0x20)]);
    assert.equal(bytes.length, size);
    fs.writeFileSync(path.join(copy, 'selection.json'), bytes);
    const altered = structuredClone(record);
    altered.artifacts.find((artifact) => artifact.path === 'selection.json').sha256 = artifactDigest(
      copy,
      'selection.json',
    );
    fs.writeFileSync(path.join(copy, 'record.json'), serializeMetadata(altered));
    const result = validateEvidence(copy, expected);
    assert.equal(result.ok, ok, `${name}: ${JSON.stringify(result.findings).slice(0, 300)}`);
    if (!ok) {
      assert.deepEqual(
        result.findings.map(({ code, path: file }) => ({ code, path: file })),
        [{ code: 'selection-file', path: 'selection.json' }],
      );
      assert.match(result.findings[0].message, /more than 16777216 bytes.*not decoded/u);
    }
  }
});
