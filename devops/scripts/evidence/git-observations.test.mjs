import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { withAbortRecord } from './abort.mjs';
import { captureEvidence } from './capture.mjs';
import { GIT_OUTPUT_LIMIT, PARSED_OUTPUT_LIMIT, gitBytes } from './git.mjs';
import { retainGitAfter, retainGitBefore } from './git-observations.mjs';
import { repository } from './test-support.mjs';
import { validateEvidence } from './validate.mjs';

const STAGED_DIFF = ['diff', '--cached', '--binary', '--no-color', '--no-ext-diff', '--no-textconv'];
const STATUS = ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'];
const digest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/** Git's own output for `args`, read through a buffer well above the evidence command's parsed bound. */
function independentGitOutput(fixture, args) {
  const result = spawnSync('git', args, {
    cwd: fixture.root,
    env: { ...fixture.env, LC_ALL: 'C' },
    encoding: 'buffer',
    maxBuffer: 4 * PARSED_OUTPUT_LIMIT,
  });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}

/** A repository whose staged diff exceeds the parsed-output bound: one committed file grown past it. */
function largeStagedCandidate(t) {
  const fixture = repository(t);
  fixture.write('.gitignore', '/.verification-logs/\n');
  fixture.write('large.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const line = 'a line of staged text that the diff must retain completely, number ';
  const lines = [];
  for (let size = 0, n = 0; size <= PARSED_OUTPUT_LIMIT + 1024 * 1024; n++) {
    const next = `${line}${n}\n`;
    lines.push(next);
    size += next.length;
  }
  fixture.write('large.txt', lines.join(''));
  fixture.git(['add', 'large.txt']);
  return fixture;
}

test('raw status and staged diff are retained completely above the parsed-output bound, byte for byte', (t) => {
  const fixture = largeStagedCandidate(t);
  const expectedDiff = independentGitOutput(fixture, STAGED_DIFF);
  assert.ok(expectedDiff.length > PARSED_OUTPUT_LIMIT, `the fixture diff must exceed ${PARSED_OUTPUT_LIMIT} bytes`);
  const expectedStatus = independentGitOutput(fixture, STATUS);
  const attempt = path.join(fixture.outer, 'attempt');
  fs.mkdirSync(attempt);
  const facts = retainGitBefore(fixture.root, attempt, fixture.env);
  assert.deepEqual(facts, {
    beforeStatus: { path: 'git/status-before.txt', available: true },
    stagedDiff: { path: 'git/staged.diff', available: true },
  });
  const retainedDiff = fs.readFileSync(path.join(attempt, 'git', 'staged.diff'));
  assert.equal(retainedDiff.length, expectedDiff.length, 'the retained diff has every byte Git produced');
  assert.equal(digest(retainedDiff), digest(expectedDiff), "the retained diff is Git's exact output");
  assert.equal(digest(fs.readFileSync(path.join(attempt, 'git', 'status-before.txt'))), digest(expectedStatus));
  const after = retainGitAfter(fixture.root, attempt, fixture.env);
  assert.deepEqual(after, { path: 'git/status-after.txt', available: true });
  assert.equal(digest(fs.readFileSync(path.join(attempt, 'git', 'status-after.txt'))), digest(expectedStatus));
});

test('the same output read in memory is refused at the named bound with the command, the bound and a next action', (t) => {
  const fixture = largeStagedCandidate(t);
  let env = fixture.env;
  if (process.platform === 'win32') {
    // Git for Windows' launcher spawns a child that can hold the fixture
    // directory open when spawnSync kills the launcher at the buffer limit.
    const bin = path.resolve(fixture.git(['--exec-path']), '..', '..', 'bin');
    if (fs.existsSync(path.join(bin, 'git.exe'))) {
      const pathKey = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
      env = { ...env, [pathKey]: `${bin}${path.delimiter}${env[pathKey] ?? ''}` };
    }
  }
  let failure;
  try {
    gitBytes(fixture.root, STAGED_DIFF, env);
  } catch (error) {
    failure = error;
  }
  assert.equal(failure?.code, GIT_OUTPUT_LIMIT);
  assert.equal(failure.command, `git ${STAGED_DIFF.join(' ')}`);
  assert.equal(failure.cwd, fixture.root);
  assert.equal(failure.limit, PARSED_OUTPUT_LIMIT);
  assert.equal(failure.cause?.code, 'ENOBUFS', 'the spawn error is kept as the cause');
  assert.match(failure.message, new RegExp(`git diff --cached .* more than ${PARSED_OUTPUT_LIMIT} bytes`, 'u'));
  assert.match(failure.message, /capture again/u, 'the message names a next action');
  // The attempt's abort record keeps that code, so a refusal is diagnosable from the store alone.
  const attempt = path.join(fixture.outer, 'aborted attempt');
  fs.mkdirSync(attempt);
  assert.throws(
    () =>
      withAbortRecord(attempt, { checkout: fixture.root, sequence: 1 }, () => {
        throw failure;
      }),
    (error) => error === failure && error.attemptDirectory === attempt,
  );
  const abort = JSON.parse(fs.readFileSync(path.join(attempt, 'aborted.json'), 'utf8'));
  assert.equal(abort.error.code, GIT_OUTPUT_LIMIT);
  assert.equal(abort.error.message, failure.message);
});

test('a capture of a candidate whose staged diff exceeds the parsed-output bound passes with complete, digested artifacts', (t) => {
  const fixture = largeStagedCandidate(t);
  const expectedDiff = independentGitOutput(fixture, STAGED_DIFF);
  const head = fixture.git(['rev-parse', 'HEAD']);
  const tree = fixture.git(['write-tree']);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: [{ name: 'quiet', command: process.execPath, args: ['-e', '0'], cwd: fixture.root }],
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  assert.equal(record.result, 'pass');
  assert.equal(record.head, head);
  assert.equal(record.indexTree, tree);
  const listed = record.artifacts.find((artifact) => artifact.path === 'git/staged.diff');
  assert.equal(listed?.sha256, digest(expectedDiff), 'the record digests the complete diff');
  assert.equal(fs.statSync(path.join(directory, 'git', 'staged.diff')).size, expectedDiff.length);
  const facts = JSON.parse(fs.readFileSync(path.join(directory, 'facts.json'), 'utf8'));
  assert.deepEqual(facts.git, {
    beforeStatus: { path: 'git/status-before.txt', available: true },
    stagedDiff: { path: 'git/staged.diff', available: true },
    afterStatus: { path: 'git/status-after.txt', available: true },
  });
  assert.deepEqual(validateEvidence(directory, { head, tree, selectionDigest: record.selectionDigest }), {
    ok: true,
    findings: [],
    freshness: 'not-assessed',
  });
});

test('an after status that Git cannot produce is retained as unavailable with its reason, never as a partial observation', (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const attempt = path.join(fixture.outer, 'attempt');
  fs.mkdirSync(path.join(attempt, 'git'), { recursive: true });
  // Breaking the repository after the start observation makes the after status fail at Git.
  fs.rmSync(path.join(fixture.root, '.git', 'HEAD'));
  const after = retainGitAfter(fixture.root, attempt, fixture.env);
  assert.equal(after.available, false);
  assert.equal(after.path, 'git/status-after.txt');
  assert.match(after.reason, /^git status .* failed in /u);
  assert.equal(
    fs.readFileSync(path.join(attempt, 'git', 'status-after.txt'), 'utf8'),
    `unavailable: ${after.reason}\n`,
  );
});
