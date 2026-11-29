// Enumerate and hash evidence artifacts without decoding their bytes or following links.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** The record file, which lists the artifacts and so cannot list itself. */
export const RECORD_FILE = 'record.json';
/** The attempt directory holding each check's raw streams and the suite log. */
export const LOGS_DIRECTORY = 'logs';
/** The runner's own output, as a record-relative path. */
export const SUITE_LOG = `${LOGS_DIRECTORY}/suite.log`;

/** The record-relative path of the file that holds check `name`'s raw `stream`, `stdout` or `stderr`. */
export function checkLog(name, stream) {
  return `${LOGS_DIRECTORY}/${name}.${stream}.log`;
}

/** Whether `error` is the system refusing access: a permission or ownership denial, the only read failure reported as a finding. */
export const isDenied = (error) => error?.code === 'EACCES' || error?.code === 'EPERM';

function collect(directory, relative, inventory) {
  let entries;
  try {
    entries = fs.readdirSync(path.join(directory, relative), { withFileTypes: true });
  } catch (error) {
    if (!isDenied(error)) throw error;
    inventory.unreadable.push({ path: relative.split(path.sep).join('/') || '.', error });
    return;
  }
  for (const entry of entries) {
    const file = path.join(relative, entry.name);
    const posix = file.split(path.sep).join('/');
    if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) inventory.irregular.push(posix);
    else if (entry.isDirectory()) collect(directory, file, inventory);
    else if (posix !== RECORD_FILE) inventory.files.push(posix);
  }
}

/**
 * Every file under `directory` other than the root record, as sorted
 * record-relative POSIX paths, and separately every entry that is neither a
 * regular file nor a directory, such as a link, which is never followed.
 * A directory the system refuses to list is reported as `unreadable`, with the
 * error, by its record-relative path (`.` for the copy itself); what it holds
 * is not examined.
 */
export function artifactInventory(directory) {
  const inventory = { files: [], irregular: [], unreadable: [] };
  collect(directory, '', inventory);
  inventory.files.sort();
  inventory.irregular.sort();
  inventory.unreadable.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return inventory;
}

// The one spelling of a digest: the algorithm, a colon and lowercase hexadecimal.
const spelled = (hash) => `sha256:${hash.digest('hex')}`;

/** The `sha256:<hex>` digest of `bytes`, a buffer or text hashed as its UTF-8 bytes. */
export function bytesDigest(bytes) {
  return spelled(createHash('sha256').update(bytes));
}

/** The `sha256:<hex>` digest of the exact bytes of record-relative `file`. */
export function artifactDigest(directory, file) {
  const descriptor = fs.openSync(path.join(directory, ...file.split('/')), 'r');
  try {
    const hash = createHash('sha256');
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let count;
    while ((count = fs.readSync(descriptor, chunk, 0, chunk.length, null)) > 0) hash.update(chunk.subarray(0, count));
    return spelled(hash);
  } finally {
    fs.closeSync(descriptor);
  }
}

/** Sorted record-relative POSIX paths and SHA-256 hashes of every other file. */
export function artifactManifest(directory) {
  const { files, irregular, unreadable } = artifactInventory(directory);
  // A capture writes its own artifacts, so one it cannot list stops it with the original error.
  if (unreadable.length) throw unreadable[0].error;
  if (irregular.length)
    throw Object.assign(new Error(`evidence artifact is not a regular file or directory: ${irregular.join(', ')}`), {
      code: 'artifact-type',
    });
  return files.map((file) => ({ path: file, sha256: artifactDigest(directory, file) }));
}
