// Fixtures for evidence tests: disposable Git repositories and a command
// fixture checkout, all written under TMPDIR, the checkout holding these
// tests, the guards for permission fixtures (`MODES_ENFORCED`, `withMode`) and
// the identity a record is expected to prove (`expectedIdentity`).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verificationEnvironment } from '../git-environment.mjs';
import { spawnLimited } from '../test-spawn.mjs';

/** A fixture repository with its own configuration, templates and author. */
export function repository(t) {
  const outer = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(), 'evidence candidate é-')));
  // Windows can briefly hold the fixture directory open after Git exits.
  t.after(() => fs.rmSync(outer, { recursive: true, force: true, maxRetries: 5 }));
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
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  const git = (args, extra = {}) => {
    const result = spawnSync('git', args, { cwd: root, env: { ...env, ...extra }, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  git(['init', '-q']);
  return { root, outer, env, git, write };
}

/** Copy every fixture entry through Node's JavaScript traversal. */
export function copyTree(source, target) {
  // A filter avoids the native recursive-copy path, which can abort on
  // Windows Node 22. Include every entry, preserving the ordinary copy result.
  fs.cpSync(source, target, { recursive: true, filter: () => true });
}

/** Whether a mode-0 entry blocks this process: root, and Windows, ignore POSIX modes. */
export const MODES_ENFORCED =
  process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0;

/**
 * Run `run` while `target` has `mode`, then give it back the mode it had. The
 * original is restored on a return, a throw and, when `run` returns a promise,
 * its settlement, so a failing test never leaves an entry its fixture's
 * cleanup cannot remove. Returns what `run` returns.
 */
export function withMode(target, mode, run) {
  const original = fs.statSync(target).mode & 0o7777;
  const restore = () => fs.chmodSync(target, original);
  fs.chmodSync(target, mode);
  let pending = false;
  try {
    const result = run();
    pending = typeof result?.then === 'function';
    return pending ? result.finally(restore) : result;
  } finally {
    if (!pending) restore();
  }
}

/** A `repository` fixture with one clean commit, `initial`, whose only tracked file is `tracked.txt`. */
export function committedRepository(t) {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  return fixture;
}

/**
 * The candidate identity `record` proves, as `select` and `validate` expect
 * it: its head, its index tree as `tree` and its selection digest, with
 * `extra` fields such as `store` beside them.
 */
export function expectedIdentity(record, extra = {}) {
  return { ...extra, head: record.head, tree: record.indexTree, selectionDigest: record.selectionDigest };
}

/** The checkout holding these tests and the production modules a command fixture copies. */
export const checkout = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));

/**
 * A fixture checkout holding copies of the production evidence command and
 * its modules, whose own lint.mjs registers two baseline checks and a local,
 * no-network security addition; `run(args)` invokes the copied command from
 * outside the checkout.
 */
export function commandFixture(t) {
  const fixture = repository(t);
  for (const part of ['evidence.mjs', 'entry-point.mjs', 'runner.mjs', 'git-environment.mjs', 'evidence']) {
    const target = path.join(fixture.root, 'devops/scripts', part);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.join(checkout, 'devops/scripts', part), target, {
      recursive: true,
      filter: (file) =>
        !file.endsWith('.test.mjs') &&
        ![
          'test-support.mjs',
          'test-entry-access.mjs',
          'test-bytes.mjs',
          'test-display.mjs',
          'test-file-links.mjs',
        ].includes(path.basename(file)),
    });
  }
  for (const part of ['tools/lib/display-safety.mjs', 'tools/lib/json-members.mjs']) {
    fixture.write(part, fs.readFileSync(path.join(checkout, part), 'utf8'));
  }
  fixture.write('.gitignore', '/.verification-logs/\n');
  const marker = path.join(fixture.outer, 'checks ran');
  for (const name of ['first', 'second', 'security-review']) {
    fixture.write(
      `checks/${name}.mjs`,
      `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(`${name}\n`)});\nconsole.log(${JSON.stringify(name)});\n`,
    );
  }
  // The copied CLI uses this checkout's canonical registry, not an injection flag.
  // Its security entry is a local fixture command that makes no network call.
  fixture.write(
    'devops/scripts/lint.mjs',
    [
      "import path from 'node:path';",
      `const root = ${JSON.stringify(fixture.root)};`,
      "const node = (name) => ({name, command:process.execPath, args:[path.join(root,'checks',name+'.mjs')], cwd:root});",
      "export const registry = [node('first'), node('second')];",
      "export const evidenceAdditions = {security:node('security-review')};",
    ].join('\n'),
  );
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const env = { ...fixture.env };
  delete env.NODE_TEST_CONTEXT;
  const run = (args, options = {}) =>
    spawnLimited(process.execPath, [path.join(fixture.root, 'devops/scripts/evidence.mjs'), ...args], {
      cwd: fixture.outer,
      env,
      encoding: 'utf8',
      ...options,
    });
  return { ...fixture, marker, run };
}
