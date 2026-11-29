import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as artifacts from './artifacts.mjs';
import { artifactManifest } from './artifacts.mjs';
import { captureEvidence } from './capture.mjs';
import { serializeMetadata } from './metadata-files.mjs';
import { selectionDigest } from './selection.mjs';
import { validateEvidence } from './validate.mjs';
import { repository } from './test-support.mjs';

function selectedCapture(t) {
  const fixture = repository(t);
  fixture.write('checks/first.mjs', "console.log('first');\n");
  fixture.write('checks/second.mjs', "console.log('second');\n");
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const registry = [
    {
      name: 'first',
      command: process.execPath,
      args: [path.join(fixture.root, 'checks', 'first.mjs')],
      cwd: fixture.root,
    },
    {
      name: 'second',
      command: process.execPath,
      args: [path.join(fixture.root, 'checks', 'second.mjs')],
      cwd: fixture.root,
      requires: ['first'],
      advisory: true,
    },
  ];
  return {
    ...captureEvidence({ root: fixture.root, registry, out: path.join(fixture.outer, 'captures'), env: fixture.env }),
    registry,
  };
}

test('capture declares its complete literal selection with a digest portable across checkout locations', (t) => {
  const first = selectedCapture(t);
  assert.deepEqual(
    first.record.selection,
    first.registry.map(({ name, command, args, cwd, requires = [], advisory = false }) => ({
      name,
      command,
      args,
      cwd,
      requires,
      advisory,
    })),
  );
  assert.deepEqual(first.record.baseline, ['first', 'second']);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(first.directory, 'selection.json'), 'utf8')),
    first.record.selection,
  );
  assert.match(first.record.selectionDigest, /^sha256:[0-9a-f]{64}$/u);
  const second = selectedCapture(t);
  assert.notDeepEqual(
    first.record.selection,
    second.record.selection,
    'literal argv still names each original checkout',
  );
  assert.equal(
    first.record.selectionDigest,
    second.record.selectionDigest,
    'checkout location does not change the scope',
  );
});

// The digest follows the platform the selection ran on, not the one that
// reads it: each known answer is the SHA-256 of the portable form written out
// here, where the checkout's own paths and the Node executable are named
// portably and every other value is kept.
const PORTABLE_SELECTION =
  '[{"name":"first","command":"node","args":[{"checkout":"checks/first.mjs"},"--flag"],' +
  '"cwd":{"checkout":"."},"requires":[],"advisory":false}]';
const PORTABLE_DIGEST = 'sha256:43dcaa22d8137fda82f4178a90275f70a36681afa8f4d0130d96c7c3b6f44580';
const WIN32_ROOT = 'C:\\work\\repo';
const WIN32_NODE = 'C:\\Program Files\\nodejs\\node.exe';
const WIN32_SELECTION = [
  {
    name: 'first',
    command: WIN32_NODE,
    args: [`${WIN32_ROOT}\\checks\\first.mjs`, '--flag'],
    cwd: WIN32_ROOT,
    requires: [],
    advisory: false,
  },
];

test('the selection digest is a known answer under both win32 and POSIX runtimes, whichever host derives it', () => {
  assert.equal(`sha256:${createHash('sha256').update(PORTABLE_SELECTION).digest('hex')}`, PORTABLE_DIGEST);
  const posixSelection = [
    {
      ...WIN32_SELECTION[0],
      command: '/usr/local/bin/node',
      args: ['/work/repo/checks/first.mjs', '--flag'],
      cwd: '/work/repo',
    },
  ];
  assert.equal(
    selectionDigest(WIN32_SELECTION, WIN32_ROOT, { platform: 'win32', execPath: WIN32_NODE }),
    PORTABLE_DIGEST,
    'a win32 record re-derives with win32 path rules',
  );
  assert.equal(
    selectionDigest(posixSelection, '/work/repo', { platform: 'linux', execPath: '/usr/local/bin/node' }),
    PORTABLE_DIGEST,
    'a POSIX record re-derives with POSIX path rules',
  );
  assert.notEqual(
    selectionDigest(WIN32_SELECTION, WIN32_ROOT, { platform: 'linux', execPath: WIN32_NODE }),
    PORTABLE_DIGEST,
    'the recorded platform, not the reading host, decides which path rules apply',
  );
});

test('validate accepts a record captured on win32 on any host', (t) => {
  const { directory, record } = selectedCapture(t);
  const win32 = path.join(path.dirname(directory), 'win32-capture');
  fs.cpSync(directory, win32, { recursive: true });
  const selection = record.selection.map((check, index) => ({
    ...check,
    command: WIN32_NODE,
    args: [`${WIN32_ROOT}\\checks\\${['first', 'second'][index]}.mjs`],
    cwd: WIN32_ROOT,
  }));
  const runtime = { platform: 'win32', execPath: WIN32_NODE };
  fs.writeFileSync(path.join(win32, 'selection.json'), serializeMetadata(selection));
  const rewritten = {
    ...record,
    checkout: WIN32_ROOT,
    selection,
    runtime,
    selectionDigest: selectionDigest(selection, WIN32_ROOT, runtime),
  };
  rewritten.artifacts = artifactManifest(win32).filter(({ path: file }) => file !== 'record.json');
  fs.writeFileSync(path.join(win32, 'record.json'), serializeMetadata(rewritten));
  assert.equal(rewritten.selectionDigest, record.selectionDigest, 'the portable scope is the same on both platforms');
  const validation = validateEvidence(win32, {
    head: record.head,
    tree: record.indexTree,
    selectionDigest: rewritten.selectionDigest,
  });
  assert.deepEqual(validation.findings, []);
  assert.equal(validation.ok, true);
});

test('a consumer rejects an otherwise intact record for the wrong required selection', (t) => {
  const { directory, record } = selectedCapture(t);
  const validation = validateEvidence(directory, {
    head: record.head,
    tree: record.indexTree,
    selectionDigest: `sha256:${'0'.repeat(64)}`,
  });
  assert.equal(validation.ok, false);
  assert.ok(
    validation.findings.some(({ code, path: file }) => code === 'selection-mismatch' && file === 'record.json'),
    JSON.stringify(validation.findings),
  );
});

// One owner builds the `sha256:<hex>` spelling of a digest over bytes, for the
// receipt, the selection, the npm lock and a record, as `artifactDigest` does
// for a file. Text is hashed as its UTF-8 bytes.
test('bytesDigest spells the SHA-256 of bytes or of text as sha256 and lowercase hexadecimal', () => {
  const abc = 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.equal(artifacts.bytesDigest(Buffer.from('abc')), abc);
  assert.equal(artifacts.bytesDigest('abc'), abc);
  assert.equal(
    artifacts.bytesDigest(Buffer.alloc(0)),
    'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  assert.equal(
    artifacts.bytesDigest('é'),
    `sha256:${createHash('sha256').update(Buffer.from('é', 'utf8')).digest('hex')}`,
  );
});
