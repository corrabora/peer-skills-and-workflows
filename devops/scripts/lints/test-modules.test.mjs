import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnLimited } from '../test-spawn.mjs';
import { unresolvableModules } from './test-modules.mjs';

// The lint tests stand in for a checkout without its development toolchain by
// making a package unresolvable in a child process, so nothing depends on
// removing an installed package. The arguments the helper returns make every
// request that matches the pattern fail as an uninstalled package does, and
// leave every other request alone.
test('a child started with the arguments cannot resolve a matching package and still resolves every other', () => {
  const probe = [
    "import { createRequire } from 'node:module';",
    `const require = createRequire(${JSON.stringify(new URL('../../../package.json', import.meta.url).href)});`,
    'const outcome = {};',
    "for (const request of ['typescript', 'eslint', 'node:path']) {",
    '  try {',
    '    require(request);',
    '    outcome[request] = null;',
    '  } catch (error) {',
    '    outcome[request] = error.code;',
    '  }',
    '}',
    'console.log(JSON.stringify(outcome));',
  ].join('\n');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnLimited(
    process.execPath,
    [...unresolvableModules(/^(?:typescript|toml-eslint-parser)$/u), '--input-type=module', '-e', probe],
    { encoding: 'utf8', env },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), { typescript: 'MODULE_NOT_FOUND', eslint: null, 'node:path': null });
});
