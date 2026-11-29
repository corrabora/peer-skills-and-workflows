import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { artifactDigest } from './artifacts.mjs';
import { captureEvidence } from './capture.mjs';
import { METADATA_FILE_LIMIT, serializeMetadata } from './metadata-files.mjs';
import { createStoreLock, storeLockFile } from './store-lock.mjs';
import { INVALID_UTF8, paddedTo, withBytes } from './test-bytes.mjs';
import { FORGED_LINE, holdsLineUnsafe } from './test-display.mjs';
import {
  MODES_ENFORCED,
  commandFixture,
  committedRepository,
  expectedIdentity,
  repository,
  withMode,
} from './test-support.mjs';

function retainedReason(directory, text) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory() && retainedReason(file, text)) return true;
    if (entry.isFile() && fs.readFileSync(file, 'utf8').includes(text)) return true;
  }
  return false;
}

test('select names the passing capture with a receipt, then refuses it once a newer capture of the same candidate failed', async (t) => {
  const fixture = committedRepository(t);
  // The same registry, so the same selection, passes or fails by a verdict file outside the checkout.
  const verdict = path.join(fixture.outer, 'verdict');
  const registry = [
    {
      name: 'verdict',
      command: process.execPath,
      args: [
        '-e',
        `process.exitCode = require('node:fs').readFileSync(${JSON.stringify(verdict)}, 'utf8') === 'pass' ? 0 : 1`,
      ],
      cwd: fixture.root,
    },
  ];
  const store = path.join(fixture.outer, 'captures');
  const capture = () => captureEvidence({ root: fixture.root, registry, out: store, env: fixture.env });
  fs.writeFileSync(verdict, 'pass');
  const passed = capture();
  const expected = {
    head: passed.record.head,
    tree: passed.record.indexTree,
    selectionDigest: passed.record.selectionDigest,
  };

  const selection = await import('./select.mjs').catch((error) => ({ loadError: error }));
  assert.equal(typeof selection.selectEvidence, 'function', `select.mjs: ${selection.loadError?.message}`);
  const chosen = selection.selectEvidence({ store, ...expected });
  assert.equal(fs.realpathSync.native(chosen.directory), fs.realpathSync.native(passed.directory));
  const recordBytes = fs.readFileSync(path.join(passed.directory, 'record.json'));
  assert.equal(chosen.receipt.record, `sha256:${createHash('sha256').update(recordBytes).digest('hex')}`);
  assert.deepEqual(
    { head: chosen.receipt.head, tree: chosen.receipt.tree, selectionDigest: chosen.receipt.selectionDigest },
    expected,
  );

  assert.deepEqual(Object.keys(chosen.receipt).sort(), [
    'checkout',
    'head',
    'record',
    'schema',
    'selectedAt',
    'selectionDigest',
    'sequence',
    'tree',
    'version',
  ]);
  assert.equal(chosen.receipt.schema, 'verification-selection');
  assert.equal(chosen.receipt.version, 1);
  assert.equal(chosen.receipt.checkout, passed.record.checkout);
  assert.equal(chosen.receipt.sequence, passed.record.sequence);
  assert.equal(new Date(chosen.receipt.selectedAt).toISOString(), chosen.receipt.selectedAt);

  fs.writeFileSync(verdict, 'fail');
  assert.equal(capture().record.result, 'fail', 'fixture must produce a newer failing capture');
  assert.throws(
    () => selection.selectEvidence({ store, ...expected }),
    (error) => error.code === 'latest-not-pass',
    'a newer failure supersedes the older pass rather than falling back to it',
  );
});

test('live selection refuses a failing refresh published after the first history listing', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const verdict = path.join(fixture.outer, 'verdict');
  const registry = [
    {
      name: 'verdict',
      command: process.execPath,
      args: ['-e', `process.exitCode = Number(require('node:fs').readFileSync(${JSON.stringify(verdict)}, 'utf8'))`],
      cwd: fixture.root,
    },
  ];
  const capture = () => captureEvidence({ root: fixture.root, registry, out: store, env: fixture.env });
  fs.writeFileSync(verdict, '0');
  const passed = capture();
  fs.writeFileSync(verdict, '1');
  const failed = capture();
  assert.equal(passed.record.result, 'pass');
  assert.equal(failed.record.result, 'fail');
  assert.equal(passed.record.selectionDigest, failed.record.selectionDigest);

  // Stage publication outside the store while the checkout's capture lock is held.
  const pending = path.join(fixture.outer, 'ready-to-publish');
  const lock = storeLockFile(store, fixture.root);
  fs.renameSync(failed.directory, pending);
  createStoreLock(lock, { checkout: fixture.root, host: 'fixture', pid: process.pid, token: 'fixture-owner' });
  const { selectEvidence } = await import('./select.mjs');
  const original = fs.readdirSync;
  let published = false;
  const listing = t.mock.method(fs, 'readdirSync', (target, options) => {
    const entries = original(target, options);
    if (!published && target === store && options?.withFileTypes) {
      fs.renameSync(pending, failed.directory);
      fs.unlinkSync(lock);
      published = true;
    }
    return entries;
  });
  try {
    assert.throws(() => selectEvidence(expectedIdentity(passed.record, { store })), { code: 'latest-not-pass' });
    assert.ok(published, 'the refresh was published and unlocked after the first history listing');
  } finally {
    listing.mock.restore();
  }
});

test('live selection blocks an older pass while the same candidate is being refreshed', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const request = path.join(fixture.outer, 'selection request.json');
  const source = [
    `const fs = await import('node:fs');`,
    `const { selectEvidence } = await import(${JSON.stringify(new URL('./select.mjs', import.meta.url).href)});`,
    `if (fs.existsSync(${JSON.stringify(request)})) {`,
    `  const expected = JSON.parse(fs.readFileSync(${JSON.stringify(request)}, 'utf8'));`,
    '  try {',
    `    selectEvidence({ store: ${JSON.stringify(store)}, ...expected });`,
    "    console.log('refresh selection: old-pass');",
    '  } catch (error) {',
    '    console.log(`refresh selection: ${error.code}`);',
    '  }',
    '}',
  ].join('\n');
  const registry = [
    { name: 'during', command: process.execPath, args: ['--input-type=module', '-e', source], cwd: fixture.root },
  ];
  const initial = captureEvidence({ root: fixture.root, registry, out: store, env: fixture.env });
  fs.writeFileSync(
    request,
    JSON.stringify({
      head: initial.record.head,
      tree: initial.record.indexTree,
      selectionDigest: initial.record.selectionDigest,
    }),
  );
  const refreshed = captureEvidence({ root: fixture.root, registry, out: store, env: fixture.env });
  assert.equal(refreshed.record.result, 'pass');
  const output = fs.readFileSync(path.join(refreshed.directory, 'logs/during.stdout.log'), 'utf8');
  assert.match(output, /^refresh selection: refresh-pending$/mu, output);
});

test('an incomplete capture blocks fallback even after its lock is gone', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const first = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const later = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  // Model a lost completion marker, with the attempted refresh's output still present.
  fs.unlinkSync(path.join(later.directory, 'record.json'));
  const { selectEvidence } = await import('./select.mjs');
  assert.throws(
    () =>
      selectEvidence({
        store,
        head: first.record.head,
        tree: first.record.indexTree,
        selectionDigest: first.record.selectionDigest,
      }),
    (error) =>
      error.code === 'refresh-pending' &&
      error.message ===
        `the latest matching capture has not completed: ${later.directory}; wait for that capture to end; once ` +
          'you have confirmed nothing is still writing it, keep it as failure evidence and capture again, or move ' +
          'it out of the store',
    'incomplete output cannot disappear from live-store freshness checks, and the refusal names the next step',
  );
});

test('capture writes a partial attempt and publishes it by moving to a new completed directory', (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const observation = path.join(fixture.outer, 'publication observation.json');
  const script = [
    "const fs = require('node:fs'); const path = require('node:path');",
    `const store = ${JSON.stringify(store)};`,
    'const partials = fs.readdirSync(store, { withFileTypes: true })',
    "  .filter((entry) => entry.isDirectory() && !fs.existsSync(path.join(store, entry.name, 'record.json')))",
    '  .map((entry) => entry.name);',
    `fs.writeFileSync(${JSON.stringify(observation)}, JSON.stringify(partials));`,
  ].join('\n');
  const captured = captureEvidence({
    root: fixture.root,
    registry: [{ name: 'observe', command: process.execPath, args: ['-e', script], cwd: fixture.root }],
    out: store,
    env: fixture.env,
  });
  assert.equal(captured.record.result, 'pass');
  const partials = JSON.parse(fs.readFileSync(observation, 'utf8'));
  assert.equal(partials.length, 1);
  assert.ok(partials[0].endsWith('.partial'), `active attempt is marked partial: ${partials[0]}`);
  assert.equal(path.basename(captured.directory).endsWith('.partial'), false);
  assert.equal(
    fs.existsSync(path.join(store, partials[0])),
    false,
    'publication moves the partial, leaving no active path',
  );
  assert.equal(fs.existsSync(path.join(captured.directory, 'record.json')), true);
});

test('a capture that fails after starting is retained as aborted, and selection reports it instead of a pending refresh or an older pass', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const trigger = path.join(fixture.outer, 'plant a link');
  // When triggered, the check plants a link in its own unpublished attempt,
  // which the artifact manifest refuses, so the capture fails after starting.
  const script = [
    "const fs = require('node:fs'); const path = require('node:path');",
    `if (fs.existsSync(${JSON.stringify(trigger)})) {`,
    `  const store = ${JSON.stringify(store)};`,
    "  const attempt = fs.readdirSync(store).find((name) => name.endsWith('.partial'));",
    `  fs.symlinkSync(${JSON.stringify(fixture.outer)}, path.join(store, attempt, 'planted link'), process.platform === 'win32' ? 'junction' : 'dir');`,
    '}',
  ].join('\n');
  const registry = [{ name: 'plant', command: process.execPath, args: ['-e', script], cwd: fixture.root }];
  const capture = () => captureEvidence({ root: fixture.root, registry, out: store, env: fixture.env });
  const passed = capture();
  fs.writeFileSync(trigger, '');
  assert.throws(capture, (error) => error.code === 'artifact-type', 'the induced failure propagates');
  const { selectEvidence } = await import('./select.mjs');
  assert.throws(
    () =>
      selectEvidence({
        store,
        head: passed.record.head,
        tree: passed.record.indexTree,
        selectionDigest: passed.record.selectionDigest,
      }),
    (error) => error.code === 'latest-aborted',
    'the aborted attempt supersedes the older pass and is not reported as still running',
  );
  assert.ok(retainedReason(store, 'artifact-type'), 'the aborted attempt keeps a record of why it failed');
  // The store remains usable: the lock was released and a later capture succeeds.
  fs.rmSync(trigger);
  assert.equal(capture().record.result, 'pass');
});

// A newer attempt whose candidate cannot be established might be the refresh
// of the expected candidate, so it blocks an older pass rather than being
// treated as unrelated, and a linked attempt entry is never followed or hidden.
// Each refuses with its own documented code.
for (const [kind, code] of [
  ['incomplete without candidate', 'refresh-pending'],
  ['complete without candidate', 'store-record-order'],
  ['linked attempt', 'store-record-type'],
]) {
  test(`selection refuses an older pass when the store holds a ${kind}`, async (t) => {
    const fixture = committedRepository(t);
    const store = path.join(fixture.outer, 'captures');
    const passed = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
    const { checkout, sequence } = passed.record;
    if (kind === 'incomplete without candidate') {
      const attempt = path.join(store, `capture-${String(sequence + 1).padStart(6, '0')}-unreadable.partial`);
      fs.mkdirSync(attempt);
      fs.writeFileSync(
        path.join(attempt, 'attempt.json'),
        JSON.stringify({ schema: 'verification-attempt', version: 1, checkout, sequence: sequence + 1 }),
      );
    } else if (kind === 'complete without candidate') {
      const later = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
      const file = path.join(later.directory, 'record.json');
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      delete record.head;
      fs.writeFileSync(file, JSON.stringify(record));
    } else {
      const elsewhere = path.join(fixture.outer, 'attempt elsewhere');
      fs.cpSync(passed.directory, elsewhere, { recursive: true });
      fs.symlinkSync(
        elsewhere,
        path.join(store, `capture-${String(sequence + 1).padStart(6, '0')}-linked`),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    }
    const { selectEvidence } = await import('./select.mjs');
    let selected;
    let refusal;
    try {
      selected = selectEvidence({
        store,
        head: passed.record.head,
        tree: passed.record.indexTree,
        selectionDigest: passed.record.selectionDigest,
      });
    } catch (error) {
      refusal = error;
    }
    assert.equal(selected, undefined, `the older pass is not selected: ${selected?.directory}`);
    assert.equal(refusal?.code, code, `the documented refusal code: ${refusal?.message}`);
  });
}

// A damaged or foreign completed entry blocks capture and select alike, so
// each refusal names the next step rather than leaving the store unexplained.
const STORE_RECORD_NEXT_STEP =
  'inspect the entry, then move it out of the store or capture into another --out; ' +
  'capture and select refuse this store until then';

for (const [code, damage] of [
  [
    'store-record-unreadable',
    ({ directory }) => fs.writeFileSync(path.join(directory, 'record.json'), 'not a json value'),
  ],
  [
    'store-record-too-large',
    ({ directory }) => fs.writeFileSync(path.join(directory, 'record.json'), ' '.repeat(METADATA_FILE_LIMIT + 1)),
  ],
  [
    'store-record-order',
    ({ directory }) => {
      const file = path.join(directory, 'record.json');
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      delete record.head;
      fs.writeFileSync(file, JSON.stringify(record));
    },
  ],
  [
    'store-record-type',
    // The newest capture is replaced by a link to its moved copy.
    ({ directory, outside }) => {
      const target = path.join(outside, 'link target');
      fs.renameSync(directory, target);
      fs.symlinkSync(target, directory, process.platform === 'win32' ? 'junction' : 'dir');
    },
  ],
]) {
  test(`${code} names the next step, and refuses capture as well as select`, async (t) => {
    const fixture = committedRepository(t);
    const store = path.join(fixture.outer, 'captures');
    const older = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
    const { directory, record } = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
    const outside = path.join(fixture.outer, 'moved out');
    fs.mkdirSync(outside);
    damage({ directory, outside });
    const { selectEvidence } = await import('./select.mjs');
    const expected = expectedIdentity(record, { store });
    const refused = (error) => error.code === code && error.message.endsWith(`; ${STORE_RECORD_NEXT_STEP}`);
    assert.throws(() => selectEvidence(expected), refused, 'select names the next step');
    assert.throws(
      () => captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env }),
      refused,
      'capture refuses the same store with the same next step',
    );
    // The next step works: with the entry out of the store, the older record
    // is selectable again and a capture publishes.
    fs.renameSync(directory, path.join(outside, 'moved entry'));
    assert.equal(selectEvidence(expected).directory, older.directory, 'select returns the older record');
    const published = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
    assert.equal(published.record.sequence, 2, 'capture publishes after the older record');
    assert.equal(selectEvidence(expected).directory, published.directory, 'select returns the new capture');
  });
}

// Two matching completed records with one sequence number leave their order
// unknown. Only select needs that order: capture numbers after both, so the
// refusal names both entries and its own way out, and capturing again clears it.
test('select refuses matching captures with duplicate sequence numbers as store-record-order, naming both entries, and capture again clears it', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const capture = () => captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const first = capture();
  const { directory, record } = capture();
  const file = path.join(directory, 'record.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), sequence: 1 }));
  const { selectEvidence } = await import('./select.mjs');
  const expected = expectedIdentity(record, { store });
  assert.throws(
    () => selectEvidence(expected),
    (error) =>
      error.code === 'store-record-order' &&
      error.message ===
        `matching captures have duplicate sequence numbers: ${first.directory} and ${directory}; ` +
          'inspect the named entries, then move one out of the store, or capture again, which numbers after ' +
          'both; select refuses until then, and capture is not blocked',
  );
  const again = capture();
  assert.equal(again.record.sequence, 2, 'capture is not blocked and numbers after the shared sequence');
  assert.equal(selectEvidence(expected).directory, again.directory, 'the new capture clears the refusal');
});

// A published directory that cannot be searched hides its own files, so its
// identity cannot be read. It is a completed entry the store cannot use, like
// one whose record is unreadable: both commands refuse it, naming the entry
// and the read failure, instead of calling it incomplete and letting capture
// number a second attempt over it. Once it is readable again, no sequence is
// shared.
test(
  'a published capture whose directory cannot be searched refuses capture and select as store-record-unreadable, and no sequence is reused after repair',
  { skip: MODES_ENFORCED ? false : 'a mode-0 directory blocks only an unprivileged POSIX user' },
  async (t) => {
    const fixture = committedRepository(t);
    const store = path.join(fixture.outer, 'captures');
    const { directory, record } = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
    const { selectEvidence } = await import('./select.mjs');
    const { captureAttempts } = await import('./store-history.mjs');
    const expected = expectedIdentity(record);
    const refused = (error) =>
      error.code === 'store-record-unreadable' &&
      error.message.startsWith(`unidentified capture entry, whose identity cannot be read: ${directory} (EACCES`) &&
      error.message.endsWith(`; ${STORE_RECORD_NEXT_STEP}`);
    withMode(directory, 0o000, () => {
      assert.throws(() => selectEvidence({ store, ...expected }), refused, 'select refuses the entry');
      assert.throws(
        () => captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env }),
        refused,
        'capture refuses the entry instead of numbering over it',
      );
    });
    assert.deepEqual(
      fs.readdirSync(store).filter((name) => name.startsWith('capture-0')),
      [path.basename(directory)],
      'the refused capture added no attempt',
    );
    assert.equal(selectEvidence({ store, ...expected }).receipt.sequence, 1, 'the repaired entry is selected');
    const second = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
    assert.equal(second.record.sequence, 2, 'the next capture takes the following sequence');
    const sequences = captureAttempts(store).map(({ identity }) => identity.sequence);
    assert.deepEqual(sequences.sort(), [1, 2], 'no sequence is shared');
  },
);

// A published directory whose record decodes to a falsy value is read as an
// incomplete attempt identified by its attempt file. With no attempt file it
// has no identity at all, so both commands refuse it like any other published
// entry whose identity cannot be read, rather than letting capture number a
// second attempt over it; moving it out is the next step that restores the
// older record.
test('a published capture with a falsy record and no attempt file refuses capture and select as store-record-unreadable, and moving it out restores the older record', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const capture = () => captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const older = capture();
  const { directory, record } = capture();
  fs.writeFileSync(path.join(directory, 'record.json'), 'null');
  fs.rmSync(path.join(directory, 'attempt.json'));
  const { selectEvidence } = await import('./select.mjs');
  const expected = expectedIdentity(record, { store });
  const refused = (error) =>
    error.code === 'store-record-unreadable' &&
    error.message ===
      `unidentified capture entry, whose identity cannot be read: ${directory} (attempt.json is absent); ${STORE_RECORD_NEXT_STEP}`;
  assert.throws(() => selectEvidence(expected), refused, 'select refuses the entry and names the next step');
  assert.throws(capture, refused, 'capture refuses the entry instead of numbering over it');
  assert.deepEqual(
    fs
      .readdirSync(store)
      .filter((name) => name.startsWith('capture-0'))
      .sort(),
    [path.basename(older.directory), path.basename(directory)].sort(),
    'the refused capture added no attempt',
  );
  const outside = path.join(fixture.outer, 'moved out');
  fs.mkdirSync(outside);
  fs.renameSync(directory, path.join(outside, 'moved entry'));
  assert.equal(selectEvidence(expected).directory, older.directory, 'select returns the older record');
});

// The history lists the store once and then reads each entry. An entry moved
// out in between leaves nothing readable because it has left the store, so it
// is absent from the history, as a listing taken afterward would show, and
// neither capture's sequencing nor select refuses because of it.
test('a published capture moved out of the store between listing and reading is absent from the history, so capture sequencing and select proceed', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const capture = () => captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const older = capture();
  const { directory, record } = capture();
  const moved = path.join(fixture.outer, 'moved entry');
  const { selectEvidence } = await import('./select.mjs');
  const { nextCaptureSequence } = await import('./store-history.mjs');
  const expected = expectedIdentity(record, { store });
  // The history's listing of the store is returned as taken, and the newer
  // entry is moved out before any of its files is read.
  const list = fs.readdirSync;
  const moveOutAfterListing = () =>
    t.mock.method(fs, 'readdirSync', (target, options) => {
      const entries = list(target, options);
      if (target === store && options?.withFileTypes && fs.existsSync(directory)) fs.renameSync(directory, moved);
      return entries;
    });
  moveOutAfterListing();
  assert.equal(nextCaptureSequence(store, record.checkout), 2, 'capture numbers after the attempts still in the store');
  t.mock.restoreAll();
  fs.renameSync(moved, directory);
  moveOutAfterListing();
  assert.equal(selectEvidence(expected).directory, older.directory, 'select returns the record still in the store');
  t.mock.restoreAll();
  assert.ok(!fs.existsSync(directory), 'the entry was moved out during the reading');
});

// A file that vanishes between the type check and the open is absent, as its
// entry is when the entry itself has left the store: the history is read as a
// listing taken afterward would show it. Each site reads a different file, and
// the entry leaves just before that file is opened.
for (const site of ['record.json', 'attempt.json', 'aborted.json']) {
  test(`a published capture that leaves the store as its ${site} is opened is absent from the history, so capture sequencing and select proceed`, async (t) => {
    const fixture = committedRepository(t);
    const store = path.join(fixture.outer, 'captures');
    const capture = () => captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
    const older = capture();
    const { directory, record } = capture();
    // Only the file the site reads is left to find: no record for the
    // attempt file to be read, and a stored abort for the abort file.
    if (site === 'attempt.json') fs.rmSync(path.join(directory, 'record.json'));
    if (site === 'aborted.json') fs.writeFileSync(path.join(directory, site), serializeMetadata({}));
    const moved = path.join(fixture.outer, 'moved entry');
    const { selectEvidence } = await import('./select.mjs');
    const { nextCaptureSequence } = await import('./store-history.mjs');
    const expected = expectedIdentity(record, { store });
    const open = fs.openSync;
    const leaveAtOpen = () =>
      t.mock.method(fs, 'openSync', (file, ...rest) => {
        if (file === path.join(directory, site) && fs.existsSync(directory)) fs.renameSync(directory, moved);
        return open(file, ...rest);
      });
    leaveAtOpen();
    assert.equal(
      nextCaptureSequence(store, record.checkout),
      2,
      'capture numbers after the attempts still in the store',
    );
    t.mock.restoreAll();
    assert.ok(!fs.existsSync(directory), `the entry left the store as ${site} was opened`);
    fs.renameSync(moved, directory);
    leaveAtOpen();
    assert.equal(selectEvidence(expected).directory, older.directory, 'select returns the record still in the store');
    t.mock.restoreAll();
    assert.ok(!fs.existsSync(directory), `the entry left the store as ${site} was opened`);
  });
}

// An abort record that reads but states no valid abort leaves its published
// entry unidentified, with no read failure to name. Such an entry that has
// left the store since is absent, as one whose files were all absent is; one
// still in the store is refused.
test('a published capture with a readable but invalid aborted.json is refused while it stays in the store and is absent once it leaves after that file is read', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const capture = () => captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const older = capture();
  const { directory, record } = capture();
  const aborted = path.join(directory, 'aborted.json');
  fs.writeFileSync(aborted, serializeMetadata({}));
  const moved = path.join(fixture.outer, 'moved entry');
  const { selectEvidence } = await import('./select.mjs');
  const { nextCaptureSequence } = await import('./store-history.mjs');
  const expected = expectedIdentity(record, { store });
  const refused = (error) =>
    error.code === 'store-record-unreadable' &&
    error.message ===
      `unidentified capture entry, whose identity cannot be read: ${directory} (aborted.json does not hold a valid abort record); ${STORE_RECORD_NEXT_STEP}`;
  assert.throws(() => nextCaptureSequence(store, record.checkout), refused, 'capture sequencing refuses it in place');
  assert.throws(() => selectEvidence(expected), refused, 'select refuses it in place');
  // The entry leaves once its abort file has been read and closed, so the
  // check that follows sees no read failure, only a directory that is gone.
  const open = fs.openSync;
  const close = fs.closeSync;
  const leaveAfterRead = () => {
    let held = null;
    t.mock.method(fs, 'openSync', (file, ...rest) => {
      const descriptor = open(file, ...rest);
      if (file === aborted) held = descriptor;
      return descriptor;
    });
    t.mock.method(fs, 'closeSync', (descriptor) => {
      close(descriptor);
      if (descriptor === held && fs.existsSync(directory)) fs.renameSync(directory, moved);
    });
  };
  leaveAfterRead();
  assert.equal(nextCaptureSequence(store, record.checkout), 2, 'capture numbers after the attempts still in the store');
  t.mock.restoreAll();
  assert.ok(!fs.existsSync(directory), 'the entry left the store after its abort file was read');
  fs.renameSync(moved, directory);
  leaveAfterRead();
  assert.equal(selectEvidence(expected).directory, older.directory, 'select returns the record still in the store');
  t.mock.restoreAll();
  assert.ok(!fs.existsSync(directory), 'the entry left the store after its abort file was read');
});

for (const [publication, suffix, code] of [
  ['an unpublished attempt', '.partial', 'refresh-pending'],
  ['a published attempt without a record', '', 'store-record-unreadable'],
]) {
  test(`a null abort marker leaves the identity of ${publication} unreadable`, async (t) => {
    const fixture = committedRepository(t);
    const store = path.join(fixture.outer, 'captures');
    const older = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
    assert.equal(older.record.result, 'pass');
    const { checkout, sequence, head, indexTree, selectionDigest } = older.record;
    fixture.git(['commit', '-q', '--allow-empty', '-m', 'another candidate']);
    const otherHead = fixture.git(['rev-parse', 'HEAD']);
    assert.notEqual(otherHead, head);
    const attempt = path.join(store, `capture-${String(sequence + 1).padStart(6, '0')}-null-abort${suffix}`);
    fs.mkdirSync(attempt);
    fs.writeFileSync(
      path.join(attempt, 'attempt.json'),
      serializeMetadata({
        schema: 'verification-attempt',
        version: 1,
        checkout,
        sequence: sequence + 1,
        head: otherHead,
        indexTree,
        selectionDigest,
      }),
    );
    const { selectEvidence } = await import('./select.mjs');
    const expected = expectedIdentity(older.record, { store });
    assert.equal(selectEvidence(expected).directory, older.directory, 'without a marker the attempt has another HEAD');

    fs.writeFileSync(path.join(attempt, 'aborted.json'), serializeMetadata(null));
    // The refusal names the file and the condition it failed, never its content.
    assert.throws(
      () => selectEvidence(expected),
      (error) =>
        error.code === code && error.message.includes(`${attempt} (aborted.json does not hold a valid abort record);`),
    );
  });
}

// The receipt names the record bytes the deciding listing read. A record
// replaced after that listing, before validation reads it, is refused by the
// validation pin instead of being bound under the listing's sequence.
test('a record replaced between the deciding listing and validation is refused as latest-invalid with record-mismatch', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const { directory, record } = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const file = path.join(directory, 'record.json');
  // Still a well-formed record of the same candidate, with different bytes.
  const replacement = serializeMetadata({ ...record, runtime: { ...record.runtime, replaced: true } });
  assert.notDeepEqual(replacement, fs.readFileSync(file));
  const { selectEvidence } = await import('./select.mjs');
  const { lstatSync } = fs;
  let examinations = 0;
  // Each of selection's two listings examines the record once before reading
  // it, the second deciding; the third examination is validation's.
  fs.lstatSync = function (target, ...rest) {
    if (path.resolve(String(target)) === path.resolve(file) && ++examinations === 3)
      fs.writeFileSync(file, replacement);
    return lstatSync.call(this, target, ...rest);
  };
  try {
    assert.throws(
      () => selectEvidence({ store, ...expectedIdentity(record) }),
      (error) =>
        error.code === 'latest-invalid' &&
        error.directory === directory &&
        error.findings.some(({ code, path: where }) => code === 'record-mismatch' && where === 'record.json'),
    );
  } finally {
    fs.lstatSync = lstatSync;
  }
  assert.ok(examinations >= 3, `the replacement happened before validation examined the record: ${examinations}`);
  assert.deepEqual(fs.readFileSync(file), replacement, 'the replaced record is left in place');
});

// A capture creates its unpublished directory before writing its attempt
// file, so a capture killed in between, of any checkout sharing the store,
// leaves an entry whose checkout cannot be read. Its name still carries its
// sequence; numbering past it means no later capture can share that number,
// whichever checkout wrote it, and neither checkout is refused.
test('captures of the same and of another checkout are numbered after an unpublished capture with no attempt file', (t) => {
  const commit = (fixture) => {
    fixture.write('tracked.txt', 'committed\n');
    fixture.git(['add', '-A']);
    fixture.git(['commit', '-q', '-m', 'initial']);
    return fixture;
  };
  const first = commit(repository(t));
  const other = commit(repository(t));
  const store = path.join(first.outer, 'captures');
  const capture = (fixture) => captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  assert.equal(capture(first).record.sequence, 1);
  const killed = path.join(store, 'capture-000007-killed.partial');
  fs.mkdirSync(killed);
  assert.equal(capture(first).record.sequence, 8, 'the same checkout numbers after the unidentified entry');
  assert.equal(capture(other).record.sequence, 8, 'another checkout numbers after it too');
  assert.ok(fs.existsSync(killed), 'the unidentified entry is left in place');
});

// An interrupted attempt keeps its sequence: the next capture of the same
// checkout follows it rather than reusing it, so the newer attempt stays the
// latest and is not mistaken for a duplicate of the interrupted one.
test('after a published capture and an interrupted attempt of the same checkout, the next capture takes the following number', (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const capture = () => captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const { record } = capture();
  const { checkout, head, indexTree, selectionDigest } = record;
  const interrupted = path.join(store, 'capture-000002-interrupted.partial');
  fs.mkdirSync(interrupted);
  fs.writeFileSync(
    path.join(interrupted, 'attempt.json'),
    serializeMetadata({
      schema: 'verification-attempt',
      version: 1,
      checkout,
      sequence: 2,
      head,
      indexTree,
      selectionDigest,
    }),
  );
  assert.equal(capture().record.sequence, 3, 'the capture follows the interrupted attempt');
});

// An unpublished attempt whose identity cannot be read blocks every selection
// from its store. Its refusal ends with the next step, which first asks the
// operator to establish that nothing is still writing it: the entry may
// belong to a capture of any checkout sharing the store.
test('select names the next step when an unpublished capture is unidentified, and selects again once it is moved out', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const { directory, record } = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const expected = expectedIdentity(record);
  const { selectEvidence } = await import('./select.mjs');
  const nextStep =
    'establish that no capture of any checkout sharing the store is still writing it, then restore it or ' +
    'move it out of the store, or capture into another --out; select refuses until then';
  const pending = path.join(store, 'capture-000007-killed.partial');
  const refusal = () => {
    try {
      selectEvidence({ store, ...expected });
    } catch (error) {
      return error;
    }
    return assert.fail('select refuses the store');
  };
  fs.mkdirSync(pending);
  let error = refusal();
  assert.equal(error.code, 'refresh-pending');
  assert.equal(
    error.message,
    `the store holds an unidentified incomplete capture, whose identity cannot be read: ${pending} (attempt.json is absent); ${nextStep}`,
    'an entry with no attempt file',
  );
  fs.writeFileSync(path.join(pending, 'attempt.json'), 'not json');
  error = refusal();
  assert.equal(error.code, 'refresh-pending');
  assert.ok(
    error.message.startsWith(
      `the store holds an unidentified incomplete capture, whose identity cannot be read: ${pending} (`,
    ) && error.message.endsWith(`); ${nextStep}`),
    `an unreadable attempt file keeps its reason before the next step: ${error.message}`,
  );
  fs.rmSync(pending, { recursive: true });
  assert.equal(selectEvidence({ store, ...expected }).directory, directory, 'the next step recovers the store');
});

for (const [label, contents, reason] of [
  ['absent', undefined, 'attempt.json is absent'],
  ['identity-invalid', { checkout: 'unusable identity' }, 'attempt.json does not hold a valid capture identity'],
]) {
  test(`select explains an ${label} attempt file in either publication state`, async (t) => {
    const fixture = committedRepository(t);
    const store = path.join(fixture.outer, 'captures');
    const { record } = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
    const { selectEvidence } = await import('./select.mjs');
    const expected = expectedIdentity(record, { store });
    const published = path.join(store, 'capture-000002-unidentified');
    const partial = `${published}.partial`;
    fs.mkdirSync(partial);
    if (contents !== undefined) fs.writeFileSync(path.join(partial, 'attempt.json'), serializeMetadata(contents));

    const refusedAs = (directory, code) => (error) =>
      error.code === code && error.message.includes(`${directory} (${reason});`);
    assert.throws(() => selectEvidence(expected), refusedAs(partial, 'refresh-pending'));
    fs.renameSync(partial, published);
    assert.throws(() => selectEvidence(expected), refusedAs(published, 'store-record-unreadable'));
  });
}

// An interrupted attempt of this checkout that cannot be searched hides the
// sequence its attempt file holds. A capture taken meanwhile numbers past the
// sequence in its name, so once the entry is readable again the two do not
// share a number and the newer record is selected.
test(
  'a damaged unpublished attempt repaired after a capture shares no sequence with it, and select chooses the capture',
  { skip: MODES_ENFORCED ? false : 'a mode-0 directory blocks only an unprivileged POSIX user' },
  async (t) => {
    const fixture = committedRepository(t);
    const store = path.join(fixture.outer, 'captures');
    const capture = () => captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
    const { record } = capture();
    const { checkout, head, indexTree, selectionDigest } = record;
    const interrupted = path.join(store, 'capture-000002-interrupted.partial');
    fs.mkdirSync(interrupted);
    fs.writeFileSync(
      path.join(interrupted, 'attempt.json'),
      serializeMetadata({
        schema: 'verification-attempt',
        version: 1,
        checkout,
        sequence: 2,
        head,
        indexTree,
        selectionDigest,
      }),
    );
    const latest = withMode(interrupted, 0o000, capture);
    assert.equal(latest.record.sequence, 3, 'the capture numbers past the damaged entry');
    const { selectEvidence } = await import('./select.mjs');
    const { captureAttempts } = await import('./store-history.mjs');
    const selected = selectEvidence({ store, head, tree: indexTree, selectionDigest });
    assert.equal(selected.directory, latest.directory, 'the newer capture is selected, with no duplicate refusal');
    assert.deepEqual(
      captureAttempts(store)
        .map(({ identity }) => identity.sequence)
        .sort(),
      [1, 2, 3],
      'every attempt keeps its own sequence',
    );
  },
);

// A completed record that is not valid UTF-8 refuses the store outright,
// naming the file, with the decoder's error as the cause; no older pass of
// the same candidate is selected instead. A byte order mark and a repeated
// member name are refused as JSON in the same way; valid multibyte text is
// read.
test('a completed record holding invalid UTF-8 refuses selection outright, naming the file, and no older pass is selected', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const older = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const later = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const expected = {
    head: older.record.head,
    tree: older.record.indexTree,
    selectionDigest: older.record.selectionDigest,
  };
  const { selectEvidence } = await import('./select.mjs');
  const { captureAttempts } = await import('./store-history.mjs');
  const file = path.join(later.directory, 'record.json');
  const shaped = serializeMetadata({ ...later.record, runtime: { ...later.record.runtime, padding: 'a?b' } }).toString(
    'utf8',
  );
  for (const [what, planted, cause] of [
    ...INVALID_UTF8.map(([what, sequence]) => [what, withBytes(shaped, '?', sequence), TypeError]),
    ['a byte order mark', Buffer.from(`\uFEFF${shaped}`, 'utf8'), SyntaxError],
    // Parsing alone keeps the last value, so this record would read as the later pass.
    ['a repeated member name', Buffer.from(shaped.replace(/^\{\n/u, '{\n  "result": "fail",\n'), 'utf8'), SyntaxError],
  ]) {
    fs.writeFileSync(file, planted);
    const refused = (error) =>
      error.code === 'store-record-unreadable' && error.message.includes(file) && error.cause instanceof cause;
    assert.throws(() => captureAttempts(store), refused, `${what}: the history refuses the completed record`);
    assert.throws(() => selectEvidence({ store, ...expected }), refused, `${what}: no older pass is selected`);
    assert.deepEqual(fs.readFileSync(file), planted, 'the record keeps its bytes');
  }
  fs.writeFileSync(file, withBytes(shaped, '?', Buffer.from('é\uFFFD', 'utf8')));
  const chosen = selectEvidence({ store, ...expected });
  assert.equal(
    fs.realpathSync.native(chosen.directory),
    fs.realpathSync.native(later.directory),
    'valid multibyte text, an encoded U+FFFD included, is read',
  );
});

// An attempt or abort file that is not valid UTF-8 leaves its attempt
// unidentified, which blocks selection as refresh-pending with the reason
// and the file named, beside an older pass of the same candidate that is not
// selected instead. The neighbor is an attempt file whose padding holds
// valid multibyte text and an encoded U+FFFD, whose identity is read.
for (const name of ['attempt.json', 'aborted.json']) {
  test(`an incomplete attempt whose ${name} holds invalid UTF-8 is unidentified and blocks selection with the reason`, async (t) => {
    const fixture = committedRepository(t);
    const store = path.join(fixture.outer, 'captures');
    const passed = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
    const { checkout, sequence } = passed.record;
    const attempt = path.join(store, `capture-${String(sequence + 1).padStart(6, '0')}-invalid-utf8.partial`);
    fs.mkdirSync(attempt);
    const identity = {
      schema: 'verification-attempt',
      version: 1,
      checkout,
      sequence: sequence + 1,
      head: passed.record.head,
      indexTree: passed.record.indexTree,
      selectionDigest: passed.record.selectionDigest,
    };
    fs.writeFileSync(path.join(attempt, 'attempt.json'), serializeMetadata(identity));
    const shaped =
      name === 'aborted.json'
        ? serializeMetadata({
            ...identity,
            schema: 'verification-abort',
            recordedAt: '2000-01-01T00:00:00.000Z',
            error: { code: 'x', message: 'a?b' },
          })
        : serializeMetadata({ ...identity, padding: 'a?b' });
    const { captureAttempts } = await import('./store-history.mjs');
    const { selectEvidence } = await import('./select.mjs');
    const expected = {
      head: passed.record.head,
      tree: passed.record.indexTree,
      selectionDigest: passed.record.selectionDigest,
    };
    for (const [what, sequence] of INVALID_UTF8) {
      const planted = withBytes(shaped.toString('utf8'), '?', sequence);
      fs.writeFileSync(path.join(attempt, name), planted);
      const observed = captureAttempts(store).find((entry) => entry.directory === attempt);
      assert.equal(observed.complete, false, what);
      assert.equal(
        observed.identity,
        null,
        `${what}: the attempt is unidentified, not identified from a lossy decode or the other file`,
      );
      assert.ok(
        observed.reason.includes(path.join(attempt, name)),
        `${what}: the reason names the file: ${observed.reason}`,
      );
      assert.throws(
        () => selectEvidence({ store, ...expected }),
        (error) =>
          error.code === 'refresh-pending' &&
          error.message.includes(attempt) &&
          error.message.includes(name) &&
          error.message.includes('unreadable'),
        `${what}: no older pass is selected and the reason is named`,
      );
      assert.deepEqual(fs.readFileSync(path.join(attempt, name)), planted, 'the file keeps its bytes');
    }
    fs.writeFileSync(path.join(attempt, name), withBytes(shaped.toString('utf8'), '?', Buffer.from('é\uFFFD', 'utf8')));
    const readable = captureAttempts(store).find((entry) => entry.directory === attempt);
    assert.deepEqual(
      readable.identity,
      {
        checkout,
        sequence: sequence + 1,
        head: identity.head,
        indexTree: identity.indexTree,
        selectionDigest: identity.selectionDigest,
      },
      'valid multibyte text, an encoded U+FFFD included, is read as the identity',
    );
    assert.equal(readable.reason, undefined);
  });
}

// The parsed metadata bound in a live store: a completed record at the bound
// is selected; one byte above refuses outright, and an oversized attempt or
// abort file leaves its attempt unidentified, which blocks
// selection with the size reason, never an unrelated fallback.
test('select reads a completed record at the metadata bound and refuses one above it without decoding', async (t) => {
  const fixture = committedRepository(t);
  const store = path.join(fixture.outer, 'captures');
  const { directory, record } = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const expected = expectedIdentity(record);
  const { selectEvidence } = await import('./select.mjs');
  const file = path.join(directory, 'record.json');
  const at = paddedTo(METADATA_FILE_LIMIT, (padding) => ({ ...record, runtime: { ...record.runtime, padding } }));
  fs.writeFileSync(file, serializeMetadata(at));
  const chosen = selectEvidence({ store, ...expected });
  assert.equal(fs.realpathSync.native(chosen.directory), fs.realpathSync.native(directory));
  assert.equal(chosen.receipt.record, `sha256:${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`);
  const above = paddedTo(METADATA_FILE_LIMIT + 1, (padding) => ({
    ...record,
    runtime: { ...record.runtime, padding },
  }));
  fs.writeFileSync(file, serializeMetadata(above));
  assert.throws(
    () => selectEvidence({ store, ...expected }),
    (error) =>
      error.code === 'store-record-too-large' &&
      error.message.includes(file) &&
      /more than 16777216 bytes/u.test(error.message),
    'the oversized completed record is refused outright, not decoded or skipped',
  );
});

for (const [name, complete] of [
  ['attempt.json', false],
  ['aborted.json', false],
]) {
  test(`an incomplete attempt whose ${name} exceeds the metadata bound is unidentified and blocks selection with the size reason`, async (t) => {
    const fixture = committedRepository(t);
    const store = path.join(fixture.outer, 'captures');
    const passed = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
    const { checkout, sequence } = passed.record;
    const attempt = path.join(store, `capture-${String(sequence + 1).padStart(6, '0')}-oversized.partial`);
    fs.mkdirSync(attempt);
    const identity = {
      schema: 'verification-attempt',
      version: 1,
      checkout,
      sequence: sequence + 1,
      head: passed.record.head,
      indexTree: passed.record.indexTree,
      selectionDigest: passed.record.selectionDigest,
    };
    fs.writeFileSync(path.join(attempt, 'attempt.json'), serializeMetadata(identity));
    if (name === 'aborted.json') {
      const abort = {
        ...identity,
        schema: 'verification-abort',
        recordedAt: new Date().toISOString(),
        error: { code: 'x', message: '' },
      };
      fs.writeFileSync(
        path.join(attempt, name),
        serializeMetadata(
          paddedTo(METADATA_FILE_LIMIT + 1, (message) => ({ ...abort, error: { code: 'x', message } })),
        ),
      );
    } else {
      fs.writeFileSync(
        path.join(attempt, name),
        serializeMetadata(paddedTo(METADATA_FILE_LIMIT + 1, (padding) => ({ ...identity, padding }))),
      );
    }
    assert.ok(fs.statSync(path.join(attempt, name)).size > METADATA_FILE_LIMIT);
    const { captureAttempts } = await import('./store-history.mjs');
    const observed = captureAttempts(store).find((entry) => entry.directory === attempt);
    assert.equal(observed.complete, complete);
    assert.equal(
      observed.identity,
      null,
      'the attempt is unidentified, not identified from a partial decode or the other file',
    );
    assert.match(observed.reason, /more than 16777216 bytes/u);
    const { selectEvidence } = await import('./select.mjs');
    assert.throws(
      () =>
        selectEvidence({
          store,
          head: passed.record.head,
          tree: passed.record.indexTree,
          selectionDigest: passed.record.selectionDigest,
        }),
      (error) =>
        error.code === 'refresh-pending' &&
        error.message.includes(attempt) &&
        error.message.includes(name) &&
        /more than 16777216 bytes/u.test(error.message),
      'no older pass is selected and the reason is named',
    );
  });
}

// Text a store file holds reaches the select command's stderr through its
// failure reporting, which displays each diagnostic as one physical line.
// Each case below alters one stored input of the real copied command, with
// its two-check registry, after one published pass; the untouched pass is the
// control. Every altered store refuses with exit 1, empty stdout, one line
// per diagnostic and the planted text never as a line of its own, leaves the
// planted bytes as they are and selects nothing.
const FORGED = `x\n${FORGED_LINE}`;
const FORGED_DISPLAYED = `x\\n${FORGED_LINE}`;

function publishedFixture(t) {
  const fixture = commandFixture(t);
  const captured = fixture.run(['capture']);
  assert.equal(captured.status, 0, captured.stderr);
  const publication = JSON.parse(captured.stdout);
  const store = path.join(fixture.root, '.verification-logs');
  const select = () => fixture.run(['select', '--head', publication.head, '--tree', publication.tree]);
  return { ...fixture, store, publication, select };
}

/** The lines of a refused selection: exit 1, no signal, nothing selected, one physical line per diagnostic. */
function refusedLines(result) {
  assert.equal(result.signal, null, 'the command ends on its own');
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '', 'nothing is selected');
  const lines = result.stderr.trimEnd().split('\n');
  for (const line of lines) {
    assert.ok(line.startsWith('evidence: '), `each physical line is one diagnostic: ${line}`);
    assert.equal(holdsLineUnsafe(line), false, `no line-unsafe code point reaches stderr: ${line}`);
  }
  assert.equal(lines.includes(FORGED_LINE), false, 'the planted text is never a line of its own');
  return lines;
}

/** A newer aborted attempt of the published candidate, with `error` as its abort error; returns its directory and bytes. */
function plantAbort(store, publication, error) {
  const record = JSON.parse(fs.readFileSync(path.join(publication.directory, 'record.json'), 'utf8'));
  const attempt = path.join(store, `capture-${String(record.sequence + 1).padStart(6, '0')}-aborted.partial`);
  fs.mkdirSync(attempt);
  const identity = {
    checkout: record.checkout,
    sequence: record.sequence + 1,
    head: record.head,
    indexTree: record.indexTree,
    selectionDigest: record.selectionDigest,
  };
  fs.writeFileSync(
    path.join(attempt, 'attempt.json'),
    serializeMetadata({ schema: 'verification-attempt', version: 1, ...identity }),
  );
  const abort = serializeMetadata({
    schema: 'verification-abort',
    version: 1,
    ...identity,
    recordedAt: '2000-01-01T00:00:00.000Z',
    error,
  });
  fs.writeFileSync(path.join(attempt, 'aborted.json'), abort);
  return { attempt, abort };
}

test('select command names the untouched published capture with its receipt and prints nothing on stderr', (t) => {
  const fixture = publishedFixture(t);
  const result = fixture.select();
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /^[^\n]+\n$/u, 'one JSON line');
  const { directory, receipt } = JSON.parse(result.stdout);
  assert.equal(fs.realpathSync.native(directory), fs.realpathSync.native(fixture.publication.directory));
  const recordBytes = fs.readFileSync(path.join(directory, 'record.json'));
  assert.equal(receipt.record, `sha256:${createHash('sha256').update(recordBytes).digest('hex')}`);
  assert.deepEqual(
    { head: receipt.head, tree: receipt.tree, sequence: receipt.sequence },
    { head: fixture.publication.head, tree: fixture.publication.tree, sequence: fixture.publication.sequence },
  );
});

// An unreadable artifact of the latest capture makes it fail validation like
// any other defect, so select refuses it as latest-invalid with the finding
// named and the next step the guide gives for a `latest-invalid` refusal
// (`docs/guidance/evidence-records.md`): resolve each finding, then capture
// again.
test(
  'select refuses a latest capture with an unreadable artifact file or directory as latest-invalid, naming artifact-unreadable',
  { skip: MODES_ENFORCED ? false : 'a mode-0 entry blocks only an unprivileged POSIX user' },
  (t) => {
    const fixture = publishedFixture(t);
    const { directory } = fixture.publication;
    for (const [target, unreadable] of [
      [path.join(directory, 'logs', 'suite.log'), 'logs/suite.log'],
      [path.join(directory, 'logs'), 'logs'],
    ]) {
      const lines = withMode(target, 0o000, () => refusedLines(fixture.select()));
      assert.equal(lines[0], `evidence: select examined ${directory}`, unreadable);
      assert.equal(lines.length, 3, `one finding: ${lines.join(' | ')}`);
      assert.ok(lines[1].startsWith(`evidence: ${unreadable}: [artifact-unreadable] `), lines[1]);
      assert.match(lines[1], /EACCES/u);
      assert.equal(
        lines[2],
        'evidence: select refused [latest-invalid]: the latest matching capture does not validate; resolve each finding named above, then capture again',
      );
    }
    assert.equal(fixture.select().status, 0, 'readable again, the capture is selected');
  },
);

test("select command displays a malformed selection file's parser excerpt, its line break included, as one escaped finding line, while validate prints the message value unchanged in JSON", (t) => {
  // The parser quotes only the first characters of the planted bytes, so its
  // excerpt carries the line break but not the forged line. This case proves
  // that line break is displayed escaped. The reportFailure renderer case in
  // evidence.test.mjs and the record.result and abort-message cases below
  // prove that a forged line is never printed as a line of its own.
  const fixture = publishedFixture(t);
  const { directory, head, tree } = fixture.publication;
  const selection = path.join(directory, 'selection.json');
  const planted = Buffer.from(FORGED);
  fs.writeFileSync(selection, planted);
  // The artifact digest is kept consistent, so the selection file is the only finding.
  const recordFile = path.join(directory, 'record.json');
  const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
  record.artifacts.find((artifact) => artifact.path === 'selection.json').sha256 = artifactDigest(
    directory,
    'selection.json',
  );
  const recordBytes = serializeMetadata(record);
  fs.writeFileSync(recordFile, recordBytes);
  const validate = fixture.run(['validate', directory, '--head', head, '--tree', tree]);
  assert.equal(validate.signal, null);
  assert.equal(validate.status, 1, validate.stderr);
  assert.equal(validate.stderr, '', 'validate prints no diagnostic line');
  assert.match(validate.stdout, /^[^\n]+\n$/u, 'validate prints one JSON line');
  const verdict = JSON.parse(validate.stdout);
  assert.deepEqual(
    verdict.findings.map(({ code, path: at }) => ({ code, path: at })),
    [{ code: 'selection-file', path: 'selection.json' }],
  );
  const [finding] = verdict.findings;
  assert.ok(finding.message.startsWith('selection.json is not valid UTF-8 JSON ('), finding.message);
  assert.ok(
    finding.message.includes('\n'),
    `the parser excerpt carries the planted line break: ${JSON.stringify(finding.message)}`,
  );
  assert.equal(
    holdsLineUnsafe(finding.message.replaceAll('\n', '')),
    false,
    'the excerpt holds no other line-unsafe character',
  );
  const lines = refusedLines(fixture.select());
  assert.deepEqual(lines, [
    `evidence: select examined ${directory}`,
    `evidence: selection.json: [selection-file] ${finding.message.replaceAll('\n', '\\n')}`,
    'evidence: select refused [latest-invalid]: the latest matching capture does not validate; resolve each finding named above, then capture again',
  ]);
  assert.deepEqual(fs.readFileSync(selection), planted, 'the selection file keeps its bytes');
  assert.deepEqual(fs.readFileSync(recordFile), recordBytes, 'the record keeps its bytes');
});

test('select command displays a record result holding a line break and a forged line as one escaped refusal line, selecting nothing', (t) => {
  const fixture = publishedFixture(t);
  const recordFile = path.join(fixture.publication.directory, 'record.json');
  const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
  record.result = FORGED;
  const recordBytes = serializeMetadata(record);
  fs.writeFileSync(recordFile, recordBytes);
  const lines = refusedLines(fixture.select());
  assert.deepEqual(lines, [
    `evidence: select refused [latest-not-pass]: the latest matching capture has result ${FORGED_DISPLAYED}; read its summary.md and logs, resolve what they report, then capture again`,
  ]);
  assert.deepEqual(fs.readFileSync(recordFile), recordBytes, 'the record keeps its bytes');
});

test("select command displays a newer aborted attempt's message holding a line break and a forged line as one escaped refusal line, refusing the older pass", (t) => {
  const fixture = publishedFixture(t);
  const { attempt, abort } = plantAbort(fixture.store, fixture.publication, { code: 'planted', message: FORGED });
  const lines = refusedLines(fixture.select());
  assert.deepEqual(lines, [
    `evidence: select refused [latest-aborted]: the latest matching capture aborted at ${attempt}: planted: ${FORGED_DISPLAYED}; resolve the failure it names, then capture again`,
  ]);
  assert.deepEqual(fs.readFileSync(path.join(attempt, 'aborted.json')), abort, 'the abort record keeps its bytes');
  assert.equal(
    fs.existsSync(path.join(fixture.publication.directory, 'record.json')),
    true,
    'the older pass is kept, not selected',
  );
});

test("select command displays a newer aborted attempt's code holding a control character as an escaped code on the one refusal line, refusing the older pass", (t) => {
  const fixture = publishedFixture(t);
  const { attempt, abort } = plantAbort(fixture.store, fixture.publication, {
    code: 'planted\u001b[31mred',
    message: 'the check failed',
  });
  const lines = refusedLines(fixture.select());
  assert.deepEqual(lines, [
    `evidence: select refused [latest-aborted]: the latest matching capture aborted at ${attempt}: planted\\u001b[31mred: the check failed; resolve the failure it names, then capture again`,
  ]);
  assert.deepEqual(fs.readFileSync(path.join(attempt, 'aborted.json')), abort, 'the abort record keeps its bytes');
  assert.equal(
    fs.existsSync(path.join(fixture.publication.directory, 'record.json')),
    true,
    'the older pass is kept, not selected',
  );
});

// Two checkouts of one candidate share its location-independent identity, so
// their captures in one store match the same expectation. Selection cannot
// tell which checkout is meant, refuses, and names the supported remedy.
test('captures of one candidate from two checkouts in one store refuse selection as store-scope-ambiguous', async (t) => {
  const fixture = committedRepository(t);
  const clone = path.join(fixture.outer, 'second checkout');
  fixture.git(['clone', '-q', fixture.root, clone]);
  const store = path.join(fixture.outer, 'shared captures');
  const first = captureEvidence({ root: fixture.root, registry: [], out: store, env: fixture.env });
  const second = captureEvidence({ root: clone, registry: [], out: store, env: fixture.env });
  assert.notEqual(first.record.checkout, second.record.checkout);
  assert.deepEqual(
    [second.record.head, second.record.indexTree, second.record.selectionDigest],
    [first.record.head, first.record.indexTree, first.record.selectionDigest],
    'both captures prove the same candidate and selection',
  );
  const { selectEvidence } = await import('./select.mjs');
  assert.throws(
    () =>
      selectEvidence({
        store,
        head: first.record.head,
        tree: first.record.indexTree,
        selectionDigest: first.record.selectionDigest,
      }),
    (error) =>
      error.code === 'store-scope-ambiguous' &&
      error.message ===
        'matching captures belong to different checkouts; keep one store per checkout, using --out to give each ' +
          'checkout its own, and select from that store',
  );
});

// A store that does not exist holds no attempt: the default store before any
// capture, and a mistyped --out path, each refuse as evidence-not-found with
// the store named and the next action, not a raw system error.
test('select command refuses a missing default store and a missing --out store as evidence-not-found, naming the store', (t) => {
  const fixture = commandFixture(t);
  const candidate = ['--head', fixture.git(['rev-parse', 'HEAD']), '--tree', fixture.git(['rev-parse', 'HEAD^{tree}'])];
  const defaultStore = path.join(fixture.root, '.verification-logs');
  const missingOut = path.join(fixture.outer, 'no store here');
  for (const [args, store] of [
    [[], defaultStore],
    [['--out', missingOut], missingOut],
  ]) {
    assert.equal(fs.existsSync(store), false, `${store} does not exist`);
    const result = fixture.run(['select', ...candidate, ...args]);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '', 'nothing is selected');
    assert.equal(
      result.stderr,
      `evidence: select refused [evidence-not-found]: no capture store exists at ${store}; capture first, or check --out\n`,
    );
    assert.equal(fs.existsSync(store), false, 'selection creates no store');
  }
});

// A store path that exists but is not a directory cannot hold attempts, and
// calling it missing would be false: it refuses as store-location, naming the
// store and the cause, and pointing at --out.
for (const kind of ['regular file', 'symbolic link to a file']) {
  test(`select command refuses a ${kind} at the store path as store-location, naming the store and the cause`, (t) => {
    const fixture = commandFixture(t);
    const candidate = [
      '--head',
      fixture.git(['rev-parse', 'HEAD']),
      '--tree',
      fixture.git(['rev-parse', 'HEAD^{tree}']),
    ];
    const file = path.join(fixture.outer, 'not a store');
    fs.writeFileSync(file, 'plain file\n');
    let store = file;
    if (kind !== 'regular file') {
      store = path.join(fixture.outer, 'linked store');
      try {
        fs.symlinkSync(file, store, 'file');
      } catch (error) {
        if (error.code === 'EPERM') return t.skip('creating a symbolic link needs a privilege here');
        throw error;
      }
    }
    const result = fixture.run(['select', ...candidate, '--out', store]);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '', 'nothing is selected');
    assert.match(result.stderr, /^evidence: select refused \[store-location\]: /u);
    assert.ok(result.stderr.includes(store), 'the refusal names the store');
    assert.match(result.stderr, /not a directory/u, 'the refusal names the cause');
    assert.match(result.stderr, /check --out/u, 'the refusal names the next action');
  });
}

// A store that exists but cannot be listed, or that lies under a directory
// that cannot be searched, is not missing: it refuses as store-location with
// the store and the cause named, never as evidence-not-found or a raw error.
for (const kind of ['unlistable directory', 'store under an unsearchable parent']) {
  test(
    `select command refuses an ${kind} as store-location, naming the store and the cause`,
    { skip: MODES_ENFORCED ? false : 'a mode-0 directory blocks only an unprivileged POSIX user' },
    (t) => {
      const fixture = commandFixture(t);
      const candidate = [
        '--head',
        fixture.git(['rev-parse', 'HEAD']),
        '--tree',
        fixture.git(['rev-parse', 'HEAD^{tree}']),
      ];
      const parent = path.join(fixture.outer, 'store parent');
      const store = path.join(parent, 'store');
      fs.mkdirSync(store, { recursive: true });
      const blocked = kind === 'unlistable directory' ? store : parent;
      withMode(blocked, 0o000, () => {
        const result = fixture.run(['select', ...candidate, '--out', store]);
        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stdout, '', 'nothing is selected');
        assert.match(result.stderr, /^evidence: select refused \[store-location\]: /u);
        assert.ok(result.stderr.includes(store), 'the refusal names the store');
        assert.match(result.stderr, /EACCES/u, 'the refusal names the cause');
        assert.match(result.stderr, /check --out or the store's permissions/u, 'the refusal names the next action');
      });
    },
  );
}

// A store that can be listed but not searched names its attempts but lets
// none be read, so it is an unusable location, not a pending refresh.
test(
  'select command refuses a listable but unsearchable store as store-location, naming the store and the cause',
  { skip: MODES_ENFORCED ? false : 'a mode-0444 directory blocks searching only for an unprivileged POSIX user' },
  (t) => {
    const fixture = commandFixture(t);
    const candidate = [
      '--head',
      fixture.git(['rev-parse', 'HEAD']),
      '--tree',
      fixture.git(['rev-parse', 'HEAD^{tree}']),
    ];
    const store = path.join(fixture.outer, 'unsearchable store');
    fs.mkdirSync(path.join(store, 'capture-000001-attempt'), { recursive: true });
    withMode(store, 0o444, () => {
      const result = fixture.run(['select', ...candidate, '--out', store]);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stdout, '', 'nothing is selected');
      assert.match(result.stderr, /^evidence: select refused \[store-location\]: /u);
      assert.ok(result.stderr.includes(store), 'the refusal names the store');
      assert.match(result.stderr, /EACCES/u, 'the refusal names the cause');
      assert.match(result.stderr, /check --out or the store's permissions/u, 'the refusal names the next action');
    });
  },
);

// An existing empty store holds no attempt; it keeps the ordinary refusal.
test('select command refuses an empty --out store as evidence-not-found with no match', (t) => {
  const fixture = commandFixture(t);
  const candidate = ['--head', fixture.git(['rev-parse', 'HEAD']), '--tree', fixture.git(['rev-parse', 'HEAD^{tree}'])];
  const store = path.join(fixture.outer, 'empty store');
  fs.mkdirSync(store);
  const result = fixture.run(['select', ...candidate, '--out', store]);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '', 'nothing is selected');
  assert.equal(
    result.stderr,
    'evidence: select refused [evidence-not-found]: no capture matches the expected candidate and selection; ' +
      'capture the staged candidate, or check --head, --tree, --security and --out\n',
  );
});
