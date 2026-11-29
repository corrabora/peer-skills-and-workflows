// Disclose ignored input locations and installed npm metadata outside the staged
// tree. A metadata digest does not establish the contents of installed packages.
import fs from 'node:fs';
import path from 'node:path';
import { bytesDigest } from './artifacts.mjs';
import { IGNORED_ARGUMENTS, gitBytes } from './git.mjs';
import { DEFAULT_STORE } from './store-location.mjs';

const NPM_LOCK = 'node_modules/.package-lock.json';

function installedLock(root) {
  const file = path.join(root, ...NPM_LOCK.split('/'));
  try {
    if (!fs.lstatSync(file).isFile()) return { path: NPM_LOCK, sha256: null, unavailable: 'not a regular file' };
    return { path: NPM_LOCK, sha256: bytesDigest(fs.readFileSync(file)) };
  } catch (error) {
    return { path: NPM_LOCK, sha256: null, unavailable: error.message };
  }
}

/** Ignored locations and the hidden npm lock digest as observed before checks. */
export function inputFacts(root, env) {
  const ignored = gitBytes(root, IGNORED_ARGUMENTS, env)
    .toString('utf8')
    .split('\0')
    .filter((file) => file && file !== DEFAULT_STORE && !file.startsWith(`${DEFAULT_STORE}/`))
    .sort();
  return { ignored, installed: { npmLock: installedLock(root) } };
}
