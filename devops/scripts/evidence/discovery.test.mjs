import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { lintTargets } from '../../../tools/lib/lint.mjs';
import { repositoryInput } from '../lints/repository.mjs';
import { spawnLimited } from '../test-spawn.mjs';
import { captureEvidence } from './capture.mjs';
import { repository } from './test-support.mjs';

// The default store holds generated output, so source inventories and test
// discovery must not read it. This plants the worst case, files named like
// tests and sources inside the store, beside one real test.
test('source inventories and Node test discovery exclude the default verification store', (t) => {
  const fixture = repository(t);
  fixture.write('.gitignore', '/.verification-logs/\n');
  fixture.write('src/real.test.mjs', "import { test } from 'node:test';\ntest('real test', () => {});\n");
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const { directory } = captureEvidence({ root: fixture.root, registry: [], env: fixture.env });
  const store = path.dirname(directory);
  const planted =
    "import { test } from 'node:test';\ntest('store file ran', () => { throw new Error('discovered'); });\n";
  for (const file of ['planted.test.mjs', 'test/planted.mjs', 'nested/test-planted.js']) {
    fs.mkdirSync(path.dirname(path.join(store, file)), { recursive: true });
    fs.writeFileSync(path.join(store, file), planted);
  }

  const inStore = (file) => file.split('/')[0] === '.verification-logs';
  assert.deepEqual(
    repositoryInput(fixture.root, { env: fixture.env }).files.filter(inStore),
    [],
    'house lint inventory',
  );
  assert.deepEqual(lintTargets(fixture.root).filter(inStore), [], 'ESLint targets');

  const env = { ...fixture.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnLimited(process.execPath, ['--test', '--test-reporter=tap'], {
    cwd: fixture.root,
    env,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /real test/u);
  assert.doesNotMatch(run.stdout, /store file ran/u, 'node --test does not discover files in the store');
});
