// Retain raw Git observations. Status uses porcelain v1 with NUL-delimited paths;
// the staged diff is binary-capable, with external diff and text conversion disabled.
// Each observation streams from Git straight into its artifact file, so a
// large candidate is retained completely rather than bounded by memory.
import fs from 'node:fs';
import path from 'node:path';
import { STATUS_ARGUMENTS, gitToFile } from './git.mjs';

const STAGED_DIFF = ['diff', '--cached', '--binary', '--no-color', '--no-ext-diff', '--no-textconv'];
/** Record-relative POSIX paths of the retained Git observations. */
export const STATUS_BEFORE_FILE = 'git/status-before.txt';
export const STATUS_AFTER_FILE = 'git/status-after.txt';
export const STAGED_DIFF_FILE = 'git/staged.diff';

/** Capture start observations before running checks; a failure stops the attempt, with its cause. */
export function retainGitBefore(root, directory, env) {
  fs.mkdirSync(path.join(directory, 'git'));
  gitToFile(root, STATUS_ARGUMENTS, env, path.join(directory, STATUS_BEFORE_FILE));
  gitToFile(root, STAGED_DIFF, env, path.join(directory, STAGED_DIFF_FILE));
  return {
    beforeStatus: { path: STATUS_BEFORE_FILE, available: true },
    stagedDiff: { path: STAGED_DIFF_FILE, available: true },
  };
}

/** Retain the after status, or an explicit unavailability reason for an invalid candidate. */
export function retainGitAfter(root, directory, env) {
  const file = path.join(directory, STATUS_AFTER_FILE);
  try {
    gitToFile(root, STATUS_ARGUMENTS, env, file);
    return { path: STATUS_AFTER_FILE, available: true };
  } catch (error) {
    // Whatever Git wrote before failing is replaced by the reason, so the
    // artifact never looks like a complete observation.
    fs.writeFileSync(file, `unavailable: ${error.message}\n`);
    return { path: STATUS_AFTER_FILE, available: false, reason: error.message };
  }
}
