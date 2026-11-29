// Identify the checkout's HEAD and staged tree without refreshing its index.
// write-tree may add tree objects; its index/cache-tree writes use a private copy.
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { STATUS_ARGUMENTS, git, gitAbsolutePath, refuseInheritedRouting } from './git.mjs';

// Kinds of work outside the staged candidate; an unmerged path is unstaged.
const UNSTAGED = 'unstaged';
const UNTRACKED = 'untracked';
// Flagged tracked paths whose working content or tracked executable bit differs
// from the index, or whose working state cannot be compared with the index.
const HIDDEN = 'hidden';
const REGULAR_FILE = /^100(?:644|755)$/u;

/**
 * Working-tree alignment problems grouped by kind.
 * With optional locks disabled, status refreshes stat data only in memory and
 * never rewrites the index.
 */
function misalignedPaths(root, env) {
  const output = git(root, STATUS_ARGUMENTS, env);
  const found = { [UNSTAGED]: [], [UNTRACKED]: [], [HIDDEN]: hiddenPaths(root, env) };
  const entries = output.split('\0');
  const RENAME_OR_COPY = new Set(['R', 'C']);
  for (let at = 0; at < entries.length; at++) {
    const entry = entries[at];
    if (!entry) continue;
    const [index, tree] = entry.slice(0, 2);
    const file = entry.slice(3);
    // A rename or copy in either column is followed by its origin path as the
    // next NUL-terminated field, which is never a status record of its own.
    const origin = RENAME_OR_COPY.has(index) || RENAME_OR_COPY.has(tree) ? entries[++at] : null;
    if (index === '?' && tree === '?') found[UNTRACKED].push(file);
    else if (tree !== ' ') found[UNSTAGED].push(file);
    // A work-tree rename's origin left the working tree without an entry of
    // its own, so it is misaligned too. A copy's origin is either unchanged or
    // reported separately, and a staged rename's origin is in the index.
    if (tree === 'R' && origin) found[UNSTAGED].push(origin);
  }
  return found;
}

// The owner-executable bit, which Git records as mode 100755 when it tracks modes.
const OWNER_EXECUTABLE = 0o100;

/**
 * Entries flagged assume-unchanged (a lowercase `ls-files -v` tag) or
 * skip-worktree (`S`), which status does not compare, whose working file
 * hashes differently from the index or cannot be hashed as a regular file.
 * When Git's effective `core.fileMode` is true, which it is when unset, a
 * working file whose owner-executable bit disagrees with the index mode is
 * hidden too, as status would report it for an unflagged path.
 * Hashing applies the path's filters and writes no object; the flags stay set.
 */
function hiddenPaths(root, env) {
  const flagged = [];
  for (const entry of git(root, ['ls-files', '-v', '-s', '-z'], env).split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    const [tag, mode, object] = entry.slice(0, tab).split(' ');
    if (tag === 'S' || tag !== tag.toUpperCase()) flagged.push({ file: entry.slice(tab + 1), mode, object });
  }
  const hidden = [];
  const comparable = [];
  for (const entry of flagged) {
    let stat = null;
    try {
      stat = fs.lstatSync(path.join(root, entry.file));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (stat?.isFile() && REGULAR_FILE.test(entry.mode) && !entry.file.includes('\n'))
      comparable.push({ ...entry, executable: (stat.mode & OWNER_EXECUTABLE) !== 0 });
    else hidden.push(entry.file);
  }
  if (comparable.length) {
    const input = comparable.map(({ file }) => `${file}\n`).join('');
    const hashes = git(root, ['hash-object', '--stdin-paths'], env, { input }).split('\n');
    const tracksMode =
      git(root, ['config', '--type=bool', '--default', 'true', '--get', 'core.fileMode'], env) === 'true';
    comparable.forEach(({ file, object, mode, executable }, index) => {
      if (hashes[index] !== object || (tracksMode && executable !== (mode === '100755'))) hidden.push(file);
    });
  }
  return hidden.sort();
}

/** A refusal naming every path outside the staged candidate, by kind. */
function refuseMisaligned(found) {
  const problems = Object.entries(found)
    .filter(([, files]) => files.length)
    .map(([kind, files]) => `${kind}: ${files.join(', ')}`);
  if (!problems.length) return;
  const error = new Error(
    `the working tree differs from the staged candidate (${problems.join('; ')}); ` +
      'stage or remove these changes, or capture from a checkout whose working tree matches its index',
  );
  error.code = 'candidate-misaligned';
  error.paths = found;
  throw error;
}

/**
 * Identify the current candidate, leaving the checkout's index bytes alone.
 * Throws `candidate-misaligned` when unstaged, untracked or hidden flagged
 * paths mean the working tree is not, or cannot be shown to be, the staged
 * candidate. The private copy of the index is made under `indexCopyParent`,
 * the operating system's temporary directory unless the caller names another.
 */
export function candidateIdentity(root, { env = process.env, indexCopyParent = tmpdir() } = {}) {
  refuseInheritedRouting(env);
  refuseMisaligned(misalignedPaths(root, env));
  const head = git(root, ['rev-parse', '--verify', 'HEAD'], env);
  const index = gitAbsolutePath(root, ['--git-path', 'index'], env);
  const scratch = fs.mkdtempSync(path.join(indexCopyParent, 'peer-evidence-index-'));
  try {
    const copy = path.join(scratch, 'index');
    fs.copyFileSync(index, copy);
    const tree = git(root, ['write-tree'], { ...env, GIT_INDEX_FILE: copy });
    return { head, tree };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
