import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as checks from '../lint.mjs';
import { checkout, commandFixture } from './test-support.mjs';

test('capture CLI runs its entire canonical registry and adds security only when explicitly selected', (t) => {
  const fixture = commandFixture(t);
  const ordinary = fixture.run(['capture']);
  assert.equal(ordinary.status, 0, ordinary.stderr);
  const first = JSON.parse(ordinary.stdout);
  assert.equal(path.dirname(fs.realpathSync.native(first.directory)), path.join(fixture.root, '.verification-logs'));
  const record = JSON.parse(fs.readFileSync(path.join(first.directory, 'record.json'), 'utf8'));
  assert.equal(record.result, 'pass');
  assert.deepEqual(
    record.selection.map(({ name }) => name),
    ['first', 'second'],
  );
  assert.equal(fs.readFileSync(fixture.marker, 'utf8'), 'first\nsecond\n', 'the default starts no security command');

  const external = path.join(fixture.outer, 'explicit output');
  const security = fixture.run(['capture', '--security', '--out', external]);
  assert.equal(security.status, 0, security.stderr);
  const second = JSON.parse(security.stdout);
  assert.equal(path.dirname(fs.realpathSync.native(second.directory)), external);
  const secured = JSON.parse(fs.readFileSync(path.join(second.directory, 'record.json'), 'utf8'));
  assert.equal(secured.result, 'pass');
  assert.deepEqual(
    secured.selection.map(({ name }) => name),
    ['first', 'second', 'security-review'],
  );
  assert.equal(fs.readFileSync(fixture.marker, 'utf8'), 'first\nsecond\nfirst\nsecond\nsecurity-review\n');
});

test('the npm entry and explicit security addition have one maintained command owner', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(checkout, 'package.json'), 'utf8'));
  assert.equal(manifest.scripts.evidence, 'node devops/scripts/evidence.mjs');
  const security = checks.evidenceAdditions?.security;
  assert.ok(security, 'the optional check is registered beside the canonical baseline');
  assert.equal(security.name, 'security-review');
  assert.equal(security.command, process.execPath);
  assert.deepEqual(security.args, [path.join(checkout, 'tools/security-review.mjs')]);
  assert.equal(security.cwd, checkout);
  assert.equal(
    checks.registry.some(({ name }) => name === security.name),
    false,
    'the default registry stays offline',
  );
});

test('a Git failure reaches the command line as a coded refusal that names the command and its cause', (t) => {
  const fixture = commandFixture(t);
  // Without HEAD the checkout is no repository to Git; the refusal is Git's own failure, with its code.
  fs.rmSync(path.join(fixture.root, '.git', 'HEAD'));
  const result = fixture.run(['capture']);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '', 'nothing is published');
  assert.match(result.stderr, /^evidence: capture refused \[git-exit\]: git check-ignore .* failed in .*: fatal: /mu);
});

// The first check of these fixtures fails the attempt after it started by
// planting a directory where capture writes `selection.json`; the second also
// plants a file where the abort record would go, so retention fails too.
test('capture command reports a failed attempt whose abort record could not be retained, naming the attempted path and no retained attempt', (t) => {
  const fixture = commandFixture(t);
  const store = path.join(fixture.root, '.verification-logs');
  fixture.write(
    'checks/first.mjs',
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      `const store = ${JSON.stringify(store)};`,
      'for (const name of fs.readdirSync(store)) {',
      "  if (name.endsWith('.partial')) {",
      "    fs.mkdirSync(path.join(store, name, 'selection.json'));",
      "    fs.writeFileSync(path.join(store, name, 'aborted.json'), 'planted before the abort\\n');",
      '  }',
      '}',
      "console.log('first');",
    ].join('\n'),
  );
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'fail the attempt and block its abort record']);
  const result = fixture.run(['capture']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '', 'an aborted attempt publishes nothing');
  const entries = fs.readdirSync(store);
  const [partial] = entries.filter((name) => name.endsWith('.partial'));
  assert.ok(partial, `the attempt stays unpublished: ${entries.join(', ')}`);
  assert.equal(
    fs.readFileSync(path.join(store, partial, 'aborted.json'), 'utf8'),
    'planted before the abort\n',
    'the planted file is untouched: no abort record was written',
  );
  assert.deepEqual(
    entries.filter((name) => name.endsWith('.lock')),
    [],
    'the lock is released',
  );
  const lines = result.stderr.trimEnd().split('\n');
  assert.deepEqual(
    lines.map((line) => line.replace(/^(evidence: capture refused(?: \[[^\]]+\])?).*$/u, '$1')),
    ['evidence: capture refused [EISDIR]', 'evidence: capture refused [EEXIST]', 'evidence: capture refused [EISDIR]'],
    `each cause is diagnosed, then the summary: ${result.stderr}`,
  );
  assert.ok(lines[0].includes(path.join(store, partial, 'selection.json')), 'the capture failure names its path');
  assert.ok(
    lines[1].includes(path.join(store, partial, 'aborted.json')),
    'the retention failure names the abort record path',
  );
  assert.equal(
    lines[2],
    `evidence: capture refused [EISDIR]: capture failed and its abort record could not be retained at ${path.join(store, partial)}`,
  );
  assert.doesNotMatch(result.stderr, /aborted attempt retained at/u, 'no line claims a retained attempt');
});

// A check that breaks Git while it runs leaves the after observations unable
// to run: the attempt is still published, as an invalid record whose `after`
// and facts carry the cause, the command reports the invalid result, and
// selection refuses it rather than treating it as proof.
test('capture command publishes an invalid record when the after observations fail, and select refuses it as latest-not-pass', (t) => {
  const fixture = commandFixture(t);
  const head = path.join(fixture.root, '.git', 'HEAD');
  fixture.write('checks/first.mjs', `import fs from 'node:fs';\nfs.rmSync(${JSON.stringify(head)});\n`);
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'break Git during the checks']);
  const result = fixture.run(['capture']);
  assert.equal(result.status, 1, result.stderr);
  const published = JSON.parse(result.stdout);
  assert.equal(published.result, 'invalid', 'the publication line names the invalid result');
  assert.equal(result.stderr, `evidence: capture recorded result invalid: ${published.directory}\n`);
  const record = JSON.parse(fs.readFileSync(path.join(published.directory, 'record.json'), 'utf8'));
  assert.equal(record.result, 'invalid');
  assert.equal(record.after.error.code, 'git-exit');
  assert.match(record.after.error.message, /^git /u, 'the after error names the Git command');
  assert.match(record.after.statusError, /^git status /u, 'the status error names the Git command');
  const facts = JSON.parse(fs.readFileSync(path.join(published.directory, 'facts.json'), 'utf8'));
  assert.equal(facts.git.afterStatus.available, false);
  assert.equal(facts.git.afterStatus.reason, record.after.statusError);
  const selected = fixture.run(['select', '--head', published.head, '--tree', published.tree]);
  assert.equal(selected.status, 1, selected.stderr);
  assert.equal(selected.stdout, '', 'nothing is selected');
  assert.equal(
    selected.stderr,
    'evidence: select refused [latest-not-pass]: the latest matching capture has result invalid; ' +
      'read its summary.md and logs, resolve what they report, then capture again\n',
  );
});

test('capture command refuses to publish a record beyond the metadata bound, retaining the aborted attempt and its refusal', (t) => {
  const fixture = commandFixture(t);
  const store = path.join(fixture.root, '.verification-logs');
  // The registry's second check skips with a rationale that makes record.json exceed the bound.
  fixture.write(
    'devops/scripts/lint.mjs',
    [
      "import path from 'node:path';",
      `const root = ${JSON.stringify(fixture.root)};`,
      "const node = (name) => ({name, command:process.execPath, args:[path.join(root,'checks',name+'.mjs')], cwd:root});",
      "export const registry = [node('first'), { ...node('second'), applies: () => ({ applies: false, rationale: 'x'.repeat(16 * 1024 * 1024) }) }];",
      "export const evidenceAdditions = {security:node('security-review')};",
    ].join('\n'),
  );
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'skip with an oversized rationale']);
  const result = fixture.run(['capture']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '', 'nothing is published');
  const entries = fs.readdirSync(store);
  const [partial] = entries.filter((name) => name.endsWith('.partial'));
  assert.ok(partial, `the attempt stays unpublished: ${entries.join(', ')}`);
  assert.deepEqual(
    entries.filter((name) => name.startsWith('capture-') && !name.endsWith('.lock')),
    [partial],
    'no completed directory exists',
  );
  assert.equal(fs.existsSync(path.join(store, partial, 'record.json')), false, 'the refused record was not written');
  const abort = JSON.parse(fs.readFileSync(path.join(store, partial, 'aborted.json'), 'utf8'));
  assert.equal(abort.error.code, 'metadata-too-large');
  assert.equal(fs.readFileSync(fixture.marker, 'utf8'), 'first\n', 'the checks before the refusal ran');
  const lines = result.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 2, result.stderr);
  assert.match(
    lines[0],
    /^evidence: capture refused \[metadata-too-large\]: record\.json would hold \d+ bytes, more than the 16777216-byte bound for parsed metadata, so it was not written: /u,
  );
  assert.equal(lines[1], `evidence: aborted attempt retained at ${path.join(store, partial)}`);
});

// A regular file given as --out is refused for what it is, with its own
// message, before anything is created or any check runs.
test('capture command refuses a regular file as --out, saying it is not a directory', (t) => {
  const fixture = commandFixture(t);
  const file = path.join(fixture.outer, 'not a store');
  fs.writeFileSync(file, 'plain file\n');
  const result = fixture.run(['capture', '--out', file]);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '', 'nothing is published');
  assert.equal(
    result.stderr,
    `evidence: capture refused [store-location]: ${fs.realpathSync.native(file)} is not a directory\n`,
  );
  assert.equal(fs.readFileSync(file, 'utf8'), 'plain file\n', 'the file is left as it was');
});
