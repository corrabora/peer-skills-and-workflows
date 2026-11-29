// no-plan-refs-lint:allow command fixtures carry the vocabulary the lint must report
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LINT_INSTALL } from '../../../tools/lib/lint.mjs';
import { runLintCommand } from './cli.mjs';
import { unresolvableModules } from './test-modules.mjs';
import { verificationEnvironment } from '../git-environment.mjs';
import { spawnLimited } from '../test-spawn.mjs';

const checkout = fileURLToPath(new URL('../../..', import.meta.url));

function repository(t, sources) {
  const outer = fs.mkdtempSync(path.join(tmpdir(), 'lint command-'));
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
  const root = path.join(outer, 'repository');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(outer, 'empty-config'), '');
  const env = {
    ...verificationEnvironment(),
    GIT_CONFIG_GLOBAL: path.join(outer, 'empty-config'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root, env }).status, 0);
  for (const [name, content] of Object.entries(sources)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return { root, outer, env };
}

function run(argv, options) {
  const lines = [];
  const status = runLintCommand(argv, { ...options, log: (line) => lines.push(line) });
  return { status, lines };
}

test('the command reports a lint over the checkout and fails on its findings', (t) => {
  const fixture = repository(t, { 'tools/domain.mjs': '// Plan 005\n' });
  const { status, lines } = run(['no-plan-refs-lint'], fixture);
  assert.equal(status, 1);
  assert.ok(
    lines.some((line) => line.startsWith('tools/domain.mjs:1: [plan-reference]')),
    lines.join('\n'),
  );
});

test('a clean lint succeeds with its summary', (t) => {
  const fixture = repository(t, { 'tools/domain.mjs': 'const safe = 1;\n' });
  const { status, lines } = run(['no-plan-refs-lint'], fixture);
  assert.equal(status, 0);
  assert.ok(
    lines.some((line) => line.startsWith('no-plan-refs-lint:') && line.includes('no findings')),
    lines.join('\n'),
  );
});

test('a missing, extra or unknown lint argument is a usage error that runs nothing', (t) => {
  const fixture = repository(t, { 'tools/domain.mjs': '// Plan 005\n' });
  for (const argv of [[], ['no-plan-refs-lint', 'extra'], ['no-such-lint'], ['--help']]) {
    const { status, lines } = run(argv, fixture);
    assert.equal(status, 2, argv.join(' '));
    assert.ok(
      lines.some((line) => /usage/u.test(line)),
      lines.join('\n'),
    );
    assert.ok(!lines.some((line) => line.includes('[plan-reference]')));
  }
});

test('an input failure is reported and no lint examines content', (t) => {
  const fixture = repository(t, { '.gitmodules': '[', 'tools/domain.mjs': '// Plan 005\n' });
  const { status, lines } = run(['no-plan-refs-lint'], fixture);
  assert.equal(status, 1);
  assert.ok(
    lines.some((line) => line.startsWith('.gitmodules:1: [submodule-config-error]')),
    lines.join('\n'),
  );
  assert.ok(!lines.some((line) => line.includes('[plan-reference]')), lines.join('\n'));
});

// A lint that throws once its input was read is a lint-execution failure, not
// an input failure: it reports the thrown message and says its analysis did not
// complete. The child process stands in for a checkout whose ESLint cannot be
// loaded, which module-root-lint needs to read a root module.
test('a lint that throws after its input was read is reported as lint-execution-error with its message', (t) => {
  const fixture = repository(t, { 'index.mjs': 'export const x = 1;\n' });
  const script = `import { runLintCommand } from ${JSON.stringify(new URL('./cli.mjs', import.meta.url).href)};
const lines = [];
const status = runLintCommand(['module-root-lint'], { root: ${JSON.stringify(fixture.root)}, env: ${JSON.stringify(fixture.env)}, log: (line) => lines.push(line) });
console.log(JSON.stringify({ status, lines }));`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnLimited(
    process.execPath,
    [...unresolvableModules(/^eslint$/u), '--input-type=module', '-e', script],
    {
      encoding: 'utf8',
      env,
    },
  );
  assert.equal(child.status, 0, child.stderr);
  const { status, lines } = JSON.parse(child.stdout);
  assert.equal(status, 1);
  assert.ok(
    lines.includes(
      `.:1: [lint-execution-error] Cannot load the authoring toolchain (eslint: MODULE_NOT_FOUND); run ${LINT_INSTALL}`,
    ),
    lines.join('\n'),
  );
  assert.ok(
    lines.includes('module-root-lint: note: lint execution did not complete; remaining dependent analysis was not run'),
    lines.join('\n'),
  );
  assert.ok(!lines.some((line) => line.includes('[repository-input-error]')), lines.join('\n'));
});

test('a directory that is not a Git checkout fails loudly', (t) => {
  const fixture = repository(t, {});
  const { status, lines } = run(['no-plan-refs-lint'], { ...fixture, root: fixture.outer });
  assert.equal(status, 1);
  assert.ok(
    lines.some((line) => line.startsWith('.:1: [repository-input-error] ') && /Git|repository/u.test(line)),
    lines.join('\n'),
  );
});

test('invoked directly, the command lints its own checkout and stays inert when imported', () => {
  const env = verificationEnvironment();
  delete env.NODE_TEST_CONTEXT;
  const direct = spawnLimited(
    process.execPath,
    [path.join(checkout, 'devops/scripts/lints/cli.mjs'), 'no-transcript-refs-lint'],
    {
      cwd: tmpdir(),
      env,
      encoding: 'utf8',
    },
  );
  assert.equal(direct.status, 0, direct.stdout + direct.stderr);
  assert.match(direct.stdout + direct.stderr, /no-transcript-refs-lint: skipped; no transcript tree is declared/u);
  const imported = spawnLimited(
    process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(new URL('./cli.mjs', import.meta.url).href)});`],
    { env, encoding: 'utf8' },
  );
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout + imported.stderr, '');
});
