// Where a capture may write and whether a store can be used. The checkout-root
// store is the only output location inside a checkout, must be ignored by Git
// and must not be a link; any other store lies outside the checkout and its
// Git storage. Benign aliases among a location's ancestors, such as macOS
// /tmp, are resolved rather than refused. A store `select` reads must exist,
// be a directory and be listable and searchable.
import fs from 'node:fs';
import path from 'node:path';
import { gitAbsolutePath, gitExitFailure, refuseInheritedRouting, runGit } from './git.mjs';
import { linkedInputTargets } from './input-links.mjs';

/** The default store's name at the checkout root. */
export const DEFAULT_STORE = '.verification-logs';

function storeLocationRefusal(message, options) {
  return Object.assign(new Error(message, options), { code: 'store-location' });
}

/**
 * The refusal for a path whose examination failed for a reason other than
 * being absent, naming the path and the cause; `error` is kept as its `cause`.
 */
function unexaminable(location, error) {
  return storeLocationRefusal(
    `cannot examine ${location}: ${error.code ?? error.message}; check the location and its permissions`,
    { cause: error },
  );
}

/** The canonical form of `location`, which need not exist yet: its nearest existing ancestor's real path plus the rest. */
function canonical(location) {
  const rest = [];
  let current = path.resolve(location);
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...rest.reverse());
    } catch (error) {
      if (error.code !== 'ENOENT') throw unexaminable(current, error);
      const parent = path.dirname(current);
      if (parent === current) throw error;
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

/** Whether canonical `inner` is `outer` or lies beneath it. */
function within(outer, inner) {
  const relative = path.relative(outer, inner);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function checkDefault(root, store, env) {
  let stat = null;
  try {
    stat = fs.lstatSync(store);
  } catch (error) {
    if (error.code !== 'ENOENT') throw unexaminable(store, error);
  }
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
    throw storeLocationRefusal(`${store} must be a directory in the checkout, not a link or other file`);
  }
  const check = ['check-ignore', '-q', `${DEFAULT_STORE}/`];
  const ignored = runGit(root, check, env);
  if (ignored.status === 1) {
    throw Object.assign(
      new Error(`${DEFAULT_STORE}/ is not ignored by Git; add /${DEFAULT_STORE}/ to the checkout's .gitignore`),
      { code: 'store-not-ignored' },
    );
  }
  if (ignored.status !== 0) throw gitExitFailure(root, check, ignored);
}

/**
 * The refusal for a store location that cannot be used, naming the store and
 * the cause: one that cannot be created, examined, listed or searched, that
 * is not a directory, or where the lock cannot be created. Capture and select
 * share it, so a store either of them cannot use is described the same way.
 * `reason` is the text the message names; `cause`, the error behind it when
 * there is one, is kept as the refusal's `cause`.
 */
export function unusableStore(store, reason, cause) {
  return storeLocationRefusal(
    `cannot use ${store} as a capture store: ${reason}; check --out or the store's permissions`,
    cause === undefined ? undefined : { cause },
  );
}

/**
 * Refuse a store that cannot hold attempts before reading its history. A
 * store that does not exist holds no attempt, so nothing matches; the
 * message tells a mistyped location apart from an empty store. A path that
 * exists but cannot be examined, or is not a directory, is an unusable
 * location rather than a missing one.
 */
export function requireUsableStore(store) {
  let stat;
  try {
    stat = fs.statSync(store);
  } catch (error) {
    if (error.code === 'ENOENT')
      throw Object.assign(new Error(`no capture store exists at ${store}; capture first, or check --out`), {
        code: 'evidence-not-found',
      });
    throw unusableStore(store, error.code ?? error.message, error);
  }
  if (!stat.isDirectory()) throw unusableStore(store, 'not a directory');
  try {
    fs.readdirSync(store);
    // A store that lists but cannot be searched names its attempts and lets
    // none be read.
    fs.accessSync(store, fs.constants.X_OK);
  } catch (error) {
    throw unusableStore(store, error.code ?? error.message, error);
  }
}

/** Inspect an external store without creating it or writing into another checkout. */
function refuseRepositoryOutput(store, env) {
  let existing = store;
  let stat;
  for (;;) {
    try {
      stat = fs.statSync(existing);
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw unexaminable(existing, error);
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      existing = parent;
    }
  }
  if (!stat.isDirectory()) throw storeLocationRefusal(`${existing} is not a directory`);
  // Caller discovery preferences must not conceal a repository containing
  // the output. This probe observes containment rather than their candidate.
  const discoveryEnvironment = { ...env };
  delete discoveryEnvironment.GIT_CEILING_DIRECTORIES;
  delete discoveryEnvironment.GIT_DISCOVERY_ACROSS_FILESYSTEM;
  const result = runGit(existing, ['rev-parse', '--is-inside-work-tree', '--is-inside-git-dir'], discoveryEnvironment);
  if (result.status === 0) {
    if (result.stdout.trim().split(/\r?\n/u).includes('true'))
      throw storeLocationRefusal(
        `${store} is inside a Git work tree or Git storage; choose a store outside repositories`,
      );
    return;
  }
  // Outside a repository is the expected successful boundary observation.
  // Other errors leave containment unknown rather than permitting a write.
  if (result.status !== 128 || !result.stderr.includes('not a git repository'))
    throw storeLocationRefusal(
      `cannot establish whether ${store} is outside repositories: ${result.stderr.trim() || result.status}`,
    );
}

/**
 * Resolve the store for a capture of the checkout at `root`: `out` when given,
 * else the checkout-root store. Throws `store-location` or `store-not-ignored`
 * before anything is created; returns the canonical store path.
 */
export function resolveStore({ root, out, env }) {
  refuseInheritedRouting(env);
  const checkout = fs.realpathSync.native(root);
  const defaultStore = path.join(checkout, DEFAULT_STORE);
  const store = out === undefined ? defaultStore : canonical(out);
  if (store === defaultStore) {
    checkDefault(checkout, store, env);
    return store;
  }
  // A path written inside the checkout names checkout content even when a
  // link inside the checkout would carry it elsewhere.
  const written = path.resolve(out);
  if (within(path.resolve(root), written) || within(checkout, written) || within(checkout, store)) {
    throw storeLocationRefusal(
      `${out} is inside the checkout; use the default ${DEFAULT_STORE}/ store or a location outside it`,
    );
  }
  for (const option of ['--git-dir', '--git-common-dir']) {
    const gitStorage = canonical(gitAbsolutePath(checkout, [option], env));
    if (within(gitStorage, store)) throw storeLocationRefusal(`${out} is inside Git storage at ${gitStorage}`);
  }
  for (const target of linkedInputTargets(checkout, env))
    if (within(target, store))
      throw storeLocationRefusal(`${out} is inside ${target}, which a link in the checkout makes an input`);
  refuseRepositoryOutput(store, env);
  return store;
}
