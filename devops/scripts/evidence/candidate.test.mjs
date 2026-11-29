import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { committedRepository, repository, withMode } from './test-support.mjs';

test('the candidate is HEAD and the staged index tree, identified without rewriting the user index', async (t) => {
  const fixture = repository(t);
  fixture.write('src/a.txt', 'committed\n');
  fixture.write('b.txt', 'unchanged\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  // Staging a change invalidates the index's cached tree, so writing a tree
  // from the user's own index would rewrite that index.
  fixture.write('src/a.txt', 'staged candidate\n');
  fixture.git(['add', 'src/a.txt']);
  const indexPath = path.join(fixture.root, '.git', 'index');
  const indexBefore = fs.readFileSync(indexPath);

  // The expected tree, computed from a private copy of the index.
  const copy = path.join(fixture.outer, 'expected-index');
  fs.copyFileSync(indexPath, copy);
  const expectedTree = fixture.git(['write-tree'], { GIT_INDEX_FILE: copy });
  const head = fixture.git(['rev-parse', 'HEAD']);
  assert.notEqual(expectedTree, fixture.git(['rev-parse', 'HEAD^{tree}']), 'fixture must stage a change');

  const candidate = await import('./candidate.mjs').catch((error) => ({ loadError: error }));
  assert.equal(typeof candidate.candidateIdentity, 'function', `candidate.mjs: ${candidate.loadError?.message}`);
  const identity = candidate.candidateIdentity(fixture.root, { env: fixture.env });
  assert.deepEqual({ head: identity.head, tree: identity.tree }, { head, tree: expectedTree });
  assert.deepEqual(fs.readFileSync(indexPath), indexBefore, 'the user index bytes must be unchanged');
});

for (const kind of ['unstaged', 'untracked']) {
  test(`candidate identification refuses ${kind} inputs and names their paths`, async (t) => {
    const fixture = repository(t);
    fixture.write('tracked.txt', 'committed\n');
    fixture.git(['add', '-A']);
    fixture.git(['commit', '-q', '-m', 'initial']);
    const file = kind === 'unstaged' ? 'tracked.txt' : 'untracked é.txt';
    fixture.write(file, 'outside the staged candidate\n');
    const { candidateIdentity } = await import('./candidate.mjs');
    assert.throws(
      () => candidateIdentity(fixture.root, { env: fixture.env }),
      (error) => error.message.includes(kind) && error.message.includes(file),
      `refusal must identify the ${kind} path`,
    );
  });
}

// Inherited variables that would make Git read another repository, work tree,
// index or object store than the checkout being identified.
const ROUTING = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
];

for (const variable of ROUTING) {
  test(`candidate identification refuses inherited ${variable} rather than honoring or dropping it`, async (t) => {
    const fixture = repository(t);
    fixture.write('tracked.txt', 'committed\n');
    fixture.git(['add', '-A']);
    fixture.git(['commit', '-q', '-m', 'initial']);
    const other = repository(t);
    other.write('other.txt', 'another repository\n');
    other.git(['add', '-A']);
    other.git(['commit', '-q', '-m', 'other']);
    const gitDir = path.join(other.root, '.git');
    const value = {
      GIT_DIR: gitDir,
      GIT_WORK_TREE: other.root,
      GIT_INDEX_FILE: path.join(gitDir, 'index'),
      GIT_COMMON_DIR: gitDir,
      GIT_OBJECT_DIRECTORY: path.join(gitDir, 'objects'),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(gitDir, 'objects'),
    }[variable];
    const { candidateIdentity } = await import('./candidate.mjs');
    assert.throws(
      () => candidateIdentity(fixture.root, { env: { ...fixture.env, [variable]: value } }),
      (error) => error.code === 'git-routing-inherited' && error.message.includes(variable),
      `${variable} must be refused with an actionable diagnostic naming it`,
    );
  });
}

for (const flag of ['--assume-unchanged', '--skip-worktree']) {
  test(`a tracked edit hidden by ${flag} cannot be captured as the staged candidate`, async (t) => {
    const fixture = repository(t);
    fixture.write('tracked.txt', 'committed\n');
    fixture.git(['add', '-A']);
    fixture.git(['commit', '-q', '-m', 'initial']);
    fixture.git(['update-index', flag, 'tracked.txt']);
    fixture.write('tracked.txt', 'working file differs from the staged object\n');
    assert.notEqual(
      fs.readFileSync(path.join(fixture.root, 'tracked.txt'), 'utf8').trim(),
      fixture.git(['show', ':tracked.txt']),
    );
    const index = fixture.git(['rev-parse', '--path-format=absolute', '--git-path', 'index']);
    const before = fs.readFileSync(index);
    const beforeTime = fs.statSync(index).mtimeMs;
    const { candidateIdentity } = await import('./candidate.mjs');
    assert.throws(
      () => candidateIdentity(fixture.root, { env: fixture.env }),
      (error) => typeof error.code === 'string' && error.code.length > 0 && error.message.includes('tracked.txt'),
      'an unverified tracked input is refused with a stable code and path',
    );
    assert.deepEqual(fs.readFileSync(index), before, 'capture does not clear flags in the user index');
    assert.equal(fs.statSync(index).mtimeMs, beforeTime, 'capture does not rewrite the index');
  });
}

for (const [flag, trackMode] of [
  ['--assume-unchanged', true],
  ['--skip-worktree', true],
  ['--assume-unchanged', false],
]) {
  test(`candidate identification honors core.fileMode=${trackMode} for a mode-only edit hidden by ${flag}`, async (t) => {
    const fixture = committedRepository(t);
    fixture.git(['config', '--local', 'core.fileMode', String(trackMode)]);
    fixture.git(['update-index', flag, 'tracked.txt']);
    const file = path.join(fixture.root, 'tracked.txt');
    const index = fixture.git(['rev-parse', '--path-format=absolute', '--git-path', 'index']);
    const before = fs.readFileSync(index);
    const expected = { head: fixture.git(['rev-parse', 'HEAD']), tree: fixture.git(['rev-parse', 'HEAD^{tree}']) };
    const { candidateIdentity } = await import('./candidate.mjs');
    const identify = () => candidateIdentity(fixture.root, { env: fixture.env, indexCopyParent: fixture.outer });

    withMode(file, (fs.statSync(file).mode & 0o7777) | 0o100, () => {
      if ((fs.statSync(file).mode & 0o100) === 0) {
        t.skip('this file system does not retain the owner-executable bit');
        return;
      }
      assert.match(fixture.git(['ls-files', '-s', 'tracked.txt']), /^100644 /u);
      assert.equal(fixture.git(['status', '--porcelain=v1'], { GIT_OPTIONAL_LOCKS: '0' }), '');
      if (trackMode) {
        assert.throws(identify, {
          code: 'candidate-misaligned',
          paths: { unstaged: [], untracked: [], hidden: ['tracked.txt'] },
        });
      } else {
        assert.deepEqual(identify(), expected);
      }
      assert.deepEqual(fs.readFileSync(index), before, 'identification leaves the user index unchanged');
    });
  });
}

test('a linked worktree with a split index is identified from a private copy that leaves every index file unchanged', async (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const linked = path.join(fixture.outer, 'linked worktree');
  fixture.git(['worktree', 'add', '-q', '-b', 'linked', linked]);
  const git = (args) => {
    const result = spawnSync('git', args, { cwd: linked, env: fixture.env, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  fs.writeFileSync(path.join(linked, 'tracked.txt'), 'linked candidate\n');
  git(['add', 'tracked.txt']);
  git(['update-index', '--split-index']);
  fs.writeFileSync(path.join(linked, 'added.txt'), 'after the split\n');
  git(['add', 'added.txt']);
  const gitDir = git(['rev-parse', '--path-format=absolute', '--git-dir']);
  const commonDir = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const indexFiles = [gitDir, commonDir].flatMap((dir) =>
    fs
      .readdirSync(dir)
      .filter((name) => name === 'index' || name.startsWith('sharedindex.'))
      .map((name) => path.join(dir, name)),
  );
  assert.ok(
    indexFiles.some((file) => path.basename(file).startsWith('sharedindex.')),
    'fixture must use a split index',
  );
  // Git refreshes a split index's shared-index timestamp on every read, even
  // with optional locks off, so only the index file's own timestamp is stable.
  const snapshot = () =>
    indexFiles.map((file) => [
      file,
      fs.readFileSync(file),
      path.basename(file) === 'index' ? fs.statSync(file).mtimeMs : 'refreshed by any Git read',
    ]);
  const before = snapshot();
  const copy = path.join(fixture.outer, 'expected index');
  fs.copyFileSync(path.join(gitDir, 'index'), copy);
  const expectedTree = spawnSync('git', ['write-tree'], {
    cwd: linked,
    env: { ...fixture.env, GIT_INDEX_FILE: copy },
    encoding: 'utf8',
  }).stdout.trim();
  const after = snapshot();
  assert.deepEqual(after, before, 'computing the expected tree must not disturb the fixture');

  const { candidateIdentity } = await import('./candidate.mjs');
  const identity = candidateIdentity(linked, { env: fixture.env });
  assert.deepEqual(identity, { head: git(['rev-parse', 'HEAD']), tree: expectedTree });
  assert.deepEqual(snapshot(), before, 'every index and shared index file keeps its bytes; the index keeps its mtime');
});

// Git reports a rename or copy in either porcelain column as one record
// followed by the origin path; the decoder must consume that path as part of
// the record and judge the origin by what the record says about it.
const CONTENT = 'content long enough for rename detection\n'.repeat(20);
// The raw porcelain output, whose leading column is significant.
const porcelain = (fixture) =>
  spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd: fixture.root,
    env: fixture.env,
    encoding: 'utf8',
  }).stdout;
for (const { label, prepare, unstaged } of [
  {
    label: 'a work-tree rename names the destination and the origin it left behind',
    prepare: (fixture) => {
      fs.renameSync(path.join(fixture.root, 'alpha.txt'), path.join(fixture.root, 'beta.txt'));
      fixture.git(['add', '-N', 'beta.txt']);
    },
    unstaged: ['beta.txt', 'alpha.txt'],
  },
  {
    label: 'a work-tree rename origin is reported whole, never as a truncated phantom',
    prepare: (fixture) => {
      fs.renameSync(path.join(fixture.root, 'alpha.txt'), path.join(fixture.root, 'a-much-longer-source-name.txt'));
      fixture.git(['add', '-N', 'a-much-longer-source-name.txt']);
    },
    unstaged: ['a-much-longer-source-name.txt', 'alpha.txt'],
  },
  {
    label: 'a work-tree copy whose origin changed reports each path once',
    prepare: (fixture) => {
      fixture.git(['config', 'status.renames', 'copies']);
      fixture.write('beta.txt', CONTENT);
      fixture.write('alpha.txt', `${CONTENT}changed source\n`);
      fixture.git(['add', '-N', 'beta.txt']);
    },
    unstaged: ['alpha.txt', 'beta.txt'],
  },
  {
    label: 'a staged rename with an edited destination reports the destination only',
    prepare: (fixture) => {
      fixture.git(['mv', 'alpha.txt', 'beta.txt']);
      fixture.write('beta.txt', `${CONTENT}edited after staging\n`);
    },
    unstaged: ['beta.txt'],
  },
]) {
  test(`candidate identification: ${label}`, async (t) => {
    const fixture = repository(t);
    fixture.write('alpha.txt', CONTENT);
    fixture.git(['add', '-A']);
    fixture.git(['commit', '-q', '-m', 'initial']);
    prepare(fixture);
    const status = porcelain(fixture);
    assert.match(
      status,
      /(?:^|\0)(?:[RC].|.[RC]) /u,
      `fixture must produce a rename or copy record: ${JSON.stringify(status)}`,
    );
    const { candidateIdentity } = await import('./candidate.mjs');
    assert.throws(
      () => candidateIdentity(fixture.root, { env: fixture.env }),
      (error) => {
        assert.equal(error.code, 'candidate-misaligned');
        assert.deepEqual(error.paths, { unstaged, untracked: [], hidden: [] });
        return true;
      },
    );
  });
}

for (const { label, prepare } of [
  {
    label: 'a staged rename',
    prepare: (fixture) => fixture.git(['mv', 'alpha.txt', 'beta.txt']),
  },
  {
    label: 'a staged copy beside its staged origin edit',
    prepare: (fixture) => {
      fixture.git(['config', 'status.renames', 'copies']);
      fixture.write('beta.txt', CONTENT);
      fixture.write('alpha.txt', `${CONTENT}changed source\n`);
      fixture.git(['add', '-A']);
    },
  },
]) {
  test(`candidate identification admits ${label} whose working tree matches the index`, async (t) => {
    const fixture = repository(t);
    fixture.write('alpha.txt', CONTENT);
    fixture.git(['add', '-A']);
    fixture.git(['commit', '-q', '-m', 'initial']);
    prepare(fixture);
    const status = porcelain(fixture);
    assert.match(status, /(?:^|\0)[RC] {2}/u, `fixture must stage a rename or copy: ${JSON.stringify(status)}`);
    const copy = path.join(fixture.outer, 'expected-index');
    fs.copyFileSync(path.join(fixture.root, '.git', 'index'), copy);
    const expectedTree = fixture.git(['write-tree'], { GIT_INDEX_FILE: copy });
    const { candidateIdentity } = await import('./candidate.mjs');
    assert.deepEqual(candidateIdentity(fixture.root, { env: fixture.env }), {
      head: fixture.git(['rev-parse', 'HEAD']),
      tree: expectedTree,
    });
  });
}
