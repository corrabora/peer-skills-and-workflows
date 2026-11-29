// The evidence commands' Git boundary: refuse inherited routing to another
// repository, then run Git in the checkout with optional locks disabled.
//
// Output that a caller parses in memory is bounded by `PARSED_OUTPUT_LIMIT`;
// output retained as a raw artifact streams straight to its file descriptor
// and has no size bound here. Every failure carries a stable `code`, the Git
// command and, where one exists, the underlying cause.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Variables that would make Git read another repository, work tree, index or object store.
const ROUTING_VARIABLES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
];

/**
 * The most output, in bytes, that one Git stream a caller must parse in
 * memory may hold: a status, listing, object ID or hash list, or the standard
 * error of any command. A raw artifact is never read through this bound.
 */
export const PARSED_OUTPUT_LIMIT = 16 * 1024 * 1024;

/** Thrown when Git routing is inherited. */
export const GIT_ROUTING_INHERITED = 'git-routing-inherited';
/** Thrown when the Git process cannot start or be observed; `cause` is the spawn error. */
export const GIT_SPAWN = 'git-spawn';
/** Thrown when a parsed stream exceeds `PARSED_OUTPUT_LIMIT`; `cause` is the spawn error. */
export const GIT_OUTPUT_LIMIT = 'git-output-limit';
/** Thrown when Git ends with a nonzero status or a signal; `status`, `signal` and `stderr` are attached. */
export const GIT_EXIT = 'git-exit';
/** Thrown when Git does not understand `--path-format=absolute`, which needs Git 2.31 or later. */
export const GIT_UNSUPPORTED = 'git-unsupported';

/** Status arguments: porcelain v1, NUL-delimited, every untracked file and every submodule change. */
export const STATUS_ARGUMENTS = Object.freeze([
  'status',
  '--porcelain=v1',
  '-z',
  '--untracked-files=all',
  '--ignore-submodules=none',
]);
/** Arguments listing ignored untracked paths, a wholly ignored directory as one entry, NUL-delimited. */
export const IGNORED_ARGUMENTS = Object.freeze([
  'ls-files',
  '--others',
  '--ignored',
  '--exclude-standard',
  '--directory',
  '-z',
]);

/** Throw `git-routing-inherited` when `env` routes Git elsewhere; evidence never honors or silently drops it. */
export function refuseInheritedRouting(env) {
  const inherited = ROUTING_VARIABLES.filter((name) => Object.hasOwn(env, name));
  if (!inherited.length) return;
  throw Object.assign(new Error(`unset inherited Git routing variables before capture: ${inherited.join(', ')}`), {
    code: GIT_ROUTING_INHERITED,
  });
}

const command = (args) => `git ${args.join(' ')}`;
const gitEnvironment = (env) => ({ ...env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' });

/** The failure for a spawn result whose `error` is set: an output limit, or the inability to run Git. */
function spawnFailure(args, root, error, stream) {
  if (error.code === 'ENOBUFS')
    return Object.assign(
      new Error(
        `${command(args)} in ${root} produced more than ${PARSED_OUTPUT_LIMIT} bytes on its ${stream} stream, ` +
          'which the evidence command must hold in memory to read; reduce that output ' +
          '(for example, by removing stray untracked or ignored paths it lists) and capture again',
        { cause: error },
      ),
      { code: GIT_OUTPUT_LIMIT, command: command(args), cwd: root, stream, limit: PARSED_OUTPUT_LIMIT },
    );
  return Object.assign(new Error(`cannot run ${command(args)} in ${root}: ${error.message}`, { cause: error }), {
    code: GIT_SPAWN,
    command: command(args),
    cwd: root,
  });
}

/** The `git-exit` failure for a spawn `result` of `args` in `root` that ended with a nonzero status or a signal. */
export function gitExitFailure(root, args, result) {
  const stderr = Buffer.isBuffer(result.stderr) ? result.stderr.toString('utf8') : (result.stderr ?? '');
  const detail = stderr.trim() || (result.signal ? `signal ${result.signal}` : `status ${result.status}`);
  return Object.assign(new Error(`${command(args)} failed in ${root}: ${detail}`), {
    code: GIT_EXIT,
    command: command(args),
    cwd: root,
    status: result.status ?? null,
    signal: result.signal ?? null,
    stderr,
  });
}

/**
 * Run Git in `root`, with optional standard `input`, holding its output in
 * memory under `PARSED_OUTPUT_LIMIT`; returns the spawn result, throwing
 * `git-spawn` when Git cannot start and `git-output-limit` when a stream
 * exceeds the bound. The caller judges the exit status.
 */
export function runGit(root, args, env, { bytes = false, input } = {}) {
  const result = spawnSync('git', args, {
    cwd: root,
    env: gitEnvironment(env),
    encoding: bytes ? 'buffer' : 'utf8',
    maxBuffer: PARSED_OUTPUT_LIMIT,
    input,
  });
  if (result.error) throw spawnFailure(args, root, result.error, 'output');
  return result;
}

/** Run Git in `root` and return its output without the final newline; a nonzero status throws `git-exit`. */
export function git(root, args, env, { input } = {}) {
  const result = runGit(root, args, env, { input });
  if (result.status !== 0) throw gitExitFailure(root, args, result);
  return result.stdout.replace(/\r?\n$/u, '');
}

/**
 * The refusal for a Git that does not understand `--path-format=absolute`:
 * one older than 2.31 prints the option back and answers the query relative
 * to the working directory, exiting 0, so no exit status shows the problem.
 * It names the command, the requirement and the Git found, as `git version`
 * reports it when that can be asked.
 */
function unsupportedGit(root, args, env) {
  let found = 'the Git on PATH';
  try {
    const version = runGit(root, ['version'], env);
    if (version.status === 0 && version.stdout.trim()) found = version.stdout.trim();
  } catch {
    // The version only adds detail; the refusal stands without it.
  }
  return Object.assign(
    new Error(
      `${command(args)} in ${root} needs Git 2.31 or later, which understands --path-format=absolute; ` +
        `found ${found}; install a newer Git and run the command again`,
    ),
    { code: GIT_UNSUPPORTED, command: command(args), cwd: root },
  );
}

/**
 * The absolute path Git names for `query`, the arguments of one `rev-parse`
 * path query such as `['--git-dir']`, without its final newline. Throws
 * `git-unsupported` when the answer is not an absolute path, which is how an
 * older Git shows that it did not understand the option, and so before the
 * caller uses it; `git-spawn`, `git-exit` and `git-output-limit` as `git` does.
 */
export function gitAbsolutePath(root, query, env) {
  const args = ['rev-parse', '--path-format=absolute', ...query];
  const output = git(root, args, env);
  if (!path.isAbsolute(output)) throw unsupportedGit(root, args, env);
  return output;
}

/** Exact Git output bytes, including trailing newlines and NUL-delimited paths, under the parsed-output bound. */
export function gitBytes(root, args, env) {
  const result = runGit(root, args, env, { bytes: true });
  if (result.status !== 0) throw gitExitFailure(root, args, result);
  return result.stdout;
}

/**
 * Run Git in `root` with its standard output written directly to `file`,
 * which must not exist yet, so the retained bytes are complete whatever their
 * size; returns the byte count written. Standard error is still read in
 * memory under `PARSED_OUTPUT_LIMIT`. Throws `git-spawn`, `git-output-limit`
 * or `git-exit` as the in-memory forms do; after a failure the file holds
 * whatever Git wrote before it stopped, for the caller to discard or report.
 */
export function gitToFile(root, args, env, file) {
  const descriptor = fs.openSync(file, 'wx');
  let result;
  try {
    result = spawnSync('git', args, {
      cwd: root,
      env: gitEnvironment(env),
      stdio: ['ignore', descriptor, 'pipe'],
      encoding: 'buffer',
      maxBuffer: PARSED_OUTPUT_LIMIT,
    });
    // The child has exited, so its writes to the descriptor are complete.
    // Flushing them establishes that this streamed artifact reached storage
    // on this host; only the streamed Git artifacts are flushed, the record's
    // other files and its directory are not, so a published record's
    // durability under a host crash is not established (see the Limits of
    // docs/guidance/evidence-records.md).
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  if (result.error) throw spawnFailure(args, root, result.error, 'standard error');
  if (result.status !== 0) throw gitExitFailure(root, args, result);
  return fs.statSync(file).size;
}
