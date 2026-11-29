// no-plan-refs-lint:allow these input fixtures exercise rule vocabulary without making it authority
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { collectLint } from './collect.mjs';
import { repositoryInput } from './repository.mjs';
import { verificationEnvironment } from '../git-environment.mjs';

function repository(t, sources = {}) {
  const outer = fs.mkdtempSync(path.join(tmpdir(), 'lint Git é space-'));
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
  const root = path.join(outer, 'repository');
  fs.mkdirSync(root);
  const emptyConfig = path.join(outer, 'empty-config');
  const templates = path.join(outer, 'templates');
  fs.writeFileSync(emptyConfig, '');
  fs.mkdirSync(templates);
  const env = {
    ...verificationEnvironment(),
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TEMPLATE_DIR: templates,
  };
  const git = (args) => {
    const result = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' });
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
    return result.stdout;
  };
  git(['init', '-q']);
  for (const [name, content] of Object.entries(sources)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return { root, outer, env, git };
}

test('Git input includes tracked and unignored files with Unicode and spaces, but not ignored output', (t) => {
  const fixture = repository(t, {
    '.gitignore': 'ignored/\nnode_modules/\n',
    'tracked.mjs': 'old',
    'tools/é space.mjs': 'authored',
    'ignored/output.mjs': 'ignored',
    'node_modules/output.mjs': 'ignored',
  });
  fixture.git(['add', '.gitignore', 'tracked.mjs']);
  fs.writeFileSync(path.join(fixture.root, 'tracked.mjs'), 'current working tree');
  const input = repositoryInput(fixture.root, { env: fixture.env });
  assert.deepEqual(input.findings, []);
  assert.deepEqual(input.files, ['.gitignore', 'tools/é space.mjs', 'tracked.mjs']);
  assert.equal(input.read('tracked.mjs'), 'current working tree');
});

test('a tracked file deleted from the working tree is left out of the inventory', (t) => {
  const fixture = repository(t, { 'kept.mjs': 'kept', 'removed.mjs': 'removed' });
  fixture.git(['add', 'kept.mjs', 'removed.mjs']);
  fs.rmSync(path.join(fixture.root, 'removed.mjs'));
  const input = repositoryInput(fixture.root, { env: fixture.env });
  assert.deepEqual(input.findings, []);
  assert.deepEqual(input.files, ['kept.mjs']);
});

test('inherited Git selectors cannot redirect inventory into another repository or index', (t) => {
  const fixture = repository(t, { 'target.mjs': 'target' });
  fixture.git(['add', 'target.mjs']);
  const foreign = repository(t, { 'foreign.mjs': 'foreign' });
  foreign.git(['add', 'foreign.mjs']);
  const foreignIndex = path.join(foreign.root, '.git', 'index');
  const before = fs.readFileSync(foreignIndex);
  const env = {
    ...fixture.env,
    GIT_DIR: path.join(foreign.root, '.git'),
    GIT_WORK_TREE: foreign.root,
    GIT_INDEX_FILE: foreignIndex,
    GIT_COMMON_DIR: path.join(foreign.root, '.git'),
  };
  const input = repositoryInput(fixture.root, { env });
  assert.deepEqual(input.files, ['target.mjs']);
  assert.deepEqual(fs.readFileSync(foreignIndex), before);
});

test('declared submodules are discovered without initializing them and remain unread by a lint', (t) => {
  const fixture = repository(t, {
    '.gitmodules':
      '[submodule "component"]\n\tpath = vendor/component\n\turl = https://example.invalid/component.git\n',
    'vendor/component/foreign.mjs': Buffer.from([0xff]),
    'tools/domain.mjs': 'const safe = 1;',
  });
  const input = repositoryInput(fixture.root, { env: fixture.env });
  assert.deepEqual(input.findings, []);
  assert.deepEqual(input.submodules, ['vendor/component']);
  const outcome = collectLint('no-plan-refs-lint', input);
  assert.deepEqual(outcome.findings, []);
  assert.ok(outcome.notes.some((note) => note.includes('vendor/component') && note.includes('submodule')));
});

test('malformed submodule metadata is a located prerequisite failure with its incomplete scope stated', (t) => {
  const fixture = repository(t, { '.gitmodules': '[', 'tools/domain.mjs': 'const safe = 1;' });
  const input = repositoryInput(fixture.root, { env: fixture.env });
  assert.deepEqual(
    input.findings.map(({ code, path, line }) => ({ code, path, line })),
    [{ code: 'submodule-config-error', path: '.gitmodules', line: 1 }],
  );
  assert.ok(input.notes.some((note) => /not examined|incomplete|not run/u.test(note)));
});

test('repository content must be UTF-8 and absent metadata retains ENOENT for the caller', (t) => {
  const fixture = repository(t, { 'invalid.mjs': Buffer.from([0xff]) });
  const input = repositoryInput(fixture.root, { env: fixture.env });
  assert.throws(() => input.read('invalid.mjs'), /UTF-8|utf-8/u);
  assert.throws(() => input.read('devops/scripts/missing.json'), { code: 'ENOENT' });
});

test('repository reads reject parent traversal and native absolute paths before touching outside content', (t) => {
  const fixture = repository(t, { 'tools/domain.mjs': 'inside' });
  const outside = path.join(fixture.outer, 'outside.mjs');
  fs.writeFileSync(outside, 'outside');
  const input = repositoryInput(fixture.root, { env: fixture.env });
  for (const file of ['../outside.mjs', outside]) assert.throws(() => input.read(file), /relative|outside|escape/u);
});

test('an escaping directory link or junction cannot turn an outside file into repository content', (t) => {
  const fixture = repository(t);
  const outside = path.join(fixture.outer, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'foreign.mjs'), 'outside');
  fs.symlinkSync(outside, path.join(fixture.root, 'bridge'), process.platform === 'win32' ? 'junction' : 'dir');
  const input = repositoryInput(fixture.root, { env: fixture.env });
  assert.throws(() => input.read('bridge/foreign.mjs'), /outside|escape|symbolic|symlink/u);
});

test('a non-repository is a loud input failure rather than a clean empty inventory', (t) => {
  const fixture = repository(t);
  assert.throws(() => repositoryInput(fixture.outer, { env: fixture.env }), /Git|git|repository/u);
});

test('prototype names are unregistered lints and cannot cause metadata reads', () => {
  for (const lint of ['toString', 'constructor', '__proto__']) {
    const reads = [];
    const outcome = collectLint(lint, {
      files: [],
      repoRoot: '.',
      read: (file) => {
        reads.push(file);
        throw Object.assign(new Error('absent'), { code: 'ENOENT' });
      },
    });
    assert.deepEqual(
      outcome.findings.map(({ code }) => code),
      ['config-unknown-lint'],
    );
    assert.deepEqual(reads, []);
  }
});
