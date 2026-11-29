import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { candidateIdentity } from './candidate.mjs';
import { GIT_EXIT, GIT_SPAWN, git, gitToFile, runGit } from './git.mjs';
import { resolveStore } from './store-location.mjs';
import { repository } from './test-support.mjs';

// A stand-in for a Git older than 2.31, which does not know
// `--path-format=absolute`: `rev-parse` prints the option back, then answers
// the query relative to the working directory, and exits 0. It is a copy of
// Node named `git` (`git.exe` on Windows) that preloads `script`, so it runs
// on every platform; every other Git command reaches the real Git.
const OLD_GIT = `
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const args = [path.basename(process.argv[1]), ...process.argv.slice(2)];
if (args[0] === 'version') {
  process.stdout.write('git version 2.30.2\\n');
  process.exit(0);
}
if (args[0] === 'rev-parse' && args[1] === '--path-format=absolute') {
  process.stdout.write('--path-format=absolute\\n' + (args[2] === '--git-path' ? '.git/' + args[3] : '.git') + '\\n');
  process.exit(0);
}
const env = { ...process.env };
const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
env[key] = process.env.REAL_GIT_PATH;
delete env.NODE_OPTIONS;
const real = spawnSync('git', args, { stdio: 'inherit', env });
process.exit(real.status ?? 1);
`;

/** An environment from `env` whose `git` is the older-Git stand-in, installed under `outer`. */
function olderGit(outer, env) {
  const bin = path.join(outer, 'older git');
  fs.mkdirSync(bin);
  const executable = path.join(bin, process.platform === 'win32' ? 'git.exe' : 'git');
  try {
    fs.linkSync(process.execPath, executable);
  } catch {
    fs.copyFileSync(process.execPath, executable);
  }
  const script = path.join(outer, 'older-git.cjs');
  fs.writeFileSync(script, OLD_GIT);
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  return {
    ...env,
    [key]: `${bin}${path.delimiter}${env[key] ?? ''}`,
    REAL_GIT_PATH: env[key] ?? '',
    NODE_OPTIONS: `--require=${JSON.stringify(script)}`,
  };
}

test('both absolute-path queries refuse a Git that prints --path-format back as git-unsupported, naming the command, Git 2.31 and the Git found, before anything is copied or created', (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const env = olderGit(fixture.outer, fixture.env);
  const unsupported = (query) => (error) =>
    error.code === 'git-unsupported' &&
    error.message.includes(`git rev-parse --path-format=absolute ${query}`) &&
    error.message.includes('Git 2.31 or later') &&
    error.message.includes('git version 2.30.2');
  // The index copy would be made under the directory the call names, which
  // no other test shares.
  const temporary = path.join(fixture.outer, 'temporary');
  fs.mkdirSync(temporary);
  assert.throws(
    () => candidateIdentity(fixture.root, { env, indexCopyParent: temporary }),
    unsupported('--git-path index'),
  );
  assert.deepEqual(fs.readdirSync(temporary), [], 'the index is not copied');
  const store = path.join(fixture.outer, 'store');
  assert.throws(() => resolveStore({ root: fixture.root, out: store, env }), unsupported('--git-dir'));
  assert.equal(fs.existsSync(store), false, 'no store is created');
});

// The copy of the index that `write-tree` uses goes under the directory the
// caller names, so neither a test nor any other caller needs to change the
// process's own temporary directory to place it.
test('candidateIdentity copies the index under the directory it is given and removes the copy', (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const parent = path.join(fixture.outer, 'index copies');
  fs.mkdirSync(parent);
  const made = [];
  const mkdtemp = fs.mkdtempSync;
  t.mock.method(fs, 'mkdtempSync', (prefix, ...rest) => {
    const directory = mkdtemp(prefix, ...rest);
    made.push(directory);
    return directory;
  });
  let identity;
  try {
    identity = candidateIdentity(fixture.root, { env: fixture.env, indexCopyParent: parent });
  } finally {
    t.mock.restoreAll();
  }
  assert.equal(made.length, 1, 'one directory is made for the copy');
  assert.equal(path.dirname(made[0]), parent, 'the copy is made under the directory given');
  assert.deepEqual(fs.readdirSync(parent), [], 'the copy is removed');
  assert.equal(identity.tree, fixture.git(['rev-parse', 'HEAD^{tree}']), 'the staged tree is identified');
});

test('a Git process that cannot start fails with a stable code, the command and the spawn error as its cause', (t) => {
  const fixture = repository(t);
  // With no search path, the git executable is not found; the failure names what was attempted.
  const env = { ...fixture.env, PATH: '', Path: '' };
  let failure;
  try {
    runGit(fixture.root, ['rev-parse', 'HEAD'], env);
  } catch (error) {
    failure = error;
  }
  assert.equal(failure?.code, GIT_SPAWN);
  assert.equal(failure.command, 'git rev-parse HEAD');
  assert.equal(failure.cwd, fixture.root);
  assert.equal(failure.cause?.code, 'ENOENT');
  assert.match(failure.message, /^cannot run git rev-parse HEAD in /u);
});

test('a Git command that exits with an error fails with a stable code, its status and its standard error', (t) => {
  const fixture = repository(t);
  let failure;
  try {
    git(fixture.root, ['rev-parse', '--verify', 'HEAD'], fixture.env);
  } catch (error) {
    failure = error;
  }
  assert.equal(failure?.code, GIT_EXIT, 'an empty repository has no HEAD to verify');
  assert.equal(failure.command, 'git rev-parse --verify HEAD');
  assert.equal(failure.status, 128);
  assert.equal(failure.signal, null);
  assert.match(failure.stderr, /fatal/u);
  assert.match(failure.message, /^git rev-parse --verify HEAD failed in .*: fatal/u);
});

test('streaming to a file writes exactly the bytes Git produces, refuses an existing file and reports exit failures', (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  const file = path.join(fixture.outer, 'listing');
  const written = gitToFile(fixture.root, ['ls-files', '-z'], fixture.env, file);
  assert.equal(fs.readFileSync(file, 'utf8'), 'tracked.txt\0');
  assert.equal(written, 'tracked.txt\0'.length);
  assert.throws(() => gitToFile(fixture.root, ['ls-files', '-z'], fixture.env, file), { code: 'EEXIST' });
  const failing = path.join(fixture.outer, 'failing');
  assert.throws(
    () => gitToFile(fixture.root, ['rev-parse', '--verify', 'HEAD'], fixture.env, failing),
    (error) => error.code === GIT_EXIT && error.status === 128 && /fatal/u.test(error.stderr),
  );
  assert.ok(fs.existsSync(failing), 'the file Git wrote to before failing is left for the caller to handle');
});
