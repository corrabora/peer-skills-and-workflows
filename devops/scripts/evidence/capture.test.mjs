import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { repository } from './test-support.mjs';

test('a complete capture retains each check outcome and raw streams for the identified staged candidate', async (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  fixture.write('tracked.txt', 'staged candidate\n');
  fixture.git(['add', 'tracked.txt']);
  const head = fixture.git(['rev-parse', 'HEAD']);
  const tree = fixture.git(['write-tree']);
  const registry = ['first', 'second'].map((name) => ({
    name,
    command: process.execPath,
    args: [
      '-e',
      `process.stdout.write(${JSON.stringify(`${name} stdout é\n`)}); process.stderr.write(${JSON.stringify(`${name} stderr\n`)});`,
    ],
    cwd: fixture.root,
  }));
  const capture = await import('./capture.mjs').catch((error) => ({ loadError: error }));
  assert.equal(typeof capture.captureEvidence, 'function', `capture.mjs: ${capture.loadError?.message}`);
  const { directory } = capture.captureEvidence({
    root: fixture.root,
    registry,
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const record = JSON.parse(fs.readFileSync(path.join(directory, 'record.json'), 'utf8'));
  assert.equal(record.head, head);
  assert.equal(record.indexTree, tree);
  assert.equal(record.result, 'pass');
  // The attempt file holds exactly the identity written before the checks ran.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'attempt.json'), 'utf8')), {
    schema: 'verification-attempt',
    version: 1,
    checkout: record.checkout,
    sequence: record.sequence,
    head,
    indexTree: tree,
    selectionDigest: record.selectionDigest,
  });
  assert.deepEqual(
    record.outcomes.map(({ name, outcome, status }) => ({ name, outcome, status })),
    registry.map(({ name }) => ({ name, outcome: 'passed', status: 0 })),
  );
  for (const { name } of registry) {
    assert.equal(fs.readFileSync(path.join(directory, 'logs', `${name}.stdout.log`), 'utf8'), `${name} stdout é\n`);
    assert.equal(fs.readFileSync(path.join(directory, 'logs', `${name}.stderr.log`), 'utf8'), `${name} stderr\n`);
  }
});

// A check ended by a signal has no exit status; the record keeps the signal,
// the summary row shows it, and validation reports only that the result did
// not pass, so the signal path satisfies the failed-outcome rule.
test(
  'a check that kills itself by signal is recorded as failed with its signal, and validates only as result-not-pass',
  { skip: process.platform === 'win32' ? 'a process cannot end itself by a POSIX signal on Windows' : false },
  async (t) => {
    const fixture = repository(t);
    fixture.write('tracked.txt', 'committed\n');
    fixture.git(['add', '-A']);
    fixture.git(['commit', '-q', '-m', 'initial']);
    const registry = [
      {
        name: 'signalled',
        command: process.execPath,
        args: ['-e', "process.kill(process.pid, 'SIGTERM')"],
        cwd: fixture.root,
      },
    ];
    const { captureEvidence } = await import('./capture.mjs');
    const { validateEvidence } = await import('./validate.mjs');
    const { directory, record } = captureEvidence({
      root: fixture.root,
      registry,
      out: path.join(fixture.outer, 'captures'),
      env: fixture.env,
    });
    assert.equal(record.result, 'fail');
    const [outcome] = record.outcomes;
    assert.equal(outcome.outcome, 'failed');
    assert.equal(outcome.status, null);
    assert.equal(outcome.signal, 'SIGTERM');
    const summary = fs.readFileSync(path.join(directory, 'summary.md'), 'utf8');
    assert.match(summary, /^\| signalled \| failed \| signal SIGTERM \| \d+ ms \| \[stdout\]/mu);
    const validation = validateEvidence(directory, {
      head: record.head,
      tree: record.indexTree,
      selectionDigest: record.selectionDigest,
    });
    assert.equal(validation.ok, false);
    assert.deepEqual(
      validation.findings.map(({ code }) => code),
      ['result-not-pass'],
    );
  },
);

test('a capture is refused while another capture of the checkout holds the store, and the store is released after', async (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const out = path.join(fixture.outer, 'captures');
  const captureUrl = new URL('./capture.mjs', import.meta.url).href;
  const sentinel = path.join(fixture.outer, 'inner check ran');
  const marker = {
    name: 'marker',
    command: process.execPath,
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, '')`],
  };
  // While the outer capture runs this check, it attempts a second capture of
  // the same checkout into the same store and reports how that attempt ended.
  const contender = [
    `const { captureEvidence } = await import(${JSON.stringify(captureUrl)});`,
    `const marker = ${JSON.stringify(marker)};`,
    'try {',
    `  captureEvidence({ root: ${JSON.stringify(fixture.root)}, registry: [marker], out: ${JSON.stringify(out)}, env: ${JSON.stringify(fixture.env)} });`,
    "  console.log('second capture: completed');",
    '} catch (error) {',
    '  console.log(`second capture: ${error.code}`);',
    '}',
  ].join('\n');
  const registry = [
    { name: 'contender', command: process.execPath, args: ['--input-type=module', '-e', contender], cwd: fixture.root },
  ];
  const { captureEvidence } = await import('./capture.mjs');
  const { directory } = captureEvidence({ root: fixture.root, registry, out, env: fixture.env });
  const reported = fs.readFileSync(path.join(directory, 'logs', 'contender.stdout.log'), 'utf8');
  assert.match(reported, /^second capture: store-locked$/mu, reported);
  assert.equal(fs.existsSync(sentinel), false, 'a refused capture must run no check');
  // After the holder finishes, the same store accepts a new capture.
  const later = captureEvidence({ root: fixture.root, registry: [], out, env: fixture.env });
  assert.equal(later.record.result, 'pass');
});

for (const drift of ['working-tree', 'index', 'head']) {
  test(`capture retains an invalid result when ${drift} changes during successful checks`, async (t) => {
    const fixture = repository(t);
    fixture.write('tracked.txt', 'committed\n');
    fixture.git(['add', '-A']);
    fixture.git(['commit', '-q', '-m', 'initial']);
    const script = [
      `require('node:fs').writeFileSync(${JSON.stringify(path.join(fixture.root, 'tracked.txt'))}, 'changed during capture');`,
    ];
    if (drift !== 'working-tree') {
      const commands = [['add', 'tracked.txt']];
      if (drift === 'head') commands.push(['commit', '-q', '-m', 'changed during capture']);
      script.push(
        `for (const args of ${JSON.stringify(commands)}) {`,
        `  const result = require('node:child_process').spawnSync('git', args, { cwd: ${JSON.stringify(fixture.root)}, env: ${JSON.stringify(fixture.env)}, encoding: 'utf8' });`,
        '  if (result.status !== 0) throw new Error(result.stderr);',
        '}',
      );
    }
    const { captureEvidence } = await import('./capture.mjs');
    const { directory } = captureEvidence({
      root: fixture.root,
      registry: [{ name: 'change', command: process.execPath, args: ['-e', script.join('\n')], cwd: fixture.root }],
      out: path.join(fixture.outer, 'captures'),
      env: fixture.env,
    });
    const record = JSON.parse(fs.readFileSync(path.join(directory, 'record.json'), 'utf8'));
    assert.equal(record.outcomes[0].status, 0, 'the check itself must succeed');
    assert.notEqual(record.result, 'pass', 'changed candidate inputs cannot have a passing capture');
    assert.equal(record.treeStable, false);
  });
}

test('a capture record is versioned and lists every other artifact with the SHA-256 of its exact bytes', async (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const { createHash } = await import('node:crypto');
  const { captureEvidence } = await import('./capture.mjs');
  const { directory } = captureEvidence({
    root: fixture.root,
    registry: [
      {
        name: 'speaks',
        command: process.execPath,
        args: ['-e', "process.stdout.write('é\\r\\n'); process.stderr.write(Buffer.from([0xff, 0x00]))"],
        cwd: fixture.root,
      },
    ],
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const record = JSON.parse(fs.readFileSync(path.join(directory, 'record.json'), 'utf8'));
  assert.equal(record.schema, 'verification-evidence');
  assert.equal(record.version, 1);
  const files = fs
    .readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter((file) => file !== 'record.json')
    .sort();
  assert.ok(files.includes('logs/speaks.stderr.log'), files.join(', '));
  assert.deepEqual(
    record.artifacts.map(({ path: file }) => file),
    files,
    'the record lists exactly the other files, by forward-slash relative path in sorted order',
  );
  for (const { path: file, sha256 } of record.artifacts) {
    const bytes = fs.readFileSync(path.join(directory, ...file.split('/')));
    assert.equal(sha256, `sha256:${createHash('sha256').update(bytes).digest('hex')}`, file);
  }
});

test('without --out a capture goes to the ignored checkout-root .verification-logs store and leaves the candidate aligned', async (t) => {
  const fixture = repository(t);
  fixture.write('.gitignore', '/.verification-logs/\n');
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const registry = [{ name: 'speak', command: process.execPath, args: ['-e', "console.log('ok')"], cwd: fixture.root }];
  const { captureEvidence } = await import('./capture.mjs');
  let first;
  assert.doesNotThrow(() => {
    first = captureEvidence({ root: fixture.root, registry, env: fixture.env });
  }, 'a capture without an output store uses the default store');
  const store = path.join(fs.realpathSync.native(fixture.root), '.verification-logs');
  assert.equal(path.dirname(fs.realpathSync.native(first.directory)), store);
  assert.equal(first.record.result, 'pass');
  // The store's own output is not candidate input, so a later capture is not refused or invalidated by it.
  const second = captureEvidence({ root: fixture.root, registry, env: fixture.env });
  assert.equal(second.record.result, 'pass');
  assert.equal(path.dirname(fs.realpathSync.native(second.directory)), store);
  assert.notEqual(second.directory, first.directory);
});

test('checks run with the capture environment and without any Git variable, as the commit gate runs them', async (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const script =
    'console.log(JSON.stringify({ marker: process.env.EVIDENCE_MARKER, git: Object.keys(process.env).filter((name) => name.startsWith("GIT_")).sort() }))';
  const { captureEvidence } = await import('./capture.mjs');
  const { directory } = captureEvidence({
    root: fixture.root,
    registry: [{ name: 'environment', command: process.execPath, args: ['-e', script], cwd: fixture.root }],
    out: path.join(fixture.outer, 'captures'),
    // Benign Git settings are accepted for identifying the candidate, but no Git variable reaches a check.
    env: { ...fixture.env, EVIDENCE_MARKER: 'capture environment', GIT_TRACE: '0', GIT_CONFIG_COUNT: '0' },
  });
  const seen = JSON.parse(fs.readFileSync(path.join(directory, 'logs', 'environment.stdout.log'), 'utf8'));
  assert.deepEqual(seen, { marker: 'capture environment', git: [] });
});

// Check names become log file names, so a capture accepts only names that are
// one portable file-name segment on every supported platform.
for (const name of ['../../escaped', 'nested/name', 'back\\slash', 'colon:name', 'CON', 'nul.txt', 'Lpt1']) {
  test(`capture refuses the unportable check name ${JSON.stringify(name)} before any check runs`, async (t) => {
    const fixture = repository(t);
    fixture.write('tracked.txt', 'committed\n');
    fixture.git(['add', '-A']);
    fixture.git(['commit', '-q', '-m', 'initial']);
    const store = path.join(fixture.outer, 'captures');
    const sentinel = path.join(fixture.outer, 'check ran');
    const registry = [
      {
        name,
        command: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, '')`],
        cwd: fixture.root,
      },
    ];
    const { captureEvidence } = await import('./capture.mjs');
    assert.throws(
      () => captureEvidence({ root: fixture.root, registry, out: store, env: fixture.env }),
      (error) => error.code === 'registry-name' && error.message.includes(name),
      'an unportable check name is refused and named',
    );
    assert.equal(fs.existsSync(sentinel), false, 'no check runs');
    const attempts = fs.existsSync(store) ? fs.readdirSync(store).filter((entry) => entry.startsWith('capture-')) : [];
    assert.deepEqual(
      attempts.filter((entry) => !entry.endsWith('.lock')),
      [],
      'no attempt is started',
    );
    for (const outside of [store, fixture.outer])
      assert.equal(fs.existsSync(path.join(outside, 'escaped.stdout.log')), false, 'nothing is written outside');
  });
}

test('a collector log-open failure aborts even for an advisory check and closes the stream already opened', async (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const { captureEvidence } = await import('./capture.mjs');
  const open = fs.openSync;
  let stdoutDescriptor;
  t.after(() => {
    if (stdoutDescriptor === undefined) return;
    try {
      fs.closeSync(stdoutDescriptor);
    } catch (error) {
      if (error.code !== 'EBADF') throw error;
    }
  });
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (String(file).endsWith('advisory.stderr.log'))
      throw Object.assign(new Error('controlled collector log-open failure'), { code: 'EACCES' });
    const descriptor = open(file, ...args);
    if (String(file).endsWith('advisory.stdout.log')) stdoutDescriptor = descriptor;
    return descriptor;
  });
  let failure;
  try {
    captureEvidence({
      root: fixture.root,
      registry: [{ name: 'advisory', command: process.execPath, args: ['-e', ''], advisory: true, cwd: fixture.root }],
      out: path.join(fixture.outer, 'captures'),
      env: fixture.env,
    });
  } catch (error) {
    failure = error;
  } finally {
    t.mock.restoreAll();
  }
  assert.equal(failure?.code, 'EACCES', 'collector failure must propagate rather than become an advisory pass');
  assert.equal(typeof stdoutDescriptor, 'number', 'the first stream was opened before the controlled failure');
  assert.throws(() => fs.fstatSync(stdoutDescriptor), { code: 'EBADF' }, 'the first stream is closed');
  const abort = JSON.parse(fs.readFileSync(path.join(failure.attemptDirectory, 'aborted.json'), 'utf8'));
  assert.match(abort.error.message, /controlled collector log-open failure/u);
  assert.equal(abort.error.code, 'EACCES');
  assert.equal(
    fs.existsSync(path.join(failure.attemptDirectory, 'record.json')),
    false,
    'no completed pass is published',
  );
});

// The writers check the exact serialized bytes of record.json and
// selection.json before writing: an attempt whose metadata would exceed the
// bound is aborted unpublished, with its abort record naming the refusal.
for (const [name, registry, expectedFile] of [
  [
    'a skipped check whose rationale makes record.json exceed the bound',
    (root) => [
      {
        name: 'huge',
        command: process.execPath,
        args: ['-e', ''],
        cwd: root,
        applies: () => ({ applies: false, rationale: 'x'.repeat(16 * 1024 * 1024) }),
      },
    ],
    'record.json',
  ],
  [
    'a check argument that makes selection.json exceed the bound',
    (root) => [{ name: 'huge', command: process.execPath, args: ['-e', '', 'x'.repeat(16 * 1024 * 1024)], cwd: root }],
    'selection.json',
  ],
]) {
  test(`capture refuses to publish ${name}, aborting the attempt with the refusal retained`, async (t) => {
    const fixture = repository(t);
    fixture.write('tracked.txt', 'committed\n');
    fixture.git(['add', '-A']);
    fixture.git(['commit', '-q', '-m', 'initial']);
    const store = path.join(fixture.outer, 'captures');
    const { captureEvidence } = await import('./capture.mjs');
    let failure;
    try {
      captureEvidence({ root: fixture.root, registry: registry(fixture.root), out: store, env: fixture.env });
    } catch (error) {
      failure = error;
    }
    assert.equal(failure?.code, 'metadata-too-large', failure?.message);
    assert.equal(path.basename(failure.file), expectedFile);
    assert.ok(failure.bytes > 16 * 1024 * 1024, `the refusal names the serialized size: ${failure.bytes}`);
    const entries = fs.readdirSync(store);
    assert.deepEqual(
      entries.filter((entry) => entry.startsWith('capture-') && !entry.endsWith('.lock')),
      [path.basename(failure.attemptDirectory)],
      'the attempt stays unpublished and nothing else was created',
    );
    assert.ok(failure.attemptDirectory.endsWith('.partial'));
    assert.equal(
      fs.existsSync(path.join(failure.attemptDirectory, expectedFile)),
      false,
      'the refused file was not written',
    );
    assert.equal(fs.existsSync(path.join(failure.attemptDirectory, 'record.json')), false, 'no record is published');
    const abort = JSON.parse(fs.readFileSync(path.join(failure.attemptDirectory, 'aborted.json'), 'utf8'));
    assert.equal(abort.error.code, 'metadata-too-large');
    assert.match(
      abort.error.message,
      new RegExp(`^${expectedFile.replace('.', '\\.')} would hold \\d+ bytes, more than the 16777216-byte bound`, 'u'),
    );
    assert.deepEqual(
      entries.filter((entry) => entry.endsWith('.lock')),
      [],
      'the lock is released',
    );
    const { selectEvidence } = await import('./select.mjs');
    assert.throws(
      () =>
        selectEvidence({
          store,
          head: abort.head,
          tree: abort.indexTree,
          selectionDigest: abort.selectionDigest,
        }),
      (error) => error.code === 'latest-aborted' && /metadata-too-large/u.test(error.message),
      'the aborted attempt is reported as such, not as refresh pending',
    );
  });
}
