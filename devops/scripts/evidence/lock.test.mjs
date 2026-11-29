import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { captureEvidence } from './capture.mjs';
import { METADATA_FILE_LIMIT } from './metadata-files.mjs';
import { selectEvidence } from './select.mjs';
import { createStoreLock, serializeLockRecord, storeLockFile, withStoreLock } from './store-lock.mjs';
import { INVALID_UTF8, withBytes } from './test-bytes.mjs';
import { LINE_UNSAFE_CODES } from './test-display.mjs';
import { spawnLimited } from '../test-spawn.mjs';
import { FIFO_LIMIT_MS, examineWithoutBlocking, observeEntry } from './test-entry-access.mjs';
import { LINK_PRIVILEGE, fileLinksAllowed } from './test-file-links.mjs';
import { MODES_ENFORCED, commandFixture, repository } from './test-support.mjs';

function aligned(t) {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const store = path.join(fixture.outer, 'captures');
  const captured = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  return { ...fixture, store, captured };
}

const POSIX = process.platform !== 'win32';

// The guide names the lock `capture-<checkout hash>.lock`, the hash being the
// lowercase hexadecimal SHA-256 of the UTF-8 canonical checkout path, so two
// checkouts sharing one store hold separate locks and do not exclude each other.
test('two checkouts capturing into one store hold separately named locks and do not block each other', (t) => {
  const first = aligned(t);
  const second = repository(t);
  second.write('tracked.txt', 'committed\n');
  second.git(['add', '-A']);
  second.git(['commit', '-q', '-m', 'initial']);
  const lockOf = (root) =>
    path.join(
      first.store,
      `capture-${createHash('sha256').update(fs.realpathSync.native(root), 'utf8').digest('hex')}.lock`,
    );
  assert.notEqual(lockOf(first.root), lockOf(second.root), 'each checkout has its own lock name');
  withStoreLock(first.store, first.root, () => {
    assert.equal(storeLockFile(first.store, fs.realpathSync.native(first.root)), lockOf(first.root));
    assert.ok(fs.existsSync(lockOf(first.root)), 'the documented lock file is held');
    assert.throws(
      () => captureEvidence({ root: first.root, registry: [], out: first.store, env: first.env }),
      (error) => error.code === 'store-locked' && error.message.includes(lockOf(first.root)),
      'the same checkout is excluded',
    );
    withStoreLock(first.store, second.root, () => {
      assert.ok(fs.existsSync(lockOf(second.root)), 'the other checkout holds its own documented lock file');
      assert.ok(fs.existsSync(lockOf(first.root)), 'the first checkout keeps its lock');
    });
    const other = captureEvidence({ root: second.root, registry: [], out: first.store, env: second.env });
    assert.equal(other.record.result, 'pass', 'the other checkout captures while the first holds its lock');
  });
  assert.equal(fs.existsSync(lockOf(first.root)), false, 'the lock is released');
});

test('a checkout lock blocks live selection even when no partial attempt is visible', (t) => {
  const fixture = aligned(t);
  const { head, indexTree: tree, selectionDigest } = fixture.captured.record;
  // This is the interval before an attempt is created, or after publication
  // while the capture is still finalizing and releasing its lock.
  withStoreLock(fixture.store, fixture.root, () => {
    assert.throws(
      () => selectEvidence({ store: fixture.store, head, tree, selectionDigest }),
      (error) =>
        error.code === 'refresh-pending' &&
        error.message ===
          `a capture of this checkout holds ${lockOf(fixture)}; wait for that capture to end, and follow the ` +
            "guide's lock recovery only once you have established that no capture of this checkout is still running",
      'a published pass cannot bypass a capture that still owns the checkout lock, and the refusal names the next step',
    );
  });
});

test('a purported stale lock is preserved and reports its owner for explicit recovery', (t) => {
  const fixture = aligned(t);
  let file;
  let owner;
  withStoreLock(fixture.store, fixture.root, () => {
    const name = fs.readdirSync(fixture.store).find((entry) => entry.endsWith('.lock'));
    assert.ok(name, 'the fixture holds a real capture lock');
    file = path.join(fixture.store, name);
    owner = JSON.parse(fs.readFileSync(file, 'utf8'));
  });
  const stale = { ...owner, pid: 99_999_999, host: 'peer-fixture.invalid', createdAt: '2000-01-01T00:00:00.000Z' };
  const bytes = JSON.stringify(stale);
  fs.writeFileSync(file, bytes);
  const sentinel = path.join(fixture.outer, 'check ran');
  // The ordinary foreign-owner control: its details are displayed as recorded.
  const observed = observeEntry(file, () =>
    captureEvidence({
      root: fixture.root,
      registry: [
        {
          name: 'marker',
          command: process.execPath,
          args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, '')`],
        },
      ],
      out: fixture.store,
      env: fixture.env,
    }),
  );
  assert.equal(observed.error?.code, 'store-locked', observed.error?.message);
  assert.equal(
    observed.error.message,
    `capture store is locked at ${file} by pid 99999999 on host peer-fixture.invalid since 2000-01-01T00:00:00.000Z; ` +
      'establish that this owner has ended before removing the lock explicitly',
    'the diagnostic identifies the lock and reported owner rather than stealing it based on age or PID',
  );
  assert.deepEqual(observed.opens, ['r'], 'the lock is opened once for reading');
  assert.equal(fs.readFileSync(file, 'utf8'), bytes, 'no automatic stale-lock rewrite or removal');
  assert.equal(fs.existsSync(sentinel), false, 'a locked store starts no check');
});

test('a lock removed during the run is reported as missing after the run completes, carrying the completed value', (t) => {
  const fixture = aligned(t);
  let file;
  const value = withStoreLock(fixture.store, fixture.root, () => {
    file = path.join(
      fixture.store,
      fs.readdirSync(fixture.store).find((entry) => entry.endsWith('.lock')),
    );
    return 'published';
  });
  assert.equal(value, 'published');
  assert.throws(
    () =>
      withStoreLock(fixture.store, fixture.root, () => {
        fs.unlinkSync(file);
        return 'published without a lock';
      }),
    (error) =>
      error.code === 'store-lock-missing' &&
      error.result === 'published without a lock' &&
      error.message.includes(file) &&
      /unverified/u.test(error.message),
  );
  assert.equal(fs.existsSync(file), false, 'no lock is recreated');
});

// What release says when the lock is gone: it does not know whether the run
// published anything, so the sentence states only what is unverified and the
// next action; the caller that holds a completed result reports publication.
const MISSING_LOCK_ORDERING =
  'capture ordering for this checkout is unverified: inspect the store for another owner before acting on retained ' +
  'evidence, and rely on a completed record only after ordinary selection and validation';

test('a lock removed during a run that then fails is reported as missing beside the run failure, claiming no publication and carrying no result', (t) => {
  const fixture = aligned(t);
  let file;
  const failure = new Error('the run failed');
  let error;
  try {
    withStoreLock(fixture.store, fixture.root, () => {
      file = path.join(
        fixture.store,
        fs.readdirSync(fixture.store).find((entry) => entry.endsWith('.lock')),
      );
      fs.unlinkSync(file);
      throw failure;
    });
  } catch (caught) {
    error = caught;
  }
  assert.ok(error instanceof AggregateError, `the run failure and the lock failure are aggregated: ${error}`);
  assert.equal(error.message, 'capture and lock cleanup both failed');
  assert.equal(error.errors.length, 2);
  assert.equal(error.errors[0], failure, 'the run failure is the first member, as thrown');
  const [, missing] = error.errors;
  assert.equal(missing.code, 'store-lock-missing');
  assert.equal(missing.message, `capture lock disappeared before release at ${file}; ${MISSING_LOCK_ORDERING}`);
  assert.equal('result' in missing, false, 'no completed value is carried');
  assert.doesNotMatch(missing.message, /published/u, 'nothing was published, and the lock owner does not claim it');
  assert.equal(fs.existsSync(file), false, 'no lock is recreated');
});

test('a lock whose owner changed during the run is left in place and reported as changed, carrying the completed value', (t) => {
  const fixture = aligned(t);
  let file;
  assert.throws(
    () =>
      withStoreLock(fixture.store, fixture.root, () => {
        file = path.join(
          fixture.store,
          fs.readdirSync(fixture.store).find((entry) => entry.endsWith('.lock')),
        );
        fs.writeFileSync(file, JSON.stringify({ pid: 1, host: 'other.invalid', token: 'another owner' }));
        return 'published';
      }),
    (error) => error.code === 'store-lock-changed' && error.result === 'published',
  );
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).token, 'another owner', 'the other owner keeps its lock');
});

test('capture command reports a record published before its lock went missing, then fails with the lock path', (t) => {
  const fixture = commandFixture(t);
  // The first check removes every lock in the store, as an operator deleting an active lock would.
  fixture.write(
    'checks/first.mjs',
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      `const store = ${JSON.stringify(path.join(fixture.root, '.verification-logs'))};`,
      "for (const name of fs.readdirSync(store)) if (name.endsWith('.lock')) fs.unlinkSync(path.join(store, name));",
      "console.log('first');",
    ].join('\n'),
  );
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'remove the lock during the run']);
  const result = fixture.run(['capture']);
  assert.equal(result.status, 1, result.stderr);
  const published = JSON.parse(result.stdout);
  assert.equal(published.result, 'pass');
  assert.equal(path.basename(published.directory).endsWith('.partial'), false, 'the attempt was published');
  const record = JSON.parse(fs.readFileSync(path.join(published.directory, 'record.json'), 'utf8'));
  assert.equal(record.result, 'pass');
  assert.equal(record.sequence, published.sequence);
  const store = path.join(fixture.root, '.verification-logs');
  assert.deepEqual(
    fs.readdirSync(store).filter((name) => name.endsWith('.lock') || name.endsWith('.partial')),
    [],
    'no lock is recreated and nothing stays partial',
  );
  const [line] = result.stderr.trimEnd().split('\n');
  assert.ok(
    line.startsWith(`evidence: capture published ${published.directory} but [store-lock-missing]: `),
    result.stderr,
  );
  assert.match(line, /disappeared before release at .*capture-[0-9a-f]{64}\.lock; .*unverified/u, result.stderr);
  assert.ok(line.includes(store), 'the lock path names the store');
});

test('a lock whose content cannot be decoded at release is left in place and reported as changed, with the path and the manual recovery', (t) => {
  const fixture = aligned(t);
  let file;
  const garbage = 'not json {';
  assert.throws(
    () =>
      withStoreLock(fixture.store, fixture.root, () => {
        file = path.join(
          fixture.store,
          fs.readdirSync(fixture.store).find((entry) => entry.endsWith('.lock')),
        );
        fs.writeFileSync(file, garbage);
        return 'published';
      }),
    (error) =>
      error.code === 'store-lock-changed' &&
      error.result === 'published' &&
      error.message ===
        `capture lock at ${file} cannot be decoded as UTF-8 JSON; its owner cannot be established, so the lock is ` +
          'left in place: inspect the lock file and the store for another owner, then recover it manually' &&
      error.cause instanceof SyntaxError,
    'the diagnostic carries the existing changed-owner code, the lock path, the fixed reason and the manual next action',
  );
  assert.equal(fs.readFileSync(file, 'utf8'), garbage, 'the undecodable lock is neither rewritten nor removed');
});

// The lock is the store's fifth parsed file. Its writer counts the exact
// compact UTF-8 bytes it would store, final newline included, and refuses an
// oversized record before any entry exists.
test('the lock writer stores the exact compact record at the bound and refuses one byte more without creating an entry', (t) => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'evidence lock-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const owner = { checkout: '/c', pid: 1, host: 'h', createdAt: '2000-01-01T00:00:00.000Z', token: 'é' };
  const compact = `${JSON.stringify(owner)}\n`;
  assert.equal(compact, '{"checkout":"/c","pid":1,"host":"h","createdAt":"2000-01-01T00:00:00.000Z","token":"é"}\n');
  assert.deepEqual(serializeLockRecord(owner), Buffer.from(compact, 'utf8'));
  assert.equal(serializeLockRecord(owner).length, compact.length + 1, 'a two-byte character counts twice');
  const padded = (bytes) => {
    const base = serializeLockRecord({ ...owner, padding: '' }).length;
    const value = { ...owner, padding: 'é'.repeat(Math.floor((bytes - base) / 2)) + ' '.repeat((bytes - base) % 2) };
    assert.equal(serializeLockRecord(value).length, bytes);
    return value;
  };
  const at = path.join(directory, 'capture-at.lock');
  const atOwner = padded(METADATA_FILE_LIMIT);
  assert.equal(createStoreLock(at, atOwner), METADATA_FILE_LIMIT);
  assert.deepEqual(fs.readFileSync(at), serializeLockRecord(atOwner), 'the stored bytes are the compact record');
  assert.equal(
    Buffer.byteLength(JSON.stringify(atOwner), 'utf8'),
    METADATA_FILE_LIMIT - 1,
    'the final newline is the last counted byte',
  );
  if (POSIX) assert.equal(fs.statSync(at).mode & 0o777, 0o600, 'the lock is private to its owner');
  assert.throws(() => createStoreLock(at, owner), { code: 'EEXIST' }, 'creation stays exclusive');
  assert.deepEqual(fs.readFileSync(at), serializeLockRecord(atOwner), 'an existing entry is untouched');
  const above = path.join(directory, 'capture-above.lock');
  assert.throws(
    () => createStoreLock(above, padded(METADATA_FILE_LIMIT + 1)),
    (error) =>
      error.code === 'metadata-too-large' &&
      error.file === above &&
      error.bytes === METADATA_FILE_LIMIT + 1 &&
      error.limit === METADATA_FILE_LIMIT &&
      error.message.includes('capture-above.lock would hold 16777217 bytes, more than the 16777216-byte bound') &&
      error.message.includes('no lock was created and no capture started'),
  );
  assert.equal(fs.existsSync(above), false, 'no entry is created for a refused record');
  // The compact form is what is counted: a record whose two-space form would
  // exceed the bound is stored when its compact form fits.
  const wide = { ...owner, list: Array.from({ length: 2_500_000 }, () => 0) };
  assert.ok(serializeLockRecord(wide).length < METADATA_FILE_LIMIT, 'the compact form fits');
  assert.ok(Buffer.byteLength(JSON.stringify(wide, null, 2), 'utf8') > METADATA_FILE_LIMIT, 'a pretty form would not');
  const wideFile = path.join(directory, 'capture-wide.lock');
  assert.equal(createStoreLock(wideFile, wide), serializeLockRecord(wide).length);
});

/**
 * Run `action` while test-local wrappers around the real `JSON.parse` and
 * `TextDecoder.prototype.decode` delegate unchanged, catch the object the
 * real operation throws, record it and rethrow that same object; both are
 * restored in `finally` whether the action returns or throws. The store
 * decodes through those two at call time, so the recorded objects are the
 * ones it saw thrown. Returns the action's result with `thrown`.
 */
function observeDecoders(action) {
  const real = { parse: JSON.parse, decode: TextDecoder.prototype.decode };
  const thrown = [];
  JSON.parse = function parse(...args) {
    try {
      return real.parse.apply(this, args);
    } catch (error) {
      thrown.push(error);
      throw error;
    }
  };
  TextDecoder.prototype.decode = function decode(...args) {
    try {
      return real.decode.apply(this, args);
    } catch (error) {
      thrown.push(error);
      throw error;
    }
  };
  try {
    return { ...action(), thrown };
  } finally {
    JSON.parse = real.parse;
    TextDecoder.prototype.decode = real.decode;
  }
}

// Entries both ownership readers must refuse: a non-file, which is never
// followed or opened, and a regular file that is unreadable or beyond the
// bound, which is opened but never decoded. `plant` replaces the lock at
// `lock`; `preserved` checks that the entry is still there untouched; `reason`
// is what both readers say about it; `reads` lists the successful read opens
// of the entry expected: none for a non-file or an unreadable file, one for a
// regular file that is then read to the bound.
const entries = [
  {
    kind: 'a directory',
    nonFile: true,
    plant: (lock) => {
      fs.rmSync(lock, { force: true });
      fs.mkdirSync(lock);
    },
    preserved: (lock) => assert.ok(fs.lstatSync(lock).isDirectory(), 'the directory is left in place'),
    reason: /is a directory, not a regular file; it was not followed, opened or read/u,
    reads: [],
  },
  {
    kind: 'a symbolic link to a lock record of another owner',
    fileLink: true,
    nonFile: true,
    plant: (lock, outer) => {
      const elsewhere = path.join(outer, 'lock elsewhere');
      fs.writeFileSync(elsewhere, `${JSON.stringify({ pid: 1, host: 'other.invalid', token: 'linked owner' })}\n`);
      fs.rmSync(lock, { force: true });
      fs.symlinkSync(elsewhere, lock, POSIX ? undefined : 'file');
    },
    preserved: (lock, outer) => {
      assert.ok(fs.lstatSync(lock).isSymbolicLink(), 'the link is left in place');
      assert.equal(
        JSON.parse(fs.readFileSync(path.join(outer, 'lock elsewhere'), 'utf8')).token,
        'linked owner',
        'the target is untouched',
      );
    },
    reason: /is a symbolic link, not a regular file; it was not followed, opened or read/u,
    reads: [],
  },
  {
    kind: 'a FIFO with no writer',
    nonFile: true,
    skip: POSIX ? false : 'named pipes are not files on Windows; mkfifo is unavailable',
    // An examination that opened a pipe with no writer would block, so a child
    // process runs it under a short limit (see `observeInChild`).
    child: true,
    plant: (lock) => {
      fs.rmSync(lock, { force: true });
      execFileSync('mkfifo', [lock]);
    },
    plantInChild: "fs.rmSync(lock, { force: true }); execFileSync('mkfifo', [lock]);",
    preserved: (lock) => assert.ok(fs.lstatSync(lock).isFIFO(), 'the FIFO is left in place'),
    reason: /is a FIFO, not a regular file; it was not followed, opened or read/u,
    reads: [],
  },
  {
    kind: 'an unreadable file',
    skip: MODES_ENFORCED ? false : 'a mode-0 file is unreadable only to an unprivileged POSIX user',
    plant: (lock) => {
      fs.writeFileSync(lock, `${JSON.stringify({ pid: 1, host: 'other.invalid', token: 'hidden owner' })}\n`);
      fs.chmodSync(lock, 0);
    },
    preserved: (lock) => {
      assert.equal(fs.statSync(lock).mode & 0o777, 0, 'the entry keeps its mode');
      assert.ok(fs.statSync(lock).size > 0, 'and its bytes');
    },
    reason: /cannot be read \(EACCES[^)]*\)/u,
    // The open itself fails, so no descriptor on the entry is ever obtained.
    reads: [],
    cause: 'EACCES',
  },
  {
    kind: 'a file one byte above the bound',
    plant: (lock) => fs.writeFileSync(lock, Buffer.alloc(METADATA_FILE_LIMIT + 1, 0x7b)),
    preserved: (lock) => assert.equal(fs.statSync(lock).size, METADATA_FILE_LIMIT + 1, 'the entry keeps its bytes'),
    reason: /holds more than 16777216 bytes, the bound for parsed metadata; it was not decoded/u,
    reads: ['r'],
  },
  {
    kind: 'a file three times the bound',
    plant: (lock) => fs.writeFileSync(lock, Buffer.alloc(3 * METADATA_FILE_LIMIT, 0x7b)),
    preserved: (lock) => assert.equal(fs.statSync(lock).size, 3 * METADATA_FILE_LIMIT, 'the entry keeps its bytes'),
    reason: /holds more than 16777216 bytes, the bound for parsed metadata; it was not decoded/u,
    reads: ['r'],
  },
];

const lockOf = (fixture) => storeLockFile(fixture.store, fs.realpathSync.native(fixture.root));

/**
 * What `observeEntry` returns for `action`, a statement list ending in a
 * `return`, run in a child process under `FIFO_LIMIT_MS`. The child imports the
 * production modules and observes `lock` itself, and reports the failure's
 * code, message, completed value and cause code with the opens and bytes read.
 * An examination that opens a named pipe blocks, and the failure says so
 * instead of hanging the suite.
 */
function observeInChild(entry, lock, action) {
  const module = (name) => JSON.stringify(new URL(name, import.meta.url).href);
  const script = [
    "import { execFileSync } from 'node:child_process';",
    "import fs from 'node:fs';",
    `import { captureEvidence } from ${module('./capture.mjs')};`,
    `import { withStoreLock } from ${module('./store-lock.mjs')};`,
    `import { observeEntry } from ${module('./test-entry-access.mjs')};`,
    `const lock = ${JSON.stringify(lock)};`,
    `const observed = observeEntry(lock, () => { ${action} });`,
    'const failure = observed.error;',
    'const error = failure && { code: failure.code, message: failure.message, result: failure.result, cause: failure.cause && { code: failure.cause.code } };',
    'console.log(JSON.stringify({ error, opens: observed.opens, bytesRead: observed.bytesRead }));',
  ].join('\n');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = examineWithoutBlocking(entry, () =>
    spawnLimited(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      env,
      timeout: FIFO_LIMIT_MS,
    }),
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

for (const {
  kind,
  skip = false,
  fileLink = false,
  child,
  plant,
  plantInChild,
  preserved,
  reason,
  reads,
  cause,
} of entries) {
  test(
    `acquisition refuses an existing lock entry that is ${kind} as store-locked, without following or decoding it`,
    { skip },
    (t) => {
      const fixture = aligned(t);
      const lock = lockOf(fixture);
      if (fileLink && !fileLinksAllowed(path.dirname(lock))) return t.skip(LINK_PRIVILEGE);
      plant(lock, fixture.outer);
      const sentinel = path.join(fixture.outer, 'check ran');
      const registry = [
        {
          name: 'marker',
          command: process.execPath,
          args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, '')`],
        },
      ];
      const observed = child
        ? observeInChild(
            kind,
            lock,
            `return captureEvidence(${JSON.stringify({ root: fixture.root, registry, out: fixture.store, env: fixture.env })});`,
          )
        : observeEntry(lock, () =>
            captureEvidence({ root: fixture.root, registry, out: fixture.store, env: fixture.env }),
          );
      assert.equal(observed.error?.code, 'store-locked', observed.error?.message);
      assert.ok(observed.error.message.includes(lock), 'the diagnostic names the lock path');
      assert.match(observed.error.message, /by an owner that cannot be established: the lock /u);
      assert.match(observed.error.message, reason);
      assert.match(observed.error.message, /establish that this owner has ended before removing the lock explicitly$/u);
      assert.deepEqual(
        observed.opens.filter((flags) => flags === 'r'),
        reads,
        reads.length ? 'the regular file is opened once for reading' : 'no descriptor on the entry was obtained',
      );
      assert.ok(
        observed.bytesRead <= METADATA_FILE_LIMIT + 1,
        `at most limit + 1 bytes are read: ${observed.bytesRead}`,
      );
      preserved(lock, fixture.outer);
      if (cause) fs.chmodSync(lock, 0o600);
      assert.equal(fs.existsSync(sentinel), false, 'a locked store starts no check');
    },
  );

  test(
    `a lock that is ${kind} at release is left in place and reported as changed with the reason, carrying the completed value`,
    { skip },
    (t) => {
      const fixture = aligned(t);
      const lock = lockOf(fixture);
      if (fileLink && !fileLinksAllowed(path.dirname(lock))) return t.skip(LINK_PRIVILEGE);
      const observed = child
        ? observeInChild(
            kind,
            lock,
            `return withStoreLock(${JSON.stringify(fixture.store)}, ${JSON.stringify(fixture.root)}, () => { ${plantInChild} return 'published'; });`,
          )
        : observeEntry(lock, () =>
            withStoreLock(fixture.store, fixture.root, () => {
              plant(lock, fixture.outer);
              return 'published';
            }),
          );
      assert.equal(observed.error?.code, 'store-lock-changed', observed.error?.message);
      assert.equal(observed.error.result, 'published', 'the completed value is carried');
      assert.ok(observed.error.message.startsWith(`capture lock at ${lock} `), observed.error.message);
      assert.match(observed.error.message, reason);
      assert.match(
        observed.error.message,
        /; its owner cannot be established, so the lock is left in place: inspect the lock file and the store for another owner, then recover it manually$/u,
      );
      if (cause) assert.equal(observed.error.cause?.code, cause, 'the original failure is kept as the cause');
      assert.deepEqual(
        observed.opens.filter((flags) => flags === 'r'),
        reads,
        reads.length
          ? 'release opened the regular file once for reading'
          : 'release obtained no descriptor on the entry',
      );
      assert.ok(
        observed.bytesRead <= METADATA_FILE_LIMIT + 1,
        `at most limit + 1 bytes are read: ${observed.bytesRead}`,
      );
      preserved(lock, fixture.outer);
      if (cause) fs.chmodSync(lock, 0o600);
    },
  );
}

test('release decodes a same-owner lock record below and at the bound and refuses one byte above it', (t) => {
  const fixture = aligned(t);
  const lock = lockOf(fixture);
  const repad = (bytes) => {
    const owner = JSON.parse(fs.readFileSync(lock, 'utf8'));
    const base = serializeLockRecord({ ...owner, padding: '' }).length;
    const value = { ...owner, padding: 'é'.repeat(Math.floor((bytes - base) / 2)) + ' '.repeat((bytes - base) % 2) };
    const record = serializeLockRecord(value);
    assert.equal(record.length, bytes);
    fs.writeFileSync(lock, record);
    return record;
  };
  for (const bytes of [METADATA_FILE_LIMIT - 1, METADATA_FILE_LIMIT]) {
    const observed = observeEntry(lock, () =>
      withStoreLock(fixture.store, fixture.root, () => {
        repad(bytes);
        return `published at ${bytes}`;
      }),
    );
    assert.equal(observed.value, `published at ${bytes}`, observed.error?.message);
    assert.equal(fs.existsSync(lock), false, 'the in-bound same-owner lock is released');
    assert.ok(observed.bytesRead <= METADATA_FILE_LIMIT + 1, `at most limit + 1 bytes are read: ${observed.bytesRead}`);
  }
  let record;
  const observed = observeEntry(lock, () =>
    withStoreLock(fixture.store, fixture.root, () => {
      record = repad(METADATA_FILE_LIMIT + 1);
      return 'published above';
    }),
  );
  assert.equal(observed.error?.code, 'store-lock-changed', observed.error?.message);
  assert.equal(observed.error.result, 'published above');
  assert.match(
    observed.error.message,
    /holds more than 16777216 bytes, the bound for parsed metadata; it was not decoded/u,
  );
  assert.equal(observed.bytesRead, METADATA_FILE_LIMIT + 1, 'exactly one byte more than the bound was observed');
  assert.deepEqual(fs.readFileSync(lock), record, 'the oversized same-owner entry is left in place');
});

// Admission is judged before the open: an entry replaced between the two is
// not detected here, which the guide records as a limit.

const UNKNOWN_OWNER = 'by an owner that cannot be established: the lock does not hold an owner record';
const UNDECODABLE = 'by an owner that cannot be established: the lock cannot be decoded as UTF-8 JSON';
const MANUAL_ACTION = 'establish that this owner has ended before removing the lock explicitly';
const MANUAL_RECOVERY = 'inspect the lock file and the store for another owner, then recover it manually';

/** A foreign owner record whose compact bytes with the final newline number exactly `bytes`. */
function foreignOwnerOf(bytes) {
  const owner = { checkout: '/elsewhere', pid: 4242, host: 'other.invalid', createdAt: '2000-01-01T00:00:00.000Z' };
  const base = serializeLockRecord({ ...owner, token: 'foreign', padding: '' }).length;
  const record = serializeLockRecord({
    ...owner,
    token: 'foreign',
    padding: 'é'.repeat(Math.floor((bytes - base) / 2)) + ' '.repeat((bytes - base) % 2),
  });
  assert.equal(record.length, bytes);
  return record;
}

// What acquisition says about the content of a decoded, in-bound lock entry.
// The owner's details are displayed only from a non-array object with a
// positive safe-integer `pid` and a nonempty string `host`, with `createdAt`
// shown only when it is a string; any other decoded content, and a displayed
// `host` or `createdAt` holding a control, DEL, C1 or line-or-paragraph
// separator character, is described as an owner that cannot be established.
// Every case refuses as `store-locked`, names the lock path and the manual
// action, opens the entry once for reading, observes at most one byte more
// than the bound, leaves the bytes as planted and starts no check. The
// malformed case is the one acquisition execution of malformed JSON for the
// bound proof as well. The two boundary cases are the acquisition reader's
// foreign-owner records one byte below and exactly at the bound.
const decodedEntries = [
  { kind: 'an array', bytes: '[1]\n', expect: UNKNOWN_OWNER },
  { kind: 'an empty object', bytes: '{}\n', expect: UNKNOWN_OWNER },
  { kind: 'null', bytes: 'null\n', expect: UNKNOWN_OWNER },
  { kind: 'malformed JSON', bytes: 'not json {', expect: UNDECODABLE },
  ...INVALID_UTF8.map(([what, sequence]) => ({
    kind: `a record whose host holds ${what}`,
    bytes: () => withBytes('{"pid":4242,"host":"ab?cd","token":"foreign"}\n', '?', sequence),
    expect: UNDECODABLE,
  })),
  {
    kind: 'a record whose host holds an encoded U+FFFD',
    bytes: () => withBytes('{"pid":4242,"host":"ab?cd","token":"foreign"}\n', '?', [0xef, 0xbf, 0xbd]),
    expect: 'by pid 4242 on host ab\uFFFDcd',
  },
  {
    kind: 'a record whose host holds multibyte text',
    bytes: '{"pid":4242,"host":"héllo.invalid"}\n',
    expect: 'by pid 4242 on host héllo.invalid',
  },
  {
    kind: 'a byte order mark before a record',
    bytes: '\uFEFF{"pid":4242,"host":"other.invalid"}\n',
    expect: UNDECODABLE,
  },
  { kind: 'an empty file', bytes: '', expect: UNDECODABLE },
  {
    kind: 'a record followed by trailing content',
    bytes: '{"pid":4242,"host":"other.invalid"}\n{}',
    expect: UNDECODABLE,
  },
  {
    kind: 'a record that names its pid twice',
    bytes: '{"pid":4242,"host":"other.invalid","pid":7}\n',
    expect: UNDECODABLE,
  },
  { kind: 'an object without owner fields', bytes: '{"token":"x"}\n', expect: UNKNOWN_OWNER },
  { kind: 'a zero pid', bytes: '{"pid":0,"host":"other.invalid"}\n', expect: UNKNOWN_OWNER },
  { kind: 'a negative pid', bytes: '{"pid":-1,"host":"other.invalid"}\n', expect: UNKNOWN_OWNER },
  { kind: 'a fractional pid', bytes: '{"pid":1.5,"host":"other.invalid"}\n', expect: UNKNOWN_OWNER },
  { kind: 'a pid beyond the safe integers', bytes: '{"pid":9007199254740992,"host":"h"}\n', expect: UNKNOWN_OWNER },
  {
    kind: 'a string pid carrying a line break',
    bytes: '{"pid":"not a number\\r\\nSECOND","host":"other.invalid","token":"foreign"}\n',
    expect: UNKNOWN_OWNER,
  },
  { kind: 'an empty host', bytes: '{"pid":4242,"host":""}\n', expect: UNKNOWN_OWNER },
  { kind: 'a numeric host', bytes: '{"pid":4242,"host":7}\n', expect: UNKNOWN_OWNER },
  {
    kind: 'a usable pid and host without a time',
    bytes: '{"pid":4242,"host":"other.invalid","token":"foreign"}\n',
    expect: 'by pid 4242 on host other.invalid',
  },
  {
    kind: 'a usable pid and host with a numeric time',
    bytes: '{"pid":4242,"host":"other.invalid","createdAt":946684800000}\n',
    expect: 'by pid 4242 on host other.invalid',
  },
  {
    kind: 'a usable pid, host and string time',
    bytes: '{"pid":4242,"host":"other.invalid","createdAt":"2000-01-01T00:00:00.000Z"}\n',
    expect: 'by pid 4242 on host other.invalid since 2000-01-01T00:00:00.000Z',
  },
  {
    kind: 'a usable pid and a host carrying a line break and a forged publication line',
    bytes: (store) =>
      `${JSON.stringify({
        pid: 4242,
        host: `x.invalid\nevidence: capture published ${path.join(store, 'capture-000001-forged')} with result pass`,
        createdAt: '2000-01-01T00:00:00.000Z',
        token: 'foreign',
      })}\n`,
    expect: UNKNOWN_OWNER,
  },
  {
    kind: 'a usable pid and host and a time carrying a line break',
    bytes: '{"pid":4242,"host":"other.invalid","createdAt":"yesterday\\n"}\n',
    expect: UNKNOWN_OWNER,
  },
  {
    kind: 'a foreign owner record one byte below the bound',
    bytes: () => foreignOwnerOf(METADATA_FILE_LIMIT - 1),
    expect: 'by pid 4242 on host other.invalid since 2000-01-01T00:00:00.000Z',
  },
  {
    kind: 'a foreign owner record exactly at the bound',
    bytes: () => foreignOwnerOf(METADATA_FILE_LIMIT),
    expect: 'by pid 4242 on host other.invalid since 2000-01-01T00:00:00.000Z',
  },
];

for (const { kind, bytes, expect } of decodedEntries) {
  test(`acquisition refuses an existing in-bound lock entry decoding to ${kind} as store-locked, describing it truthfully on one line`, (t) => {
    const fixture = aligned(t);
    const lock = lockOf(fixture);
    const planted = typeof bytes === 'function' ? bytes(fixture.store) : bytes;
    fs.writeFileSync(lock, planted);
    const sentinel = path.join(fixture.outer, 'check ran');
    const registry = [
      {
        name: 'marker',
        command: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, '')`],
      },
    ];
    const observed = observeEntry(lock, () =>
      captureEvidence({ root: fixture.root, registry, out: fixture.store, env: fixture.env }),
    );
    assert.equal(observed.error?.code, 'store-locked', observed.error?.message);
    const prefix = `capture store is locked at ${lock} `;
    assert.ok(observed.error.message.startsWith(prefix), observed.error.message);
    const description = observed.error.message.slice(prefix.length, -`; ${MANUAL_ACTION}`.length);
    assert.ok(observed.error.message.endsWith(`; ${MANUAL_ACTION}`), observed.error.message);
    if (typeof expect === 'string') assert.equal(description, expect);
    else assert.match(description, expect);
    assert.equal(observed.error.message.split('\n').length, 1, 'the refusal is one line');
    assert.deepEqual(observed.opens, ['r'], 'the entry is opened once for reading');
    assert.ok(observed.bytesRead <= METADATA_FILE_LIMIT + 1, `at most limit + 1 bytes are read: ${observed.bytesRead}`);
    assert.equal(observed.bytesRead, Buffer.byteLength(planted), 'the whole in-bound entry was read');
    assert.deepEqual(fs.readFileSync(lock), Buffer.from(planted), 'the entry keeps its bytes for inspection');
    assert.equal(fs.existsSync(sentinel), false, 'a locked store starts no check');
  });
}

// The exact displayed-character rule, exercised for every code point of
// U+0000–U+001F, U+007F–U+009F, U+2028 and U+2029 in `host` and in a string
// `createdAt` of a record that passes the structural check, and for the
// characters next to those ranges, which are displayed as recorded. The
// planted records are decodable and in bound, so only the character rule
// decides; the rule is read at acquisition from the fields already decoded,
// without another read of the entry.
const ADJACENT = [0x20, 0x7e, 0xa0, 0x2027, 0x202a, 0xe9, 0x1f600];

test('acquisition describes an owner whose displayed host or time holds any line-unsafe code point as one it cannot establish, and displays the adjacent characters', (t) => {
  const fixture = aligned(t);
  const lock = lockOf(fixture);
  const describe = (host, createdAt) => {
    const planted = `${JSON.stringify({ checkout: '/elsewhere', pid: 4242, host, createdAt, token: 'foreign' })}\n`;
    fs.writeFileSync(lock, planted);
    let ran = false;
    const observed = observeEntry(lock, () =>
      withStoreLock(fixture.store, fixture.root, () => {
        ran = true;
      }),
    );
    assert.equal(observed.error?.code, 'store-locked', observed.error?.message);
    assert.equal(ran, false, 'a locked store runs nothing');
    assert.deepEqual(observed.opens, ['r'], 'the entry is opened once for reading');
    assert.deepEqual(fs.readFileSync(lock), Buffer.from(planted), 'the entry keeps its bytes');
    return observed.error.message;
  };
  const ordinaryHost = 'other.invalid';
  const ordinaryTime = '2000-01-01T00:00:00.000Z';
  const unknown = `capture store is locked at ${lock} ${UNKNOWN_OWNER}; ${MANUAL_ACTION}`;
  for (const code of LINE_UNSAFE_CODES) {
    const character = String.fromCodePoint(code);
    const label = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
    assert.equal(describe(`other${character}.invalid`, ordinaryTime), unknown, `${label} in host`);
    assert.equal(describe(character, ordinaryTime), unknown, `${label} as the whole host`);
    assert.equal(describe(ordinaryHost, `${ordinaryTime}${character}`), unknown, `${label} in createdAt`);
  }
  for (const code of ADJACENT) {
    const character = String.fromCodePoint(code);
    const label = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
    assert.equal(
      describe(`other${character}.invalid`, ordinaryTime),
      `capture store is locked at ${lock} by pid 4242 on host other${character}.invalid since ${ordinaryTime}; ${MANUAL_ACTION}`,
      `${label} in host is displayed`,
    );
    assert.equal(
      describe(ordinaryHost, `${ordinaryTime}${character}`),
      `capture store is locked at ${lock} by pid 4242 on host ${ordinaryHost} since ${ordinaryTime}${character}; ${MANUAL_ACTION}`,
      `${label} in createdAt is displayed`,
    );
  }
  // A line-unsafe character in a member that is not displayed does not change the description.
  assert.equal(
    (() => {
      const planted = `${JSON.stringify({ pid: 4242, host: ordinaryHost, createdAt: ordinaryTime, token: 'line\nbreak' })}\n`;
      fs.writeFileSync(lock, planted);
      return observeEntry(lock, () => withStoreLock(fixture.store, fixture.root, () => {})).error.message;
    })(),
    `capture store is locked at ${lock} by pid 4242 on host ${ordinaryHost} since ${ordinaryTime}; ${MANUAL_ACTION}`,
    'members that are not displayed are not examined',
  );
});

// In-bound lock bytes that cannot be decoded, at both readers. The reason is
// the fixed sentence whatever the decoder's own message quotes: the parser's
// excerpt of a malformed prefix, line breaks and escape characters included,
// and the strict decoder's complaint about invalid bytes stay out of the
// one-line diagnostic and are kept, as thrown, in the error's `cause`: the
// very object the real parser or decoder threw, observed through the
// delegating wrappers, which see exactly one throw per action. Each input is
// read once, left as planted, and starts no callback at acquisition; at
// release the completed value is carried out, or, when the run had already
// failed, that failure and the lock failure are thrown together as one
// `AggregateError`.
const undecodableEntries = [
  { kind: 'plain malformed JSON', bytes: 'not json {', cause: SyntaxError, quoted: 'not json {' },
  {
    kind: 'a malformed prefix holding a line break and a forged publication line',
    bytes: 'x\nevidence: capture published capture-000001-forged with result pass',
    cause: SyntaxError,
    quoted: 'x\nevidence',
  },
  { kind: 'a malformed prefix holding CR LF', bytes: 'x\r\nSECOND LINE {', cause: SyntaxError, quoted: 'x\r\nSECOND' },
  {
    kind: 'a malformed prefix holding an escape character',
    bytes: 'x\u001b[31mred',
    cause: SyntaxError,
    quoted: '\u001b',
  },
  // The decoder reports this one by position only; the reason is the same.
  { kind: 'a raw line break inside a JSON string', bytes: '{"pid":1,"host":"a\nb"}', cause: SyntaxError, quoted: null },
  ...INVALID_UTF8.map(([what, sequence]) => ({
    kind: `a JSON-shaped record whose host holds ${what}`,
    bytes: withBytes('{"pid":1,"host":"a?b","token":"foreign"}\n', '?', sequence),
    cause: TypeError,
    quoted: null,
  })),
];

for (const { kind, bytes, cause, quoted } of undecodableEntries) {
  const planted = Buffer.from(bytes);
  test(`acquisition refuses a lock holding ${kind} with the fixed reason on one line, keeping the decoder's error as the cause`, (t) => {
    const fixture = aligned(t);
    const lock = lockOf(fixture);
    fs.writeFileSync(lock, planted);
    let ran = false;
    const observed = observeDecoders(() =>
      observeEntry(lock, () =>
        withStoreLock(fixture.store, fixture.root, () => {
          ran = true;
        }),
      ),
    );
    assert.equal(observed.error?.code, 'store-locked', observed.error?.message);
    assert.equal(observed.error.message, `capture store is locked at ${lock} ${UNDECODABLE}; ${MANUAL_ACTION}`);
    assert.ok(observed.error.cause instanceof cause, `the decoder's error is the cause: ${observed.error.cause}`);
    assert.equal(observed.thrown.length, 1, 'the real parser or decoder threw exactly once');
    assert.equal(observed.error.cause, observed.thrown[0], 'the cause is the object the real parser or decoder threw');
    if (quoted !== null)
      assert.ok(
        observed.error.cause.message.includes(quoted),
        `the cause is the original error, which quotes the input: ${observed.error.cause.message}`,
      );
    assert.equal(
      observed.error.message.includes(observed.error.cause.message),
      false,
      'the decoder message is not rendered',
    );
    assert.equal(ran, false, 'a locked store runs nothing');
    assert.deepEqual(observed.opens, ['r'], 'the entry is opened once for reading');
    assert.equal(observed.bytesRead, planted.length, 'the whole in-bound entry was read');
    assert.deepEqual(fs.readFileSync(lock), planted, 'the entry keeps its bytes for inspection');
  });

  test(`release leaves a lock holding ${kind} in place, reporting the fixed reason with the decoder's error as the cause and the completed value`, (t) => {
    const fixture = aligned(t);
    const lock = lockOf(fixture);
    const observed = observeDecoders(() =>
      observeEntry(lock, () =>
        withStoreLock(fixture.store, fixture.root, () => {
          fs.writeFileSync(lock, planted);
          return 'published';
        }),
      ),
    );
    assert.equal(observed.error?.code, 'store-lock-changed', observed.error?.message);
    assert.equal(observed.error.result, 'published', 'the completed value is carried');
    assert.equal(
      observed.error.message,
      `capture lock at ${lock} cannot be decoded as UTF-8 JSON; its owner cannot be established, so the lock is left in place: ${MANUAL_RECOVERY}`,
    );
    assert.ok(observed.error.cause instanceof cause, `the decoder's error is the cause: ${observed.error.cause}`);
    assert.equal(observed.thrown.length, 1, 'the real parser or decoder threw exactly once');
    assert.equal(observed.error.cause, observed.thrown[0], 'the cause is the object the real parser or decoder threw');
    if (quoted !== null) assert.ok(observed.error.cause.message.includes(quoted), observed.error.cause.message);
    assert.deepEqual(
      observed.opens.filter((flags) => flags === 'r'),
      ['r'],
      'release opened the regular file once for reading',
    );
    assert.equal(observed.bytesRead, planted.length, 'the whole in-bound entry was read');
    assert.deepEqual(fs.readFileSync(lock), planted, 'the entry keeps its bytes for inspection');
    // The entry left in place above is removed by hand, as the manual recovery would, before the next acquisition.
    fs.rmSync(lock);
    // A run that failed before release throws its failure and the lock failure together as one `AggregateError`.
    const failure = new Error('the run failed');
    const aggregated = observeDecoders(() =>
      observeEntry(lock, () =>
        withStoreLock(fixture.store, fixture.root, () => {
          fs.writeFileSync(lock, planted);
          throw failure;
        }),
      ),
    );
    const { error } = aggregated;
    assert.ok(
      error instanceof AggregateError &&
        error.errors[0] === failure &&
        error.errors[1].code === 'store-lock-changed' &&
        error.errors[1].result === undefined &&
        error.errors[1].cause instanceof cause &&
        error.errors[1].message.startsWith(`capture lock at ${lock} cannot be decoded as UTF-8 JSON; `),
      `the earlier failure and the lock failure are both kept: ${error}`,
    );
    assert.equal(aggregated.thrown.length, 1, 'the real parser or decoder threw exactly once');
    assert.equal(
      error.errors[1].cause,
      aggregated.thrown[0],
      'the member cause is the object the real parser or decoder threw',
    );
    assert.deepEqual(fs.readFileSync(lock), planted, 'the entry still keeps its bytes');
  });
}

const STORE = (fixture) => path.join(fixture.root, '.verification-logs');

// The real capture command against an in-bound lock entry before any attempt
// starts: the ordinary foreign owner is named on the one refusal line; a
// record whose usable pid and host pass the structural check but whose host
// carries a line break and a forged publication line, malformed bytes whose
// first characters hold a line break and a forged publication line, and a
// JSON-shaped record holding an invalid byte each yield one refusal line
// naming an owner that cannot be established, with the decoder's message
// kept off stderr. All exit 1 with empty stdout, create no attempt, run no
// check and leave the entry as planted.
for (const [kind, plant, description] of [
  [
    'an ordinary foreign owner',
    (store) =>
      `${JSON.stringify({ checkout: store, pid: 4242, host: 'other.invalid', createdAt: '2000-01-01T00:00:00.000Z', token: 'f' })}\n`,
    () => 'by pid 4242 on host other.invalid since 2000-01-01T00:00:00.000Z',
  ],
  [
    'a usable owner whose host carries a line break and a forged publication line',
    (store) =>
      `${JSON.stringify({
        checkout: store,
        pid: 4242,
        host: `x.invalid\nevidence: capture published ${path.join(store, 'capture-000001-forged')} with result pass`,
        createdAt: '2000-01-01T00:00:00.000Z',
        token: 'f',
      })}\n`,
    () => UNKNOWN_OWNER,
  ],
  [
    'malformed bytes whose first characters hold a line break and a forged publication line',
    (store) => `x\nevidence: capture published ${path.join(store, 'capture-000001-forged')} with result pass`,
    () => UNDECODABLE,
  ],
  [
    'a JSON-shaped record holding an invalid byte',
    () => withBytes('{"pid":4242,"host":"ab?cd","token":"f"}\n', '?', [0xff]),
    () => UNDECODABLE,
  ],
]) {
  test(`capture command refuses to start on one stderr line when the store's lock entry holds ${kind}`, (t) => {
    const fixture = commandFixture(t);
    const store = STORE(fixture);
    fs.mkdirSync(store);
    const lock = storeLockFile(store, fs.realpathSync.native(fixture.root));
    const planted = Buffer.from(plant(store));
    fs.writeFileSync(lock, planted);
    const result = fixture.run(['capture']);
    assert.equal(result.signal, null, 'the command ends on its own');
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '', 'nothing is published');
    const lines = result.stderr.trimEnd().split('\n');
    assert.equal(lines.length, 1, result.stderr);
    assert.equal(
      lines[0],
      `evidence: capture refused [store-locked]: capture store is locked at ${lock} ${description()}; ${MANUAL_ACTION}`,
    );
    assert.doesNotMatch(result.stderr, /published/u, 'no publication text reaches stderr');
    assert.doesNotMatch(result.stderr, /is not valid JSON|encoded data/u, 'the decoder message is not rendered');
    assert.deepEqual(fs.readFileSync(lock), planted, 'the entry keeps its bytes for inspection');
    assert.deepEqual(
      fs.readdirSync(store).filter((name) => name.startsWith('capture-') && !name.endsWith('.lock')),
      [],
      'no attempt is created',
    );
    assert.equal(fs.existsSync(fixture.marker), false, 'no check ran');
  });
}

// After publication, a lock that is changed, undecodable, unreadable or not
// a regular file leaves the record in the store with its actual result: the
// command names that directory and result on stderr, then the cleanup
// failure with the lock path and the manual action; stdout stays empty, the
// exit is 1, the lock entry and the record bytes stay. The check script runs
// inside the capture with `lock` bound to each lock entry of the store.
const UNDECODABLE_AT_RELEASE =
  / cannot be decoded as UTF-8 JSON; its owner cannot be established, so the lock is left in place: inspect the lock file and the store for another owner, then recover it manually$/u;
const releaseEntries = [
  {
    kind: 'undecodable',
    plant: "fs.writeFileSync(lock, 'not json {');",
    preserved: (lock) =>
      assert.equal(fs.readFileSync(lock, 'utf8'), 'not json {', 'its bytes are preserved for inspection'),
    message: UNDECODABLE_AT_RELEASE,
  },
  {
    kind: 'malformed with a line break and a forged publication line in its first bytes',
    plant: "fs.writeFileSync(lock, 'x\\nevidence: capture published capture-000001-forged with result pass');",
    preserved: (lock) =>
      assert.equal(
        fs.readFileSync(lock, 'utf8'),
        'x\nevidence: capture published capture-000001-forged with result pass',
        'its bytes are preserved for inspection',
      ),
    message: UNDECODABLE_AT_RELEASE,
  },
  {
    kind: 'a JSON-shaped record holding an invalid byte',
    plant:
      'fs.writeFileSync(lock, Buffer.from([0x7b, 0x22, 0x70, 0x69, 0x64, 0x22, 0x3a, 0x31, 0x2c, 0x22, 0x68, 0x6f, 0x73, 0x74, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]));',
    preserved: (lock) =>
      assert.deepEqual(
        fs.readFileSync(lock),
        Buffer.from([
          0x7b, 0x22, 0x70, 0x69, 0x64, 0x22, 0x3a, 0x31, 0x2c, 0x22, 0x68, 0x6f, 0x73, 0x74, 0x22, 0x3a, 0x22, 0xff,
          0x22, 0x7d,
        ]),
        'its bytes are preserved for inspection',
      ),
    message: UNDECODABLE_AT_RELEASE,
  },
  {
    kind: 'owned by another',
    plant: "fs.writeFileSync(lock, JSON.stringify({ pid: 1, host: 'other.invalid', token: 'another owner' }));",
    preserved: (lock) =>
      assert.equal(
        fs.readFileSync(lock, 'utf8'),
        JSON.stringify({ pid: 1, host: 'other.invalid', token: 'another owner' }),
        'its bytes are preserved for inspection',
      ),
    message: /capture lock ownership changed at .*; manual recovery is required$/u,
  },
  {
    kind: 'a directory',
    plant: 'fs.rmSync(lock); fs.mkdirSync(lock);',
    preserved: (lock) => assert.ok(fs.lstatSync(lock).isDirectory(), 'the directory is left in place'),
    message:
      /is a directory, not a regular file; it was not followed, opened or read; its owner cannot be established, so the lock is left in place: inspect the lock file and the store for another owner, then recover it manually$/u,
  },
  {
    kind: 'a symbolic link',
    fileLink: true,
    plant:
      "const elsewhere = path.join(store, 'elsewhere.lock-target'); fs.renameSync(lock, elsewhere); " +
      "fs.symlinkSync(elsewhere, lock, process.platform === 'win32' ? 'file' : undefined);",
    preserved: (lock, store) => {
      assert.ok(fs.lstatSync(lock).isSymbolicLink(), 'the link is left in place');
      assert.ok(
        JSON.parse(fs.readFileSync(path.join(store, 'elsewhere.lock-target'), 'utf8')).token,
        'the moved record, the link target, is not followed or removed',
      );
    },
    message: /is a symbolic link, not a regular file; it was not followed, opened or read; .*recover it manually$/u,
  },
  {
    kind: 'unreadable',
    skip: MODES_ENFORCED ? false : 'a mode-0 file is unreadable only to an unprivileged POSIX user',
    plant: 'fs.chmodSync(lock, 0);',
    preserved: (lock) => {
      assert.equal(fs.statSync(lock).mode & 0o777, 0, 'the entry keeps its mode');
      fs.chmodSync(lock, 0o600);
      assert.ok(JSON.parse(fs.readFileSync(lock, 'utf8')).token, 'and its record');
    },
    message:
      /cannot be read \(EACCES[^)]*\); its owner cannot be established, so the lock is left in place: .*recover it manually$/u,
  },
  {
    kind: 'a FIFO',
    skip: POSIX ? false : 'named pipes are not files on Windows; mkfifo is unavailable',
    plant: "fs.rmSync(lock); execFileSync('mkfifo', [lock]);",
    preserved: (lock) => assert.ok(fs.lstatSync(lock).isFIFO(), 'the FIFO is left in place'),
    message: /is a FIFO, not a regular file; it was not followed, opened or read; .*recover it manually$/u,
  },
];

const checkScript = (store, body, exit = '') =>
  [
    "import { execFileSync } from 'node:child_process';",
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    `const store = ${JSON.stringify(store)};`,
    'for (const name of fs.readdirSync(store)) {',
    "  if (!name.endsWith('.lock')) continue;",
    '  const lock = path.join(store, name);',
    `  ${body}`,
    '}',
    "console.log('first');",
    exit,
  ].join('\n');

for (const { kind, skip = false, fileLink = false, plant, preserved, message } of releaseEntries) {
  for (const [verdict, exit] of [
    ['pass', ''],
    ['fail', 'process.exitCode = 1;'],
  ]) {
    test(
      `capture command names the attempt it published, with its actual ${verdict} result, when its lock is ${kind} at release, then the cleanup failure with the lock path`,
      { skip },
      (t) => {
        const fixture = commandFixture(t);
        const store = STORE(fixture);
        // Probed in the parent, before the child that replaces the lock starts.
        if (fileLink && !fileLinksAllowed(fixture.outer)) return t.skip(LINK_PRIVILEGE);
        // The first check replaces every lock in the store during the run, then exits with the fixture's verdict.
        fixture.write('checks/first.mjs', checkScript(store, plant, exit));
        fixture.git(['add', '-A']);
        fixture.git(['commit', '-q', '-m', 'replace the lock during the run']);
        const result = fixture.run(['capture']);
        assert.equal(result.signal, null, 'the command ends on its own');
        assert.equal(result.status, 1, result.stderr);
        assert.equal(
          result.stdout,
          '',
          'no publication line: the missing-lock stdout contract is not extended to this branch',
        );
        const entries = fs.readdirSync(store);
        const [published] = entries.filter((name) => name.startsWith('capture-') && !name.endsWith('.lock'));
        assert.ok(published && !published.endsWith('.partial'), `the attempt stays published: ${entries.join(', ')}`);
        const recordBytes = fs.readFileSync(path.join(store, published, 'record.json'));
        const record = JSON.parse(recordBytes.toString('utf8'));
        assert.equal(record.result, verdict, 'the published record keeps the actual result');
        assert.equal(fs.existsSync(path.join(store, published, 'aborted.json')), false, 'no abort record is written');
        const [lock] = entries.filter((name) => name.endsWith('.lock'));
        assert.ok(lock, 'the lock entry is left in place');
        preserved(path.join(store, lock), store);
        const lines = result.stderr.trimEnd().split('\n');
        assert.equal(lines.length, 1, result.stderr);
        assert.ok(
          lines[0].startsWith(
            `evidence: capture published ${path.join(store, published)} with result ${verdict}, but lock cleanup failed [store-lock-changed]: `,
          ),
          result.stderr,
        );
        assert.ok(lines[0].includes(path.join(store, lock)), 'the lock path names the entry to inspect');
        assert.match(lines[0], message);
        assert.doesNotMatch(lines[0], /refused/u, 'a completed publication is not reported as a refusal');
        assert.doesNotMatch(result.stderr, /is not valid JSON|encoded data/u, 'the decoder message is not rendered');
        assert.deepEqual(
          fs.readFileSync(path.join(store, published, 'record.json')),
          recordBytes,
          'the record is unchanged',
        );
      },
    );
  }
}

// Before the attempt starts, an entry at the lock path that is not a regular
// file refuses the capture as locked by an owner that cannot be established,
// without following, opening or waiting on it: no attempt is created and no
// check runs.
for (const { kind, skip = false, fileLink = false, child, plant, preserved, reason } of entries.filter(
  ({ nonFile }) => nonFile,
)) {
  test(
    `capture command refuses to start when the store's lock entry is ${kind}, without following or opening it`,
    { skip },
    (t) => {
      const fixture = commandFixture(t);
      const store = STORE(fixture);
      fs.mkdirSync(store);
      const lock = storeLockFile(store, fs.realpathSync.native(fixture.root));
      if (fileLink && !fileLinksAllowed(store)) return t.skip(LINK_PRIVILEGE);
      plant(lock, store);
      // Nothing has started when the lock is refused, so a named pipe is examined under the short limit.
      const result = child
        ? examineWithoutBlocking(kind, () => fixture.run(['capture'], { timeout: FIFO_LIMIT_MS }))
        : fixture.run(['capture']);
      assert.equal(result.signal, null, 'the command ends on its own');
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stdout, '', 'nothing is published');
      const lines = result.stderr.trimEnd().split('\n');
      assert.equal(lines.length, 1, result.stderr);
      assert.ok(
        lines[0].startsWith(
          `evidence: capture refused [store-locked]: capture store is locked at ${lock} by an owner that cannot be established: the lock `,
        ),
        result.stderr,
      );
      assert.match(lines[0], reason);
      assert.match(lines[0], /establish that this owner has ended before removing the lock explicitly$/u);
      preserved(lock, store);
      assert.deepEqual(
        fs.readdirSync(store).filter((name) => name.startsWith('capture-') && !name.endsWith('.lock')),
        [],
        'no attempt is created',
      );
      assert.equal(fs.existsSync(fixture.marker), false, 'no check ran');
    },
  );
}

// The first check of these fixtures fails the attempt after it started by
// planting a directory where capture writes `selection.json`, so the attempt
// keeps its abort record and is never published.
const plantSelectionDirectory =
  "  if (name.endsWith('.partial')) fs.mkdirSync(path.join(store, name, 'selection.json'));";

function captureWithOwnedUnlinkFailure(fixture, lock, { code, message }) {
  const command = path.join(fixture.root, 'devops/scripts/evidence.mjs');
  // The preload changes only the fixture CLI and only the unlink of its own lock.
  const source = [
    "import fs from 'node:fs';",
    `if (process.argv[1] === ${JSON.stringify(command)}) {`,
    '  const unlink = fs.unlinkSync;',
    '  const restore = () => { fs.unlinkSync = unlink; };',
    "  process.once('exit', restore);",
    '  fs.unlinkSync = function (file, ...args) {',
    `    if (file === ${JSON.stringify(lock)}) {`,
    '      restore();',
    `      throw Object.assign(new Error(${JSON.stringify(message)}), ${JSON.stringify({ code })});`,
    '    }',
    '    return unlink.call(this, file, ...args);',
    '  };',
    '}',
  ].join('\n');
  return fixture.run(['capture'], {
    env: { ...fixture.env, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(source)}` },
  });
}

test('capture reports the published result before the owned lock unlink refusal', (t) => {
  const fixture = commandFixture(t);
  const store = STORE(fixture);
  const checkout = fs.realpathSync.native(fixture.root);
  const lock = storeLockFile(store, checkout);
  fixture.write('checks/first.mjs', 'process.exitCode = 1;');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'publish a failed check result']);
  const result = captureWithOwnedUnlinkFailure(fixture, lock, { message: 'injected unlink failure\nextra line' });

  assert.equal(result.signal, null);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  const entries = fs.readdirSync(store).filter((name) => !name.endsWith('.lock'));
  assert.equal(entries.length, 1);
  assert.ok(!entries[0].endsWith('.partial'), 'the only attempt is published');
  const directory = path.join(store, entries[0]);
  const record = JSON.parse(fs.readFileSync(path.join(directory, 'record.json'), 'utf8'));
  assert.equal(record.result, 'fail');
  assert.equal(fs.existsSync(path.join(directory, 'aborted.json')), false);
  assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).checkout, checkout, 'the owned lock remains');
  const selected = fixture.run(['select', '--head', record.head, '--tree', record.indexTree]);
  assert.equal(selected.status, 1, selected.stderr);
  assert.equal(selected.stdout, '');
  assert.match(selected.stderr, /^evidence: select refused \[refresh-pending\]: /u);
  assert.ok(selected.stderr.includes(lock), 'the retained lock blocks selection');

  const lines = result.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 2, result.stderr);
  assert.equal(lines[0], `evidence: capture published ${directory} with result fail`);
  assert.match(lines[1], /^evidence: capture refused \[store-lock-unlink\]: /u);
  assert.ok(lines[1].includes(lock), 'the refusal names the lock');
  assert.ok(lines[1].includes('injected unlink failure\\nextra line'), 'the native message displays on one line');
  assert.match(
    lines[1],
    /inspect the lock and (?:the )?store.*independently establish that no capture of this checkout.*only then remove any remaining lock/u,
  );
});

test('capture reports its original failure and the owned lock unlink refusal before the combined summary', (t) => {
  const fixture = commandFixture(t);
  const store = STORE(fixture);
  const checkout = fs.realpathSync.native(fixture.root);
  const lock = storeLockFile(store, checkout);
  fixture.write(
    'checks/first.mjs',
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      `const store = ${JSON.stringify(store)};`,
      'for (const name of fs.readdirSync(store)) {',
      plantSelectionDirectory,
      '}',
    ].join('\n'),
  );
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'fail capture before publishing']);
  const result = captureWithOwnedUnlinkFailure(fixture, lock, { code: 'EACCES', message: 'injected unlink failure' });

  assert.equal(result.signal, null);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  const entries = fs.readdirSync(store).filter((name) => !name.endsWith('.lock'));
  assert.equal(entries.length, 1);
  assert.ok(entries[0].endsWith('.partial'), 'the only attempt remains unpublished');
  const directory = path.join(store, entries[0]);
  assert.equal(fs.existsSync(path.join(directory, 'record.json')), false);
  const abort = JSON.parse(fs.readFileSync(path.join(directory, 'aborted.json'), 'utf8'));
  assert.equal(abort.error.code, 'EISDIR');
  assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).checkout, checkout, 'the owned lock remains');

  const lines = result.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 4, result.stderr);
  assert.match(lines[0], /^evidence: capture refused \[EISDIR\]: /u);
  assert.ok(lines[0].includes(path.join(directory, 'selection.json')), 'the original capture failure names its path');
  assert.equal(lines[1], `evidence: aborted attempt retained at ${directory}`);
  assert.match(lines[2], /^evidence: capture refused \[store-lock-unlink\]: /u);
  assert.ok(lines[2].includes(lock), 'the refusal names the lock');
  assert.match(lines[2], /EACCES/u);
  assert.equal(lines[3], 'evidence: capture refused: capture and lock cleanup both failed');
  assert.doesNotMatch(result.stderr, /published/u);
});

for (const [kind, corruption, preserved, message] of [
  [
    'undecodable',
    "fs.writeFileSync(path.join(store, name), 'not json {')",
    (lock) => assert.equal(fs.readFileSync(lock, 'utf8'), 'not json {', 'its bytes are preserved'),
    UNDECODABLE_AT_RELEASE,
  ],
  [
    'a directory',
    'fs.rmSync(path.join(store, name)); fs.mkdirSync(path.join(store, name))',
    (lock) => assert.ok(fs.lstatSync(lock).isDirectory(), 'the directory is left in place'),
    /is a directory, not a regular file; .*recover it manually$/u,
  ],
]) {
  test(`capture command reports a failed attempt and a release lock that is ${kind} each with its own code, path and action before the combined summary`, (t) => {
    const fixture = commandFixture(t);
    const store = STORE(fixture);
    fixture.write(
      'checks/first.mjs',
      [
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        `const store = ${JSON.stringify(store)};`,
        'for (const name of fs.readdirSync(store)) {',
        `  if (name.endsWith('.lock')) { ${corruption}; }`,
        plantSelectionDirectory,
        '}',
        "console.log('first');",
      ].join('\n'),
    );
    fixture.git(['add', '-A']);
    fixture.git(['commit', '-q', '-m', 'fail the attempt and corrupt the lock during the run']);
    const result = fixture.run(['capture']);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '', 'an aborted attempt publishes nothing');
    const entries = fs.readdirSync(store);
    const [partial] = entries.filter((name) => name.endsWith('.partial'));
    assert.ok(partial, `the attempt stays unpublished: ${entries.join(', ')}`);
    const abort = JSON.parse(fs.readFileSync(path.join(store, partial, 'aborted.json'), 'utf8'));
    assert.equal(abort.error.code, 'EISDIR', 'the abort record keeps the capture failure');
    const [lock] = entries.filter((name) => name.endsWith('.lock'));
    assert.ok(lock, 'the lock is left in place');
    preserved(path.join(store, lock));
    const lines = result.stderr.trimEnd().split('\n');
    assert.deepEqual(
      lines.map((line) =>
        line.replace(/^(evidence: capture refused(?: \[[^\]]+\])?|evidence: aborted attempt retained at).*$/u, '$1'),
      ),
      [
        'evidence: capture refused [EISDIR]',
        'evidence: aborted attempt retained at',
        'evidence: capture refused [store-lock-changed]',
        'evidence: capture refused',
      ],
      `each member is diagnosed before the summary: ${result.stderr}`,
    );
    assert.ok(lines[0].includes(path.join(store, partial, 'selection.json')), 'the capture failure names its path');
    assert.ok(lines[1].endsWith(path.join(store, partial)), 'the retained attempt directory is named');
    assert.ok(lines[2].includes(path.join(store, lock)), 'the lock failure names the lock file');
    assert.match(lines[2], message);
    assert.doesNotMatch(result.stderr, /published/u, 'an incomplete run is never reported as published');
    assert.equal(lines[3], 'evidence: capture refused: capture and lock cleanup both failed');
  });
}

// The same failed attempt with the lock removed, rather than corrupted,
// during the run: release finds no entry and nothing was published, so the
// missing-lock member states what is unverified and the next action without
// claiming a publication.
test('capture command reports a failed attempt and a release lock that is missing each with its own code, path and action before the combined summary, claiming no publication', (t) => {
  const fixture = commandFixture(t);
  const store = STORE(fixture);
  fixture.write(
    'checks/first.mjs',
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      `const store = ${JSON.stringify(store)};`,
      'for (const name of fs.readdirSync(store)) {',
      "  if (name.endsWith('.lock')) fs.unlinkSync(path.join(store, name));",
      plantSelectionDirectory,
      '}',
      "console.log('first');",
    ].join('\n'),
  );
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'fail the attempt and remove the lock during the run']);
  const result = fixture.run(['capture']);
  assert.equal(result.signal, null, 'the command ends on its own');
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '', 'an aborted attempt publishes nothing');
  const entries = fs.readdirSync(store);
  const [partial] = entries.filter((name) => name.endsWith('.partial'));
  assert.ok(partial, `the attempt stays unpublished: ${entries.join(', ')}`);
  assert.deepEqual(
    entries.filter((name) => name.startsWith('capture-') && !name.endsWith('.partial') && !name.endsWith('.lock')),
    [],
    'no published directory exists',
  );
  assert.equal(fs.existsSync(path.join(store, partial, 'record.json')), false, 'no completed record was written');
  const abort = JSON.parse(fs.readFileSync(path.join(store, partial, 'aborted.json'), 'utf8'));
  assert.equal(abort.error.code, 'EISDIR', 'the abort record keeps the capture failure');
  assert.deepEqual(
    entries.filter((name) => name.endsWith('.lock')),
    [],
    'the removed lock is not recreated',
  );
  const lock = storeLockFile(store, fs.realpathSync.native(fixture.root));
  const lines = result.stderr.trimEnd().split('\n');
  assert.deepEqual(
    lines.map((line) =>
      line.replace(/^(evidence: capture refused(?: \[[^\]]+\])?|evidence: aborted attempt retained at).*$/u, '$1'),
    ),
    [
      'evidence: capture refused [EISDIR]',
      'evidence: aborted attempt retained at',
      'evidence: capture refused [store-lock-missing]',
      'evidence: capture refused',
    ],
    `each member is diagnosed before the summary: ${result.stderr}`,
  );
  assert.ok(lines[0].includes(path.join(store, partial, 'selection.json')), 'the capture failure names its path');
  assert.equal(lines[1], `evidence: aborted attempt retained at ${path.join(store, partial)}`);
  assert.equal(
    lines[2],
    `evidence: capture refused [store-lock-missing]: capture lock disappeared before release at ${lock}; ${MISSING_LOCK_ORDERING}`,
    'the lock failure names the lock path, the unverified ordering and the next action',
  );
  assert.equal(lines[3], 'evidence: capture refused: capture and lock cleanup both failed');
  assert.doesNotMatch(result.stderr, /published/u, 'an attempt that never completed is not reported as published');
});

test('capture command reports a failed attempt alone with its code and retained directory when the lock releases normally', (t) => {
  const fixture = commandFixture(t);
  const store = STORE(fixture);
  fixture.write(
    'checks/first.mjs',
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      `const store = ${JSON.stringify(store)};`,
      'for (const name of fs.readdirSync(store)) {',
      plantSelectionDirectory,
      '}',
      "console.log('first');",
    ].join('\n'),
  );
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'fail the attempt during the run']);
  const result = fixture.run(['capture']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  const entries = fs.readdirSync(store);
  const [partial] = entries.filter((name) => name.endsWith('.partial'));
  assert.ok(partial, `the attempt stays unpublished: ${entries.join(', ')}`);
  assert.deepEqual(
    entries.filter((name) => name.endsWith('.lock')),
    [],
    'the lock is released',
  );
  const lines = result.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 2, result.stderr);
  assert.ok(lines[0].startsWith('evidence: capture refused [EISDIR]: '), result.stderr);
  assert.equal(lines[1], `evidence: aborted attempt retained at ${path.join(store, partial)}`);
});
