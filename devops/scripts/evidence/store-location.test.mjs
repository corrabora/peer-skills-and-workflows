import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { captureEvidence } from './capture.mjs';
import { requireUsableStore } from './store-location.mjs';
import * as support from './test-support.mjs';
import { MODES_ENFORCED, repository, withMode } from './test-support.mjs';

function aligned(t, ignored = true) {
  const fixture = repository(t);
  fixture.write('.gitignore', ignored ? '/.verification-logs/\n' : '# no verification store ignore\n');
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const sentinel = path.join(fixture.outer, 'check ran');
  const registry = [
    {
      name: 'marker',
      command: process.execPath,
      args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'ran')`],
      cwd: fixture.root,
    },
  ];
  return { ...fixture, registry, sentinel };
}

for (const kind of ['source', 'git', 'alias']) {
  test(`capture refuses ${kind} output inside the checkout before checks or artifact writes`, (t) => {
    const fixture = aligned(t);
    let out = path.join(fixture.root, kind === 'git' ? '.git/evidence' : 'generated');
    if (kind === 'alias') {
      out = path.join(fixture.outer, 'output alias');
      fs.symlinkSync(fixture.root, out, process.platform === 'win32' ? 'junction' : 'dir');
    }
    const before = fs.readdirSync(fixture.root).sort();
    assert.throws(
      () => captureEvidence({ root: fixture.root, registry: fixture.registry, out, env: fixture.env }),
      (error) => error.code === 'store-location',
      'only the designated local store may be inside the checkout; Git storage is never an output store',
    );
    assert.equal(fs.existsSync(fixture.sentinel), false, 'no check runs on a refused output location');
    assert.deepEqual(fs.readdirSync(fixture.root).sort(), before, 'refusal adds no source entries');
    if (kind !== 'alias') assert.equal(fs.existsSync(out), false, 'refusal creates no output directory');
  });
}

test('capture refuses a linked default store without writing through it', (t) => {
  const fixture = aligned(t);
  const target = path.join(fixture.outer, 'link target');
  fs.mkdirSync(target);
  fs.symlinkSync(
    target,
    path.join(fixture.root, '.verification-logs'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.throws(
    () => captureEvidence({ root: fixture.root, registry: fixture.registry, env: fixture.env }),
    (error) => error.code === 'store-location',
  );
  assert.equal(fs.existsSync(fixture.sentinel), false);
  assert.deepEqual(fs.readdirSync(target), [], 'the link target stays untouched');
});

test('capture refuses an unignored default store before creating it or running checks', (t) => {
  const fixture = aligned(t, false);
  assert.throws(
    () => captureEvidence({ root: fixture.root, registry: fixture.registry, env: fixture.env }),
    (error) => error.code === 'store-not-ignored',
  );
  assert.equal(fs.existsSync(fixture.sentinel), false);
  assert.equal(fs.existsSync(path.join(fixture.root, '.verification-logs')), false);
});

// A store is generated output, so it must not land inside any checkout's
// inputs or Git storage, including a different repository or a sibling clone.
for (const kind of ['work tree', 'alias', 'git storage', 'discovery ceiling']) {
  test(`capture refuses output inside another checkout's ${kind} before any attempt`, (t) => {
    const fixture = aligned(t);
    const other = repository(t);
    other.write('other.txt', 'another checkout\n');
    other.write('nested/source.txt', 'nested source\n');
    other.git(['add', '-A']);
    other.git(['commit', '-q', '-m', 'other']);
    const before = fs.readdirSync(other.root).sort();
    let out = path.join(other.root, 'evidence');
    let env = fixture.env;
    if (kind === 'discovery ceiling') {
      out = path.join(other.root, 'nested', 'evidence');
      env = { ...env, GIT_CEILING_DIRECTORIES: other.root, GIT_DISCOVERY_ACROSS_FILESYSTEM: '0' };
    }
    if (kind === 'git storage') out = path.join(other.root, '.git', 'evidence');
    if (kind === 'alias') {
      out = path.join(fixture.outer, 'alias into another checkout');
      fs.symlinkSync(other.root, out, process.platform === 'win32' ? 'junction' : 'dir');
    }
    assert.throws(
      () => captureEvidence({ root: fixture.root, registry: fixture.registry, out, env }),
      (error) => error.code === 'store-location',
      'another checkout or its Git storage is never a capture store',
    );
    assert.equal(fs.existsSync(fixture.sentinel), false, 'no check runs');
    assert.deepEqual(fs.readdirSync(other.root).sort(), before, 'nothing is added to the other checkout');
    assert.equal(
      fs.existsSync(path.join(other.root, '.git', 'evidence')),
      false,
      'nothing is added to its Git storage',
    );
  });
}

// Tests retain copies of a capture inside the fixture's non-ASCII temporary
// directory; the copy must keep every nested entry, its name and its bytes.
test('copyTree copies nested entries with non-ASCII names and their exact bytes to a new directory', (t) => {
  const fixture = repository(t);
  const source = path.join(fixture.outer, 'capture é');
  const files = {
    'record.json': Buffer.from('{"result":"pass"}\n'),
    'artifacts/ünïcode name.txt': Buffer.from('text é\r\n'),
    'artifacts/nested/deeper/bytes.bin': Buffer.from([0, 255, 0xc3, 0x28, 10]),
  };
  for (const [file, bytes] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
    fs.writeFileSync(path.join(source, file), bytes);
  }
  const target = path.join(fixture.outer, 'retained copy é');
  assert.equal(typeof support.copyTree, 'function', 'test support provides copyTree');
  support.copyTree(source, target);
  const listed = (directory) =>
    fs
      .readdirSync(directory, { recursive: true, withFileTypes: true })
      .map((entry) => `${path.relative(directory, path.join(entry.parentPath, entry.name))}:${entry.isDirectory()}`)
      .sort();
  assert.deepEqual(listed(target), listed(source));
  for (const [file, bytes] of Object.entries(files)) assert.deepEqual(fs.readFileSync(path.join(target, file)), bytes);
});

// The permission fixtures below rely on this: a fixture's mode is restored on
// every way out of the test body, so a failing test leaves nothing the
// fixture's cleanup cannot remove.
test(
  'withMode holds a mode during its run and restores the original after a return, a throw and a rejection',
  { skip: process.platform === 'win32' ? 'Windows keeps no POSIX mode bits' : false },
  async (t) => {
    const fixture = repository(t);
    const entry = path.join(fixture.outer, 'mode fixture');
    fs.mkdirSync(entry);
    fs.chmodSync(entry, 0o750);
    const mode = () => fs.statSync(entry).mode & 0o777;
    const returned = withMode(entry, 0o500, () => {
      assert.equal(mode(), 0o500, 'the mode holds during the run');
      return 'returned';
    });
    assert.equal(returned, 'returned', "the run's value is returned");
    assert.equal(mode(), 0o750, 'restored after a return');
    assert.throws(
      () =>
        withMode(entry, 0o000, () => {
          throw new Error('planted throw');
        }),
      /^Error: planted throw$/u,
    );
    assert.equal(mode(), 0o750, 'restored after a throw');
    const pending = withMode(entry, 0o300, async () => {
      assert.equal(mode(), 0o300, 'the mode holds until the run settles');
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(mode(), 0o300, 'the mode still holds across an await');
      throw new Error('planted rejection');
    });
    await assert.rejects(pending, /^Error: planted rejection$/u);
    assert.equal(mode(), 0o750, 'restored after a rejection');
  },
);

test(
  'capture refuses a store it cannot examine as store-location, naming the path and the cause',
  { skip: MODES_ENFORCED ? false : 'a mode-0 directory blocks only an unprivileged POSIX user' },
  (t) => {
    const fixture = aligned(t);
    const parent = path.join(fixture.outer, 'unsearchable parent');
    fs.mkdirSync(parent);
    const out = path.join(parent, 'store');
    withMode(parent, 0o000, () =>
      assert.throws(
        () => captureEvidence({ root: fixture.root, registry: fixture.registry, out, env: fixture.env }),
        (error) =>
          error.code === 'store-location' && error.message.includes(parent) && error.message.includes('EACCES'),
        'a failure other than a missing path is a store-location refusal, not a raw system error',
      ),
    );
    assert.equal(fs.existsSync(fixture.sentinel), false, 'no check runs');
  },
);

// The store directory is the first thing capture creates; failing to create it
// is a store-location refusal in select's form, never a raw system error.
test(
  'capture refuses a store directory it cannot create as store-location, naming the store and the cause',
  { skip: MODES_ENFORCED ? false : 'a mode-0555 directory blocks writing only an unprivileged POSIX user' },
  (t) => {
    const fixture = aligned(t);
    const parent = path.join(fixture.outer, 'read-only parent');
    fs.mkdirSync(parent);
    const out = path.join(parent, 'store');
    withMode(parent, 0o555, () =>
      assert.throws(
        () => captureEvidence({ root: fixture.root, registry: fixture.registry, out, env: fixture.env }),
        (error) =>
          error.code === 'store-location' &&
          error.message ===
            `cannot use ${fs.realpathSync.native(parent)}${path.sep}store as a capture store: EACCES; ` +
              "check --out or the store's permissions",
      ),
    );
    assert.equal(fs.existsSync(fixture.sentinel), false, 'no check runs');
  },
);

// An existing store that refuses new entries fails the lock's creation for a
// reason other than an existing lock: that is the store's location, not a
// held lock, and nothing is left behind.
test(
  'capture refuses a store where it cannot create the lock as store-location, naming the store and the cause',
  { skip: MODES_ENFORCED ? false : 'a mode-0555 directory blocks writing only an unprivileged POSIX user' },
  (t) => {
    const fixture = aligned(t);
    const out = path.join(fixture.outer, 'read-only store');
    fs.mkdirSync(out);
    withMode(out, 0o555, () => {
      assert.throws(
        () => captureEvidence({ root: fixture.root, registry: fixture.registry, out, env: fixture.env }),
        (error) =>
          error.code === 'store-location' &&
          error.message ===
            `cannot use ${fs.realpathSync.native(out)} as a capture store: EACCES; ` +
              "check --out or the store's permissions",
      );
      assert.deepEqual(fs.readdirSync(out), [], 'no lock or attempt is left in the store');
    });
    assert.equal(fs.existsSync(fixture.sentinel), false, 'no check runs');
  },
);

// A store that accepts new entries but cannot be listed holds the lock, then
// fails to sequence the capture: still the store's location, and the lock taken
// is released as usual.
test(
  'capture refuses a store it cannot list for sequencing as store-location and releases its lock',
  { skip: MODES_ENFORCED ? false : 'a mode-0300 directory blocks listing only an unprivileged POSIX user' },
  (t) => {
    const fixture = aligned(t);
    const out = path.join(fixture.outer, 'unlistable store');
    fs.mkdirSync(out);
    withMode(out, 0o300, () =>
      assert.throws(
        () => captureEvidence({ root: fixture.root, registry: fixture.registry, out, env: fixture.env }),
        (error) =>
          error.code === 'store-location' &&
          error.message ===
            `cannot use ${fs.realpathSync.native(out)} as a capture store: EACCES; ` +
              "check --out or the store's permissions",
      ),
    );
    assert.deepEqual(fs.readdirSync(out), [], 'the lock taken is released and nothing else is left');
    assert.equal(fs.existsSync(fixture.sentinel), false, 'no check runs');
  },
);

for (const route of ['input link', 'real input target', 'checkout alias']) {
  test(`capture refuses an external linked input reached through its ${route}`, (t) => {
    const fixture = aligned(t);
    fixture.write('.gitignore', '/.verification-logs/\n/node_modules\n');
    fixture.git(['add', '.gitignore']);
    const input = path.join(fixture.outer, 'dependency input');
    fs.mkdirSync(input);
    fs.writeFileSync(path.join(input, 'package.txt'), 'installed input\n');
    fs.symlinkSync(input, path.join(fixture.root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    let out = path.join(fixture.root, 'node_modules', 'captures');
    if (route === 'real input target') out = path.join(input, 'captures');
    if (route === 'checkout alias') {
      const alias = path.join(fixture.outer, 'checkout alias');
      fs.symlinkSync(fixture.root, alias, process.platform === 'win32' ? 'junction' : 'dir');
      out = path.join(alias, 'node_modules', 'captures');
    }
    const before = fs.readdirSync(input).sort();
    assert.throws(
      () => captureEvidence({ root: fixture.root, registry: fixture.registry, out, env: fixture.env }),
      (error) => error.code === 'store-location',
      'linked inputs remain inputs after canonicalization, including their real targets',
    );
    assert.equal(fs.existsSync(fixture.sentinel), false, 'no check runs');
    assert.deepEqual(fs.readdirSync(input).sort(), before, 'the dependency input receives no generated output');
    assert.equal(fs.readFileSync(path.join(input, 'package.txt'), 'utf8'), 'installed input\n');
  });
}

// A tracked link that points at itself has no real location, so the input it
// names cannot be shown to be elsewhere; the refusal keeps the system error.
test(
  'a tracked self-link makes --out refuse as store-location with the system error as its cause',
  { skip: process.platform === 'win32' ? 'a link to itself needs a symlink privilege Windows may withhold' : false },
  (t) => {
    const fixture = aligned(t);
    fs.symlinkSync('loop', path.join(fixture.root, 'loop'));
    fixture.git(['add', 'loop']);
    const out = path.join(fixture.outer, 'captures');
    assert.throws(
      () => captureEvidence({ root: fixture.root, registry: fixture.registry, out, env: fixture.env }),
      (error) =>
        error.code === 'store-location' &&
        error.message === 'linked input loop cannot be resolved (ELOOP)' &&
        error.cause instanceof Error &&
        error.cause.code === 'ELOOP',
    );
    assert.equal(fs.existsSync(fixture.sentinel), false, 'no check runs');
    assert.equal(fs.existsSync(out), false, 'no store is created');
  },
);

// A refusal keeps the system error that caused it as its `cause`, so what the
// system said survives beside the message, which names the same code. A path
// no platform can examine fails the same way everywhere, with no permission
// fixture to restore.
test('a store path the system cannot examine is refused as store-location with the system error as its cause', () => {
  const store = 'store\0path';
  assert.throws(
    () => requireUsableStore(store),
    (error) =>
      error.code === 'store-location' &&
      error.message ===
        `cannot use ${store} as a capture store: ERR_INVALID_ARG_VALUE; check --out or the store's permissions` &&
      error.cause instanceof Error &&
      error.cause.code === 'ERR_INVALID_ARG_VALUE',
  );
});
