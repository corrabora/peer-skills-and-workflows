import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { captureEvidence } from './capture.mjs';
import { repository } from './test-support.mjs';

test('a capture includes a readable summary with its actual toolchain, platform and timing facts', (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const registry = ['first', 'second'].map((name) => ({
    name,
    command: process.execPath,
    args: ['-e', `console.log(${JSON.stringify(name)})`],
    cwd: fixture.root,
  }));
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry,
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const factsFile = path.join(directory, 'facts.json');
  const summaryFile = path.join(directory, 'summary.md');
  assert.deepEqual(
    { facts: fs.existsSync(factsFile), summary: fs.existsSync(summaryFile) },
    { facts: true, summary: true },
    'the retained record includes both machine-readable facts and a human-readable summary',
  );
  const facts = JSON.parse(fs.readFileSync(factsFile, 'utf8'));
  assert.equal(facts.schema, 'verification-facts');
  assert.equal(facts.version, 1);
  assert.equal(facts.environment.node, process.version);
  assert.equal(facts.environment.platform, process.platform);
  assert.equal(facts.environment.arch, process.arch);
  assert.match(facts.environment.npm, /^\d+\.\d+\.\d+(?:[-+].*)?$/u);
  assert.match(facts.environment.git, /^git version /u);
  assert.ok(Number.isFinite(Date.parse(facts.timing.startedAt)));
  assert.ok(Number.isFinite(Date.parse(facts.timing.finishedAt)));
  assert.ok(Number.isFinite(facts.timing.durationMs) && facts.timing.durationMs >= 0);
  const summary = fs.readFileSync(summaryFile, 'utf8');
  for (const value of [
    record.head,
    record.indexTree,
    facts.environment.node,
    facts.environment.npm,
    facts.environment.git,
  ])
    assert.ok(summary.includes(value), `summary names ${value}`);
  assert.match(summary, /pass/iu);
  assert.ok(summary.includes('(facts.json)'));
  assert.ok(summary.includes('(record.json)'));
  for (const { name } of registry) {
    assert.ok(summary.includes(name));
    assert.ok(summary.includes(`(logs/${name}.stdout.log)`));
    assert.ok(summary.includes(`(logs/${name}.stderr.log)`));
  }
  for (const file of ['facts.json', 'summary.md'])
    assert.ok(
      record.artifacts.some((artifact) => artifact.path === file),
      `${file} is covered by the artifact manifest`,
    );
});

// The summary promises links to the files beside it; each must name a file
// the attempt actually holds, so renaming a retained file cannot leave a dead
// link behind.
test('every relative link in a capture summary resolves to a file inside its attempt', (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const registry = [{ name: 'only', command: process.execPath, args: ['-e', 'console.log(1)'], cwd: fixture.root }];
  const { directory } = captureEvidence({
    root: fixture.root,
    registry,
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const summary = fs.readFileSync(path.join(directory, 'summary.md'), 'utf8');
  const links = [...summary.matchAll(/\]\(([^)]+)\)/gu)].map(([, target]) => target);
  assert.ok(links.length >= 9, `the summary links its files: ${links.join(', ')}`);
  for (const target of links) {
    const file = path.resolve(directory, ...target.split('/'));
    assert.ok(file.startsWith(`${directory}${path.sep}`), `${target} stays inside the attempt`);
    assert.ok(fs.statSync(file, { throwIfNoEntry: false })?.isFile(), `${target} names a retained file`);
  }
});

test('a capture retains its Git status before and after, the staged diff and installed dependency metadata', async (t) => {
  const { createHash } = await import('node:crypto');
  const fixture = repository(t);
  fixture.write('.gitignore', '/.verification-logs/\n/node_modules/\n');
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  fixture.write('tracked.txt', 'staged candidate\n');
  fixture.write('added é.txt', 'new file\n');
  fixture.git(['add', '-A']);
  // Installed metadata is ignored, so it is disclosed rather than part of the candidate.
  const lock = '{"name":"fixture","lockfileVersion":3,"packages":{}}\n';
  fixture.write('node_modules/.package-lock.json', lock);
  const status = fixture.git(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const diff = fixture.git(['diff', '--cached', '--binary', '--no-color', '--no-ext-diff']);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: [{ name: 'quiet', command: process.execPath, args: ['-e', '0'], cwd: fixture.root }],
    env: fixture.env,
  });
  const read = (file) => fs.readFileSync(path.join(directory, ...file.split('/')), 'utf8');
  const retained = ['git/staged.diff', 'git/status-before.txt', 'git/status-after.txt'];
  assert.deepEqual(
    retained.filter((file) => !fs.existsSync(path.join(directory, ...file.split('/')))),
    [],
    'the capture retains the staged diff and both status observations',
  );
  assert.equal(read('git/staged.diff').trim(), diff, 'the staged diff is retained exactly');
  assert.equal(read('git/status-before.txt').replace(/\0$/u, ''), status.replace(/\0$/u, ''));
  assert.equal(read('git/status-after.txt').replace(/\0$/u, ''), status.replace(/\0$/u, ''));
  const facts = JSON.parse(read('facts.json'));
  assert.equal(
    facts.installed?.npmLock?.sha256,
    `sha256:${createHash('sha256').update(lock).digest('hex')}`,
    'the hidden npm lock is identified by digest',
  );
  assert.ok(facts.ignored?.includes('node_modules/'), `ignored inputs are disclosed: ${JSON.stringify(facts.ignored)}`);
  assert.equal(facts.ignored.includes('.verification-logs/'), false, 'the store itself is not an input');
  for (const file of retained)
    assert.ok(
      record.artifacts.some((artifact) => artifact.path === file),
      file,
    );
});
