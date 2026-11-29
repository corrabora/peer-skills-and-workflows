// A store's observed capture history: every attempt, complete or not, and the
// order allocated to them while the checkout's capture lock is held.
//
// An attempt is a `capture-*` directory. It is complete only when published
// (no `.partial` suffix) with a record; otherwise it is incomplete, whether
// still running, interrupted or left by a failed publication. Its identity
// comes from the record or, for an incomplete attempt, from the attempt file
// written before any check ran. An attempt whose identity cannot be read is
// unidentified. Only an unpublished attempt may stay unidentified; a published
// entry that is unidentified is refused, unless it left the store while the
// history was being read.
import fs from 'node:fs';
import path from 'node:path';
import { bytesDigest, RECORD_FILE } from './artifacts.mjs';
import { METADATA_FILE_LIMIT, readMetadataValue } from './metadata-files.mjs';
import { unusableStore } from './store-location.mjs';

/** Written into an attempt before its checks run, naming what it will prove. */
export const ATTEMPT_FILE = 'attempt.json';
/** Terminal metadata for an observed failure; its output remains unpublished. */
export const ABORT_FILE = 'aborted.json';
/** The schema name and version an abort record is written with and accepted under. */
export const ABORT_SCHEMA = 'verification-abort';
export const ABORT_VERSION = 1;
/** Suffix of an attempt directory that has not been published. */
export const PARTIAL_SUFFIX = '.partial';
// Every entry a capture adds to a store, attempt or lock, starts with this.
const PREFIX = 'capture-';
const LOCK_SUFFIX = '.lock';
const LOCK_NAME = new RegExp(`^${PREFIX}[0-9a-f]{64}\\${LOCK_SUFFIX}$`, 'u');
const UNPUBLISHED_NAME = new RegExp(`^${PREFIX}([0-9]{6,})-.+\\${PARTIAL_SUFFIX}$`, 'u');
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const SELECTION_DIGEST = /^sha256:[0-9a-f]{64}$/u;

/** The published name of attempt `sequence`, made unique by `unique`; unpublished, it adds `PARTIAL_SUFFIX`. */
export function attemptName(sequence, unique) {
  return `${PREFIX}${String(sequence).padStart(6, '0')}-${unique}`;
}

/**
 * The sequence in `name` when it has the form `attemptName` writes for an
 * unpublished attempt, a safe integer of 1 or more; null for any other name.
 */
function unpublishedSequence(name) {
  const digits = UNPUBLISHED_NAME.exec(name)?.[1];
  const sequence = digits === undefined ? 0 : Number(digits);
  return Number.isSafeInteger(sequence) && sequence >= 1 ? sequence : null;
}

/** The name of the lock entry for the checkout whose key is `key`, 64 lowercase hexadecimal digits. */
export function lockName(key) {
  return `${PREFIX}${key}${LOCK_SUFFIX}`;
}

function storeError(code, message, options) {
  return Object.assign(new Error(message, options), { code });
}

/**
 * What to do about a completed entry that cannot be used. The refusal blocks
 * every later capture and selection in the store, so it names the way out.
 */
const STORE_RECORD_NEXT_STEP =
  'inspect the entry, then move it out of the store or capture into another --out; ' +
  'capture and select refuse this store until then';

/** The `store-record-*` refusal of `code` for a completed entry, naming the next step. */
function storeRecordRefusal(code, message, options) {
  return storeError(code, `${message}; ${STORE_RECORD_NEXT_STEP}`, options);
}

/**
 * The decoded value and its exact bytes from a regular, unlinked file in
 * `directory`. Undefined means the file is absent, including when either the
 * type check or the read fails with `ENOENT`. Every decoded value, `null`
 * included, belongs to a present file. At most one byte more than the
 * metadata bound is read. A file beyond that bound is refused
 * (`store-record-too-large`) before decoding. Invalid UTF-8 or JSON is refused
 * (`store-record-unreadable`) with the decoder's error as the cause.
 */
function readStoreFile(directory, name) {
  const file = path.join(directory, name);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink())
    throw storeError('store-record-type', `capture file is not a regular file: ${file}`);
  const read = readMetadataValue(file);
  if (read.kind === 'unreadable' && read.error?.code === 'ENOENT') return undefined;
  if (read.kind === 'too-large')
    throw storeError(
      'store-record-too-large',
      `capture file holds more than ${METADATA_FILE_LIMIT} bytes, the bound for parsed metadata, and was not decoded: ${file}`,
    );
  if (read.kind !== 'value')
    throw storeError('store-record-unreadable', `capture file is unreadable: ${file}`, { cause: read.error });
  return read;
}

/** The ordering and candidate fields shared by records and attempt files, or null when unusable. */
function identityOf(value) {
  if (
    !Number.isSafeInteger(value?.sequence) ||
    value.sequence < 1 ||
    typeof value.checkout !== 'string' ||
    !value.checkout.trim() ||
    typeof value.head !== 'string' ||
    !OBJECT_ID.test(value.head) ||
    typeof value.indexTree !== 'string' ||
    !OBJECT_ID.test(value.indexTree) ||
    typeof value.selectionDigest !== 'string' ||
    !SELECTION_DIGEST.test(value.selectionDigest)
  )
    return null;
  const { checkout, sequence, head, indexTree, selectionDigest } = value;
  return { checkout, sequence, head, indexTree, selectionDigest };
}

/**
 * The refusal for an unidentified published entry, naming it and the reason
 * its identity is unavailable. Publication has ended, so the store refuses
 * the entry like an unreadable record.
 */
function unidentifiedPublished(directory, reason) {
  return storeRecordRefusal(
    'store-record-unreadable',
    `unidentified capture entry, whose identity cannot be read: ${directory}${reason ? ` (${reason})` : ''}`,
  );
}

/**
 * Whether an unidentified published entry has left the store since it was
 * listed. A recorded read failure still needs to be reported. Without one,
 * only `ENOENT` establishes that the entry is gone.
 */
function hasLeftStore(directory, readFailure) {
  if (readFailure !== undefined) return false;
  try {
    fs.lstatSync(directory);
    return false;
  } catch (error) {
    return error.code === 'ENOENT';
  }
}

/**
 * A published attempt's decoded record and the bytes that produced it, or
 * undefined when the file is absent. The caller applies the falsy-record rule.
 * A record that cannot be read is refused with the next step; the same failures
 * in an abort record or an attempt file leave the attempt unidentified, so
 * those keep the plain message as their reason.
 */
function readCompletedRecord(directory) {
  try {
    return readStoreFile(directory, RECORD_FILE);
  } catch (error) {
    if (typeof error.code !== 'string' || !error.code.startsWith('store-record-')) throw error;
    throw storeRecordRefusal(error.code, error.message, error.cause === undefined ? undefined : { cause: error.cause });
  }
}

function observedAbort(directory) {
  let read;
  try {
    read = readStoreFile(directory, ABORT_FILE);
  } catch (error) {
    // An abort record that cannot be read or decoded, or exceeds the metadata
    // bound, leaves the attempt unidentified, with the reason kept.
    return { identity: null, abort: null, readFailure: error.message };
  }
  // Only absence means no abort record. Every present value, `null` included,
  // is an abort record whose shape is judged here.
  if (read === undefined) return null;
  const { value } = read;
  const identity = identityOf(value);
  const valid =
    typeof value === 'object' &&
    value !== null &&
    value.schema === ABORT_SCHEMA &&
    value.version === ABORT_VERSION &&
    identity !== null &&
    value.error !== null &&
    typeof value.error === 'object' &&
    (value.error.code === null || typeof value.error.code === 'string') &&
    typeof value.error.message === 'string';
  if (valid) return { identity, abort: value };
  return { identity: null, abort: null, reason: `${ABORT_FILE} does not hold a valid abort record` };
}

/**
 * Every attempt in `store`: { directory, complete, record, identity }. A
 * complete entry also carries `recordDigest`, hashed from the same admitted
 * bytes as its decoded record. A complete record without valid scope or order
 * throws. An unidentified published entry also throws unless it has left the
 * store since the listing, in which case it is omitted. An unidentified
 * unpublished attempt has `identity: null` and a display `reason`.
 */
export function captureAttempts(store) {
  const attempts = [];
  let entries;
  try {
    entries = fs.readdirSync(store, { withFileTypes: true });
  } catch (error) {
    // A store that cannot be listed has no readable history: its location
    // is unusable, which is not a fault of any attempt in it.
    throw unusableStore(store, error.code ?? error.message, error);
  }
  for (const entry of entries) {
    if (!entry.name.startsWith(PREFIX)) continue;
    if (LOCK_NAME.test(entry.name) && entry.isFile()) continue;
    if (!entry.isDirectory())
      throw storeRecordRefusal(
        'store-record-type',
        `capture entry is not a real directory: ${path.join(store, entry.name)}`,
      );
    const directory = path.join(store, entry.name);
    const published = !entry.name.endsWith(PARTIAL_SUFFIX);
    const aborted = observedAbort(directory);
    if (aborted !== null) {
      const { identity, abort, readFailure, reason = readFailure } = aborted;
      if (published && identity === null) {
        if (hasLeftStore(directory, readFailure)) continue;
        throw unidentifiedPublished(directory, reason);
      }
      attempts.push({ directory, complete: false, record: null, identity, abort, ...(reason ? { reason } : {}) });
      continue;
    }
    const read = published ? readCompletedRecord(directory) : undefined;
    if (read?.value) {
      const { value: record, bytes } = read;
      const identity = identityOf(record);
      if (!identity)
        throw storeRecordRefusal('store-record-order', `capture record has no valid scope or order: ${directory}`);
      attempts.push({ directory, complete: true, record, identity, recordDigest: bytesDigest(bytes) });
      continue;
    }
    let identity = null;
    let readFailure;
    let reason;
    try {
      const attempt = readStoreFile(directory, ATTEMPT_FILE);
      identity = identityOf(attempt?.value);
      // Fixed text names the file and the condition it failed, never its content.
      if (attempt === undefined) reason = `${ATTEMPT_FILE} is absent`;
      else if (identity === null) reason = `${ATTEMPT_FILE} does not hold a valid capture identity`;
    } catch (error) {
      // An unreadable, undecodable or oversized attempt file leaves the
      // attempt unidentified, not absent; the reason is kept.
      readFailure = error.message;
      reason = readFailure;
    }
    if (published && identity === null) {
      if (hasLeftStore(directory, readFailure)) continue;
      throw unidentifiedPublished(directory, reason);
    }
    attempts.push({ directory, complete: false, record: null, identity, ...(reason ? { reason } : {}) });
  }
  return attempts;
}

/**
 * Next attempt sequence for one checkout; caller owns its store lock. It
 * follows every sequence this checkout's attempts hold, incomplete ones
 * included, and the sequence in the name of every unidentified unpublished
 * attempt, whichever checkout wrote it: its identity may be this checkout's,
 * and a later capture must not share its number. Numbers may
 * therefore skip, and never repeat.
 */
export function nextCaptureSequence(store, checkout) {
  const attempts = captureAttempts(store);
  const previous = [
    ...attempts.filter(({ identity }) => identity?.checkout === checkout).map(({ identity }) => identity.sequence),
    ...attempts
      .filter(({ identity }) => identity === null)
      .map(({ directory }) => unpublishedSequence(path.basename(directory)) ?? 0),
  ];
  const next = Math.max(0, ...previous) + 1;
  if (!Number.isSafeInteger(next)) throw new Error('capture sequence exceeds the supported integer range');
  return next;
}
