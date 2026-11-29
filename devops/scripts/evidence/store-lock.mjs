// Serialize one checkout's captures in a store without PID-based lock stealing.
//
// The lock is the fifth parsed file of a store: a compact JSON owner record,
// created exclusively and read back at acquisition, to describe a holder, and
// at release, to verify ownership. Like the four attempt files it is held to
// `METADATA_FILE_LIMIT` at its writer and at both readers: the writer checks
// the exact bytes it would store before the entry exists, and each reader
// admits the entry by type before opening it, so a directory, link or special
// file is never followed or opened, observes at most one byte more than the
// bound before converting or decoding anything, and decodes the in-bound
// bytes by the shared strict rule. Admission is judged before the read;
// nothing here detects an entry replaced between the two.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { isLineUnsafe } from '../../../tools/lib/display-safety.mjs';
import { METADATA_FILE_LIMIT, METADATA_TOO_LARGE, readMetadataValue } from './metadata-files.mjs';
import { lockName } from './store-history.mjs';
import { unusableStore } from './store-location.mjs';

/** Release found the lock entry gone; `withStoreLock` attaches a completed run's value as `result`. */
export const STORE_LOCK_MISSING = 'store-lock-missing';
/** Release found another owner, or an entry that is not an in-bound lock record, and left it in place; a completed run's value is attached likewise. */
export const STORE_LOCK_CHANGED = 'store-lock-changed';

/** Release confirmed this capture's ownership but could not remove the lock; the filesystem error is the `cause`, and a completed run's value is attached likewise. */
export const STORE_LOCK_UNLINK = 'store-lock-unlink';

const MANUAL_RECOVERY = 'inspect the lock file and the store for another owner, then recover it manually';
// The removal failed, so whether the entry is still there is not assumed.
const UNLINK_RECOVERY =
  'inspect the lock and the store, independently establish that no capture of this checkout remains active, ' +
  'and only then remove any remaining lock';
// What both readers say about in-bound bytes that are not valid UTF-8 or not
// one JSON value. The sentence is fixed: the decoder's own message can quote
// the refused bytes, line breaks and control characters included, and these
// diagnostics are one line each. The decoder's error is kept as the cause.
const UNDECODABLE = 'cannot be decoded as UTF-8 JSON';

/** The exact bytes the writer stores for `owner`: compact JSON and a final newline, as UTF-8. */
export function serializeLockRecord(owner) {
  return Buffer.from(`${JSON.stringify(owner)}\n`, 'utf8');
}

/**
 * Create `file` exclusively, mode 0600, holding `owner`'s record, after
 * checking that its exact serialized bytes fit the bound; nothing is created
 * when they do not. Returns the byte count. An existing entry of any type
 * fails the creation with `EEXIST`, as the exclusive open reports it.
 */
export function createStoreLock(file, owner) {
  const bytes = serializeLockRecord(owner);
  if (bytes.length > METADATA_FILE_LIMIT)
    throw Object.assign(
      new Error(
        `${path.basename(file)} would hold ${bytes.length} bytes, more than the ${METADATA_FILE_LIMIT}-byte bound ` +
          `for parsed metadata, so no lock was created and no capture started: ${file}`,
      ),
      { code: METADATA_TOO_LARGE, file, bytes: bytes.length, limit: METADATA_FILE_LIMIT },
    );
  const descriptor = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(descriptor, bytes);
  } finally {
    fs.closeSync(descriptor);
  }
  return bytes.length;
}

/** What a directory entry is when it is not a regular file, for a diagnostic. */
function entryKind(stat) {
  if (stat.isDirectory()) return 'a directory';
  if (stat.isSymbolicLink()) return 'a symbolic link';
  if (stat.isFIFO()) return 'a FIFO';
  if (stat.isSocket()) return 'a socket';
  if (stat.isCharacterDevice() || stat.isBlockDevice()) return 'a device';
  return 'not a regular file';
}

/**
 * The lock entry at `file`, read as both consumers read it: `{ missing }`
 * when there is no entry, `{ record }` with the decoded owner record, or
 * `{ reason, cause }` with what could not be established and the error
 * behind it, where one exists. The entry is admitted by `lstat` as a regular
 * non-link file before it is opened, read through the bounded reader, and
 * decoded only when it is within the bound, by the shared strict rule.
 */
function readLockRecord(file) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return { missing: true };
    return { reason: `cannot be examined (${error.code ?? error.message})`, cause: error };
  }
  if (!stat.isFile())
    return { reason: `is ${entryKind(stat)}, not a regular file; it was not followed, opened or read` };
  const read = readMetadataValue(file);
  if (read.kind === 'unreadable') {
    if (read.error.code === 'ENOENT') return { missing: true };
    return { reason: `cannot be read (${read.error.code ?? read.error.message})`, cause: read.error };
  }
  if (read.kind === 'too-large')
    return {
      reason: `holds more than ${METADATA_FILE_LIMIT} bytes, the bound for parsed metadata; it was not decoded`,
    };
  if (read.kind === 'undecodable') return { reason: UNDECODABLE, cause: read.error };
  return { record: read.value };
}

function release(file, token) {
  const { missing, record, reason, cause } = readLockRecord(file);
  // The lock owner does not know whether the run published anything: the
  // caller that holds a completed result reports the publication itself.
  if (missing)
    throw Object.assign(
      new Error(
        `capture lock disappeared before release at ${file}; capture ordering for this checkout is unverified: ` +
          'inspect the store for another owner before acting on retained evidence, and rely on a completed record ' +
          'only after ordinary selection and validation',
      ),
      { code: STORE_LOCK_MISSING },
    );
  // An entry that is not a readable, in-bound lock record cannot establish an
  // owner, so it is treated like a changed owner: left in place for manual
  // recovery, with the cause of the failure kept.
  if (reason !== undefined)
    throw Object.assign(
      new Error(
        `capture lock at ${file} ${reason}; its owner cannot be established, so the lock is left in place: ` +
          MANUAL_RECOVERY,
        cause ? { cause } : undefined,
      ),
      { code: STORE_LOCK_CHANGED },
    );
  if (record?.token !== token)
    throw Object.assign(new Error(`capture lock ownership changed at ${file}; manual recovery is required`), {
      code: STORE_LOCK_CHANGED,
    });
  try {
    fs.unlinkSync(file);
  } catch (error) {
    throw Object.assign(
      new Error(
        `capture lock at ${file} is this capture's own but could not be removed ` +
          `(${error.code ?? error.message}): ${UNLINK_RECOVERY}`,
        { cause: error },
      ),
      { code: STORE_LOCK_UNLINK },
    );
  }
}

/** The lock file serializing captures of the canonical `checkout` in `store`. */
export function storeLockFile(store, checkout) {
  const key = createHash('sha256').update(checkout).digest('hex');
  return path.join(store, lockName(key));
}

const NO_OWNER_RECORD = 'an owner that cannot be established: the lock does not hold an owner record';

/** Whether `text` holds a character that is line-unsafe in a line-oriented diagnostic. */
function holdsLineUnsafeCharacter(text) {
  for (const character of text) if (isLineUnsafe(character.codePointAt(0))) return true;
  return false;
}

/**
 * A description of the lock's recorded owner, read without changing the
 * lock, as `{ description, cause }`: `cause` is the error the one read kept
 * when the entry could not be examined, read or decoded, and is absent
 * otherwise. Owner details are shown only from a decoded non-array object
 * whose `pid` is a positive safe integer and whose `host` is a nonempty
 * string; `createdAt` is shown only when it is a nonempty string, and an
 * absent or wrongly typed time is omitted while the usable details remain. A
 * displayed `host` or `createdAt` holding a line-unsafe character makes the
 * whole description the unknown-owner one instead, so decoded content cannot
 * forge diagnostic lines; the entry keeps its bytes for manual inspection.
 * Other members are not examined here, and release keeps its own token rule.
 */
function describeOwner(file) {
  const { missing, record, reason, cause } = readLockRecord(file);
  const unknown = (description) => ({ description, ...(cause === undefined ? {} : { cause }) });
  if (missing) return unknown('an owner that cannot be established: the lock disappeared while it was being examined');
  if (reason !== undefined) return unknown(`an owner that cannot be established: the lock ${reason}`);
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return unknown(NO_OWNER_RECORD);
  const { pid, host, createdAt } = record;
  if (!Number.isSafeInteger(pid) || pid <= 0 || typeof host !== 'string' || host === '')
    return unknown(NO_OWNER_RECORD);
  const since = typeof createdAt === 'string' && createdAt !== '' ? createdAt : null;
  if (holdsLineUnsafeCharacter(host) || (since !== null && holdsLineUnsafeCharacter(since)))
    return unknown(NO_OWNER_RECORD);
  return { description: `pid ${pid} on host ${host}${since === null ? '' : ` since ${since}`}` };
}

/**
 * Run with an exclusive lock; interrupted holders require explicit recovery.
 * A held lock is reported with its recorded owner, or with why no owner can
 * be established, keeping the error behind that as the `cause` where the
 * read kept one, and never taken over on the basis of its age, type,
 * size or process identifier. An owner record that would exceed the bound is
 * refused (`metadata-too-large`) before any lock exists and before `run`
 * starts. When `run` completed but the lock had already disappeared
 * (`store-lock-missing`), or its owner had changed or its entry could no
 * longer be read as an in-bound lock record (`store-lock-changed`, lock left
 * in place), or its ownership was confirmed but removing it failed
 * (`store-lock-unlink`, with the filesystem error as `cause`; the lock may
 * remain), the thrown error carries the completed value as `result`; a
 * failure of `run` is thrown with the lock failure instead, as an
 * `AggregateError` of both, with no result.
 */
export function withStoreLock(store, checkout, run) {
  const canonical = fs.realpathSync.native(checkout);
  const file = storeLockFile(store, canonical);
  const owner = {
    checkout: canonical,
    pid: process.pid,
    host: hostname(),
    createdAt: new Date().toISOString(),
    token: randomUUID(),
  };
  try {
    createStoreLock(file, owner);
  } catch (error) {
    // An oversized owner record keeps its own refusal; any other creation
    // failure besides a held lock means the store cannot take a lock at all.
    if (error.code === METADATA_TOO_LARGE) throw error;
    if (error.code !== 'EEXIST') throw unusableStore(store, error.code ?? error.message, error);
    const { description, cause } = describeOwner(file);
    throw Object.assign(
      new Error(
        `capture store is locked at ${file} by ${description}; ` +
          'establish that this owner has ended before removing the lock explicitly',
        cause === undefined ? undefined : { cause },
      ),
      { code: 'store-locked' },
    );
  }
  let value;
  let failure;
  try {
    value = run();
  } catch (error) {
    failure = error;
  }
  try {
    release(file, owner.token);
  } catch (error) {
    if (failure) throw new AggregateError([failure, error], 'capture and lock cleanup both failed', { cause: error });
    error.result = value;
    throw error;
  }
  if (failure) throw failure;
  return value;
}
