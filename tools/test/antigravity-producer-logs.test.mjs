// The reusable Antigravity producer-log index: repeated observations reuse
// unchanged log files without reading them, and every refresh, competing send,
// version change, replacement and deletion still yields the same exact match or
// refusal as a full scan of the current logs.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { emptyCounts, observationFor } from '../lib/succession.mjs';
import { currentSession, initialize, update } from '../lib/successor.mjs';
import { writeAntigravityRegistry, writeAntigravitySteeringMetadata } from '../test-support/antigravity-fixture.mjs';

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aw producer-logs-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const lines = (records) => `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
const pad2 = (n) => String(n).padStart(2, '0');
const OTHER = 'c0ffee00-1111-4222-8333-444455556666';

function fixture(name) {
  const session = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';
  const appData = path.join(scratch, name);
  const log = path.join(appData, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  writeAntigravityRegistry(appData, [[session, '', 0]]);
  const input = {
    type: 'USER_INPUT',
    source: 'USER_EXPLICIT',
    status: 'DONE',
    step_index: 0,
    created_at: '2026-12-07T03:10:00Z',
    content: '<USER_REQUEST>\nStart the task.\n</USER_REQUEST>',
  };
  const { logFile } = writeAntigravitySteeringMetadata(appData, session, [input]);
  const transcript = lines([input]);
  fs.writeFileSync(log, transcript);
  const chain = path.join(scratch, `${name}-chain`);
  fs.mkdirSync(chain);
  return {
    session,
    appData,
    log,
    logDir: path.dirname(logFile),
    producerLog: logFile,
    transcript,
    indexFile: path.join(chain, 'antigravity-producer-logs.json'),
  };
}

// Several days of another conversation's sends: bytes no observation of this
// root needs.
function unrelatedLog(logDir, day, approximateBytes) {
  const file = path.join(logDir, `cli-202612${pad2(day)}_000000.log`);
  const header = `I12${pad2(day)} 00:00:00.000000      66 server.go:3069] Language server version: 1.5.26\n`;
  const lineFor = (n) =>
    `I12${pad2(day)} ${pad2(Math.floor(n / 3600) % 24)}:${pad2(Math.floor(n / 60) % 60)}:${pad2(n % 60)}.000000    948 server.go:1902] Sending user message to conversation ${OTHER} (items=1, media=0)\n`;
  const parts = [header];
  let size = header.length;
  for (let n = 0; size < approximateBytes; n += 1) {
    const line = lineFor(n);
    parts.push(line);
    size += line.length;
  }
  fs.writeFileSync(file, parts.join(''));
  return file;
}

// Opened paths and bytes read per log-directory path during `action`, through fs.openSync and fs.readSync.
function readsUnder(directory, action) {
  const open = fs.openSync;
  const read = fs.readSync;
  const opened = new Set();
  const paths = new Map();
  const bytes = new Map();
  fs.openSync = function trackOpen(file, ...rest) {
    const fd = open.call(this, file, ...rest);
    const resolved = path.resolve(String(file));
    if (resolved.startsWith(directory + path.sep)) {
      opened.add(resolved);
      paths.set(fd, resolved);
    } else {
      paths.delete(fd);
    }
    return fd;
  };
  fs.readSync = function trackRead(fd, ...rest) {
    const count = read.call(this, fd, ...rest);
    if (paths.has(fd)) bytes.set(paths.get(fd), (bytes.get(paths.get(fd)) ?? 0) + count);
    return count;
  };
  try {
    return { result: action(), opened, bytes };
  } finally {
    fs.openSync = open;
    fs.readSync = read;
  }
}

// An indexed observation must equal a stateless full scan of the same logs.
function observeIndexed(f) {
  return observationFor('antigravity', f.log, f.transcript, emptyCounts(), { producerIndexFile: f.indexFile });
}

function assertMatchesFullScan(f, indexed) {
  const full = observationFor('antigravity', f.log, f.transcript, emptyCounts());
  assert.deepEqual(
    { turns: indexed.turns, turnsUnverified: indexed.turnsUnverified },
    { turns: full.turns, turnsUnverified: full.turnsUnverified },
  );
  return indexed;
}

function observeBoth(f) {
  return assertMatchesFullScan(f, observeIndexed(f));
}

test('Antigravity producer-log index skips rereading unchanged unrelated logs across observations', () => {
  const f = fixture('unchanged');
  const unrelated = unrelatedLog(f.logDir, 1, 1024 * 1024);

  const first = observeBoth(f);
  assert.deepEqual(
    first.turns.map(({ id }) => id),
    ['step-0'],
  );
  assert.equal(first.turnsUnverified, undefined);
  assert.ok(fs.existsSync(f.indexFile), 'the first indexed observation writes the index');

  const unchanged = readsUnder(f.logDir, () => observeIndexed(f));
  assertMatchesFullScan(f, unchanged.result);
  assert.deepEqual(
    unchanged.result.turns.map(({ id }) => id),
    ['step-0'],
  );
  assert.deepEqual([...unchanged.opened], [], 'no unchanged producer log is opened');

  const appended = `I1201 23:59:59.000000    948 server.go:1902] Sending user message to conversation ${OTHER} (items=1, media=0)\n`;
  fs.appendFileSync(unrelated, appended);
  const grown = readsUnder(f.logDir, () => observeIndexed(f));
  assertMatchesFullScan(f, grown.result);
  assert.deepEqual([...grown.opened], [unrelated], 'only the appended log is opened');
  const unrelatedBytes = grown.bytes.get(unrelated) ?? 0;
  assert.ok(unrelatedBytes >= appended.length, 'the appended bytes are read');
  assert.ok(
    unrelatedBytes < 64 * 1024,
    `an append rereads at most its boundary checks, not the ${fs.statSync(unrelated).size}-byte history (read ${unrelatedBytes})`,
  );
});

test('Antigravity producer-log index keeps exact matching across competing sends, version ambiguity, replacement and deletion', () => {
  const f = fixture('invalidation');
  unrelatedLog(f.logDir, 2, 64 * 1024);
  assert.equal(observeBoth(f).turnsUnverified, undefined);
  assert.ok(fs.existsSync(f.indexFile), 'the first indexed observation writes the index');
  const producerText = fs.readFileSync(f.producerLog, 'utf8');

  // A competing send of the same conversation and second in another file refuses.
  const competing = path.join(f.logDir, 'cli-20261208_000000.log');
  fs.writeFileSync(competing, producerText);
  assert.match(observeBoth(f).turnsUnverified, /found 2/);

  // Deleting the competing file restores the unique match.
  fs.unlinkSync(competing);
  assert.equal(observeBoth(f).turnsUnverified, undefined);

  // A second version appended to the producer's own file makes its version ambiguous.
  fs.appendFileSync(f.producerLog, 'I1207 23:00:00.000000      66 server.go:3069] Language server version: 1.5.26\n');
  assert.match(observeBoth(f).turnsUnverified, /producer version 'ambiguous'/);

  // Replacing the file under the same name with an unverified producer is read anew.
  const replacement = `${f.producerLog}.new`;
  fs.writeFileSync(replacement, producerText.replace('1.5.25', '0.0.0-unverified'));
  fs.renameSync(replacement, f.producerLog);
  assert.match(observeBoth(f).turnsUnverified, /producer version '0\.0\.0-unverified'/);

  // Replacing it again with the verified producer restores the match.
  fs.writeFileSync(replacement, producerText);
  fs.renameSync(replacement, f.producerLog);
  assert.equal(observeBoth(f).turnsUnverified, undefined);

  // Deleting the only producer log leaves no send to match.
  fs.unlinkSync(f.producerLog);
  assert.match(observeBoth(f).turnsUnverified, /found 0/);
});

test('Antigravity producer-log index rebuilds corrupt, unknown-version or mismatched cache and refuses a symlinked index without overwriting it', () => {
  const f = fixture('recovery');
  assert.equal(observeBoth(f).turnsUnverified, undefined);

  for (const [label, payload] of [
    ['corrupt JSON', '{not valid json'],
    [
      'unknown version',
      JSON.stringify({
        format: 'agent-workflow antigravity producer-log index',
        version: 99,
        logDir: f.logDir,
        files: {},
      }),
    ],
    [
      'mismatched logDir',
      JSON.stringify({
        format: 'agent-workflow antigravity producer-log index',
        version: 1,
        logDir: '/other/log',
        files: {},
      }),
    ],
  ]) {
    fs.writeFileSync(f.indexFile, payload);
    const rebuilt = observeBoth(f);
    assert.equal(rebuilt.turnsUnverified, undefined, label);
    assert.deepEqual(
      rebuilt.turns.map(({ id }) => id),
      ['step-0'],
      label,
    );
    const parsed = JSON.parse(fs.readFileSync(f.indexFile, 'utf8'));
    assert.equal(parsed.version, 1, label);
    assert.equal(parsed.logDir, f.logDir, label);
  }

  // One invalid entry makes the whole index untrusted: a valid-shaped sibling
  // from the same document is not kept, and every log is read again.
  const unrelated = unrelatedLog(f.logDir, 1, 8 * 1024);
  assert.equal(observeBoth(f).turnsUnverified, undefined);
  const seeded = JSON.parse(fs.readFileSync(f.indexFile, 'utf8'));
  const producerName = path.basename(f.producerLog);
  const unrelatedName = path.basename(unrelated);
  const realVersions = [...seeded.files[producerName].versions];
  seeded.files[producerName].versions = ['9.9.9-stale'];
  seeded.files[unrelatedName].offset = -1;
  fs.writeFileSync(f.indexFile, JSON.stringify(seeded));
  const corruptEntry = readsUnder(f.logDir, () => observeIndexed(f));
  assertMatchesFullScan(f, corruptEntry.result);
  assert.equal(corruptEntry.result.turnsUnverified, undefined, 'corrupt entry');
  assert.deepEqual(
    corruptEntry.result.turns.map(({ id }) => id),
    ['step-0'],
    'corrupt entry',
  );
  assert.deepEqual([...corruptEntry.opened].sort(), [f.producerLog, unrelated].sort(), 'every log is read again');
  const rebuiltEntries = JSON.parse(fs.readFileSync(f.indexFile, 'utf8')).files;
  assert.deepEqual(rebuiltEntries[producerName].versions, realVersions, 'the stale sibling entry is not kept');
  assert.ok(rebuiltEntries[unrelatedName].offset >= 0, 'the invalid entry is replaced');

  const sentinel = path.join(scratch, 'symlink-sentinel.txt');
  fs.writeFileSync(sentinel, 'do-not-overwrite');
  fs.unlinkSync(f.indexFile);
  fs.symlinkSync(sentinel, f.indexFile);
  const linked = observeIndexed(f);
  assert.match(linked.turnsUnverified, /regular file|symlink|link/i);
  assert.equal(fs.lstatSync(f.indexFile).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'do-not-overwrite');
});

test('Antigravity producer-log index detects an in-place same-inode rewrite that grows the file via head and tail digests', () => {
  const f = fixture('inplace-rewrite');
  const [versionLine, sendLine] = fs.readFileSync(f.producerLog, 'utf8').trimEnd().split('\n');
  const filler = 'I1207 00:00:01.000000      66 server.go:100] padding line for digest check\n'.repeat(160);
  fs.writeFileSync(f.producerLog, `${versionLine}\n${filler}${sendLine}\n`);
  const beforeStat = fs.lstatSync(f.producerLog, { bigint: true });
  assert.equal(observeBoth(f).turnsUnverified, undefined);

  // Overwrite in place on the same inode, changing only the header version near
  // byte 0 with a same-length value, so every byte the tail digest covers is
  // unchanged, and growing the file so an offset-only append check would miss it.
  const rewritten = `${versionLine.replace('1.5.25', '9.9.99')}\n${filler}${sendLine}\nI1207 23:59:59.000000      66 server.go:100] extra tail line\n`;
  fs.writeFileSync(f.producerLog, rewritten);
  const afterStat = fs.lstatSync(f.producerLog, { bigint: true });
  assert.equal(afterStat.ino, beforeStat.ino, 'in-place rewrite kept the same inode');
  assert.ok(afterStat.size > beforeStat.size, 'in-place rewrite grew the file');

  assert.match(observeBoth(f).turnsUnverified, /producer version '9\.9\.99'/);
});

test('Antigravity producer-log index caches an unterminated final line without rereading unchanged bytes and refreshes on append', () => {
  const f = fixture('unterminated-tail');
  const trimmed = fs.readFileSync(f.producerLog, 'utf8').trimEnd();
  assert.equal(trimmed.endsWith('\n'), false);
  fs.writeFileSync(f.producerLog, trimmed);

  const first = observeBoth(f);
  assert.deepEqual(
    first.turns.map(({ id }) => id),
    ['step-0'],
  );
  assert.equal(first.turnsUnverified, undefined);

  const unchanged = readsUnder(f.logDir, () => observeIndexed(f));
  assertMatchesFullScan(f, unchanged.result);
  assert.deepEqual([...unchanged.opened], [], 'unchanged log with unterminated final line is not reopened');

  fs.appendFileSync(f.producerLog, '\nI1207 23:00:00.000000      66 server.go:3069] Language server version: 1.5.26\n');
  assert.match(observeBoth(f).turnsUnverified, /producer version 'ambiguous'/);
});

test('successor observeState persists and reuses antigravity-producer-logs.json under the chain root', () => {
  const f = fixture('chain-observe');
  unrelatedLog(f.logDir, 3, 256 * 1024);
  const workspace = path.join(scratch, 'chain-workspace');
  const home = path.join(scratch, 'chain-home');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const host = { platform: 'linux', env: { XDG_STATE_HOME: path.join(home, 'state') }, home };
  const caller = currentSession({ engine: 'antigravity', session: f.session, log: f.log, host });
  const chain = initialize({ caller, workspace, task: 'Producer index check', storage: 'external', host });
  const chainIndex = path.join(chain.root, 'antigravity-producer-logs.json');
  assert.ok(fs.existsSync(chainIndex), 'initialize observeState writes the chain producer-log index');

  const second = readsUnder(f.logDir, () => update(chain.root, caller, 'observe', {}, host));
  assert.equal(second.result.status, 'active');
  assert.deepEqual(
    [...second.opened],
    [],
    'chain observe reuses the persisted producer-log index without reopening logs',
  );
});

test('Antigravity producer-log index keeps only observed conversations and rescans when another conversation is observed', () => {
  const f = fixture('observed-conversations');
  // A megabyte of another conversation's sends: unrelated to this root.
  unrelatedLog(f.logDir, 4, 1024 * 1024);
  assert.equal(observeBoth(f).turnsUnverified, undefined);
  const indexBytes = fs.statSync(f.indexFile).size;
  assert.ok(
    indexBytes < 32 * 1024,
    `the index retains no sends of conversations it has not observed (index is ${indexBytes} bytes)`,
  );

  // The same index then serves a different root, as after a chain transfer; its
  // sends, recorded before it was observed, are found by a rescan.
  writeAntigravityRegistry(f.appData, [[OTHER, '', 0]]);
  const input = {
    type: 'USER_INPUT',
    source: 'USER_EXPLICIT',
    status: 'DONE',
    step_index: 0,
    created_at: new Date(2026, 11, 9, 8, 30, 0).toISOString(),
    content: '<USER_REQUEST>\nAnother root.\n</USER_REQUEST>',
  };
  writeAntigravitySteeringMetadata(f.appData, OTHER, [input]);
  const other = {
    ...f,
    log: path.join(f.appData, 'brain', OTHER, '.system_generated', 'logs', 'transcript.jsonl'),
    transcript: lines([input]),
  };
  fs.mkdirSync(path.dirname(other.log), { recursive: true });
  fs.writeFileSync(other.log, other.transcript);
  const observed = observeBoth(other);
  assert.equal(observed.turnsUnverified, undefined);
  assert.deepEqual(
    observed.turns.map(({ id }) => id),
    ['step-0'],
  );
  // The other conversation's same-second competitor in the unrelated log is
  // not lost either: duplicating its send there refuses.
  const duplicate = path.join(f.logDir, 'cli-20261210_000000.log');
  fs.writeFileSync(duplicate, fs.readFileSync(path.join(f.logDir, 'cli-20261209_000000.log')));
  assert.match(observeBoth(other).turnsUnverified, /found 2/);
});

// Seed a valid index, capture its exact bytes, and bump the producer log's
// mtime without changing its size so the next observation runs a full scan.
function seedForRescan(f) {
  assert.equal(observeBoth(f).turnsUnverified, undefined);
  const priorIndex = fs.readFileSync(f.indexFile);
  const stat = fs.statSync(f.producerLog);
  const nextMtime = new Date(stat.mtimeMs + 2000);
  fs.utimesSync(f.producerLog, nextMtime, nextMtime);
  return priorIndex;
}

// Intercept fs operations only for `targetFile` and its currently open fd,
// restoring all patched methods before returning.
function patchProducerLogIo(targetFile, hooks, action) {
  const target = path.resolve(targetFile);
  const open = fs.openSync;
  const close = fs.closeSync;
  const read = fs.readSync;
  const fstat = fs.fstatSync;
  let targetFd = null;
  let readIndex = 0;
  let fstatIndex = 0;
  let inHook = false;

  fs.openSync = function patchedOpen(file, ...rest) {
    if (!inHook && path.resolve(String(file)) === target) {
      if (hooks.onOpen) return hooks.onOpen(file, ...rest);
      const fd = open.call(this, file, ...rest);
      targetFd = fd;
      return fd;
    }
    return open.call(this, file, ...rest);
  };
  fs.closeSync = function patchedClose(fd, ...rest) {
    try {
      return close.call(this, fd, ...rest);
    } finally {
      if (!inHook && fd === targetFd) targetFd = null;
    }
  };
  fs.readSync = function patchedRead(fd, ...rest) {
    const count = read.call(this, fd, ...rest);
    if (!inHook && fd === targetFd && hooks.onRead) {
      inHook = true;
      try {
        hooks.onRead({ fd, count, readIndex });
      } finally {
        inHook = false;
      }
      readIndex += 1;
    }
    return count;
  };
  fs.fstatSync = function patchedFstat(fd, ...rest) {
    const stat = fstat.call(this, fd, ...rest);
    if (!inHook && fd === targetFd && hooks.onFstat) {
      inHook = true;
      let replacement;
      try {
        replacement = hooks.onFstat({ fd, stat, fstatIndex });
      } finally {
        inHook = false;
      }
      fstatIndex += 1;
      return replacement ?? stat;
    }
    return stat;
  };
  try {
    return action();
  } finally {
    fs.openSync = open;
    fs.closeSync = close;
    fs.readSync = read;
    fs.fstatSync = fstat;
  }
}

test('Antigravity producer-log index fails closed without writing when a log is replaced during observation', () => {
  const f = fixture('live-replaced');
  const priorIndex = seedForRescan(f);
  const originalText = fs.readFileSync(f.producerLog, 'utf8');

  const observed = patchProducerLogIo(
    f.producerLog,
    {
      onRead({ readIndex }) {
        if (readIndex !== 0) return;
        const replacement = `${f.producerLog}.replacement`;
        fs.writeFileSync(replacement, originalText);
        fs.renameSync(replacement, f.producerLog);
      },
    },
    () => observeIndexed(f),
  );

  assert.match(observed.turnsUnverified, /was replaced during observation/);
  assert.deepEqual(observed.turns, []);
  assert.deepEqual(fs.readFileSync(f.indexFile), priorIndex);
});

test('Antigravity producer-log index fails closed without writing when a log is unlinked during observation', () => {
  const f = fixture('live-unlinked');
  const priorIndex = seedForRescan(f);

  const observed = patchProducerLogIo(
    f.producerLog,
    {
      onRead({ readIndex }) {
        if (readIndex === 0) fs.unlinkSync(f.producerLog);
      },
    },
    () => observeIndexed(f),
  );

  assert.match(observed.turnsUnverified, /disappeared during observation.*ENOENT/);
  assert.deepEqual(observed.turns, []);
  assert.deepEqual(fs.readFileSync(f.indexFile), priorIndex);
});

test('Antigravity producer-log index fails closed without writing when a log shrinks during observation at the size check or boundary digest', () => {
  // Subcase 1: truncated during the read, caught by the post-read size check
  // before boundary digest reads run.
  const fSize = fixture('live-shrink-size');
  const priorSizeIndex = seedForRescan(fSize);
  let sizeCheckFstatSeen = false;
  let readsAfterSizeCheck = 0;

  const sizeObserved = patchProducerLogIo(
    fSize.producerLog,
    {
      onRead({ count, readIndex }) {
        if (sizeCheckFstatSeen) readsAfterSizeCheck += 1;
        if (readIndex === 0 && count > 0) fs.truncateSync(fSize.producerLog, 0);
      },
      onFstat({ fstatIndex, stat }) {
        if (fstatIndex === 1) sizeCheckFstatSeen = true;
        return stat;
      },
    },
    () => observeIndexed(fSize),
  );

  assert.match(sizeObserved.turnsUnverified, /shrunk during observation/);
  assert.deepEqual(sizeObserved.turns, []);
  assert.equal(sizeCheckFstatSeen, true, 'post-read fstat ran');
  assert.equal(readsAfterSizeCheck, 0, 'size check stopped before boundary digest reads');
  assert.deepEqual(fs.readFileSync(fSize.indexFile), priorSizeIndex);

  // Subcase 2: truncated immediately after the post-read fstat succeeds, so
  // the size check passes and the short boundary digest read fails closed.
  const fDigest = fixture('live-shrink-digest');
  const priorDigestIndex = seedForRescan(fDigest);
  const fullSize = BigInt(fs.statSync(fDigest.producerLog).size);
  let postReadStatSize = null;
  let readsAfterDigestFstat = 0;

  const digestObserved = patchProducerLogIo(
    fDigest.producerLog,
    {
      onRead() {
        if (postReadStatSize !== null) readsAfterDigestFstat += 1;
      },
      onFstat({ fstatIndex, stat }) {
        if (fstatIndex === 1) {
          postReadStatSize = stat.size;
          fs.truncateSync(fDigest.producerLog, 0);
        }
        return stat;
      },
    },
    () => observeIndexed(fDigest),
  );

  assert.match(digestObserved.turnsUnverified, /shrunk during observation/);
  assert.deepEqual(digestObserved.turns, []);
  assert.equal(postReadStatSize, fullSize, 'post-read size check saw the full file');
  assert.ok(readsAfterDigestFstat > 0, 'boundary digest read ran after the size check');
  assert.deepEqual(fs.readFileSync(fDigest.indexFile), priorDigestIndex);
});

test('Antigravity producer-log index fails closed without writing when a log fails to open', () => {
  const fAbsent = fixture('live-open-absent');
  const denyOpen = () => {
    throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  };

  const absentObserved = patchProducerLogIo(fAbsent.producerLog, { onOpen: denyOpen }, () => observeIndexed(fAbsent));
  assert.match(absentObserved.turnsUnverified, /unable to open producer log .*EACCES/);
  assert.deepEqual(absentObserved.turns, []);
  assert.equal(fs.existsSync(fAbsent.indexFile), false);

  const fSeeded = fixture('live-open-seeded');
  const priorIndex = seedForRescan(fSeeded);
  const seededObserved = patchProducerLogIo(fSeeded.producerLog, { onOpen: denyOpen }, () => observeIndexed(fSeeded));
  assert.match(seededObserved.turnsUnverified, /unable to open producer log .*EACCES/);
  assert.deepEqual(seededObserved.turns, []);
  assert.deepEqual(fs.readFileSync(fSeeded.indexFile), priorIndex);
});

test('Antigravity producer-log index fails closed without writing when an opened log is not a regular file', () => {
  const f = fixture('live-nonregular');
  const priorIndex = seedForRescan(f);

  const observed = patchProducerLogIo(
    f.producerLog,
    {
      onFstat({ fstatIndex, stat }) {
        if (fstatIndex === 0) return { ...stat, isFile: () => false };
        return stat;
      },
    },
    () => observeIndexed(f),
  );

  assert.match(observed.turnsUnverified, /must be a regular file/);
  assert.deepEqual(observed.turns, []);
  assert.deepEqual(fs.readFileSync(f.indexFile), priorIndex);
});
