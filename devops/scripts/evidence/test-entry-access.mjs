// How a test examines a store entry that can block, and what it observes of
// that examination: the examination of a named pipe under a short limit, which
// is reported as blocked only when it ran out of time, and the opens and reads
// of one file.
import fs from 'node:fs';
import path from 'node:path';

/**
 * How long a test lets the examination of a named pipe run. An examination
 * that refuses the entry by its type returns at once; one that opens it blocks
 * until a writer appears, which none will. The limit is short because it
 * decides only that, yet long enough for a child process to start on a loaded
 * machine.
 */
export const FIFO_LIMIT_MS = 15_000;

/**
 * The result of `examine`, which runs a child process on the named pipe
 * described by `entry` under `FIFO_LIMIT_MS`. A child that ran out of time (a
 * `spawnLimited` error carrying `limit`) was blocked opening the pipe, so the
 * failure says so: an examination must refuse the entry by its type without
 * opening it. Any other failure is the examination's own and is rethrown as it
 * is.
 */
export function examineWithoutBlocking(entry, examine) {
  try {
    return examine();
  } catch (error) {
    if (error?.limit === undefined) throw error;
    throw new Error(
      `the examination of ${entry} did not return: it opened the entry and waited for a writer instead of refusing it by type (${error.message})`,
      { cause: error },
    );
  }
}

/**
 * Run `action` while test-local wrappers around `fs.openSync` and
 * `fs.readSync` record every open of `file` with its flags and the bytes
 * read through a descriptor opened on it, delegating the real operations
 * and restoring them whether the action returns or throws.
 */
export function observeEntry(file, action) {
  const real = { openSync: fs.openSync, readSync: fs.readSync };
  const opens = [];
  const descriptors = new Set();
  let bytesRead = 0;
  fs.openSync = function openSync(target, flags, ...rest) {
    const descriptor = real.openSync.call(this, target, flags, ...rest);
    if (path.resolve(String(target)) === file) {
      opens.push(String(flags));
      descriptors.add(descriptor);
    }
    return descriptor;
  };
  fs.readSync = function readSync(descriptor, ...rest) {
    const count = real.readSync.call(this, descriptor, ...rest);
    if (descriptors.has(descriptor)) bytesRead += count;
    return count;
  };
  let outcome;
  try {
    outcome = { value: action() };
  } catch (error) {
    outcome = { error };
  } finally {
    Object.assign(fs, real);
  }
  return { ...outcome, opens, bytesRead };
}
