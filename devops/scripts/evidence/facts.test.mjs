import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { environmentFacts } from './facts.mjs';

test('both version probes use the 30-second default limit', (t) => {
  const childProcess = createRequire(import.meta.url)('node:child_process');
  const calls = [];
  const spawn = t.mock.method(childProcess, 'spawnSync', (command, _args, { timeout }) => {
    calls.push({ command, timeout });
    return { status: 0, stdout: 'version 1.2.3\n' };
  });
  try {
    syncBuiltinESMExports();
    environmentFacts({});
    assert.deepEqual(calls, [
      { command: 'npm', timeout: 30_000 },
      { command: 'git', timeout: 30_000 },
    ]);
  } finally {
    spawn.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a tool the environment cannot find is recorded as null with its reason, beside the facts that are known', (t) => {
  const empty = fs.mkdtempSync(path.join(tmpdir(), 'evidence facts-'));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  const { environment, unavailable } = environmentFacts({ PATH: empty });
  assert.deepEqual(environment, {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    npm: null,
    git: null,
  });
  assert.deepEqual(
    unavailable.map(({ fact }) => fact),
    ['npm', 'git'],
  );
  for (const { reason } of unavailable) assert.ok(typeof reason === 'string' && reason !== '', 'each carries a reason');
});

/** A directory holding one stand-in `git` that runs `body` as a POSIX shell script, for use as the whole PATH. */
function standIn(t, body) {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'evidence facts-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'git'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return directory;
}

// A tool that never answers must not hold a capture: each probe is limited,
// and a probe that runs out of time records its fact as unavailable with the
// timeout as the reason. The stand-in runs Node's own timer so that it needs
// nothing from the PATH, which holds only the stand-in; `exec` makes the limit
// kill the stand-in itself, so no child outlives the probe.
test(
  'a tool that does not answer within the probe limit is recorded as null with the timeout as its reason',
  { skip: process.platform === 'win32' ? 'a stand-in shell script is not an executable on Windows' : false },
  (t) => {
    const node = `'${process.execPath.replaceAll("'", "'\\''")}'`;
    const { environment, unavailable } = environmentFacts(
      { PATH: standIn(t, `exec ${node} -e 'setTimeout(() => {}, 20000)'`) },
      { probeTimeout: 300 },
    );
    assert.equal(environment.git, null);
    const reason = unavailable.find(({ fact }) => fact === 'git')?.reason;
    assert.match(reason, /ETIMEDOUT/u, 'the reason names the timeout');
  },
);

// A probe answers only with a clean exit and a first line of output; any other
// answer is recorded as unavailable with its reason, never as a version.
for (const { label, body, reason } of [
  {
    label: 'a tool that exits non-zero after printing text',
    body: "echo 'git version 9.9.9'; echo 'broken install' >&2; exit 1",
    reason: 'exited 1: broken install',
  },
  { label: 'a tool that exits zero printing nothing', body: 'exit 0', reason: 'printed no version' },
]) {
  test(
    `${label} is recorded as null with its reason`,
    { skip: process.platform === 'win32' ? 'a stand-in shell script is not an executable on Windows' : false },
    (t) => {
      // The limit guards a hang, not a slow run: on a heavily loaded machine the
      // first run of a new script can take longer than the production limit.
      const { environment, unavailable } = environmentFacts({ PATH: standIn(t, body) }, { probeTimeout: 120_000 });
      assert.equal(environment.git, null);
      assert.deepEqual(
        unavailable.find(({ fact }) => fact === 'git'),
        { fact: 'git', reason },
      );
    },
  );
}
