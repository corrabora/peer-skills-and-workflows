import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CHECKS, runCheck } from './check.mjs';
import { evidenceAdditions, registry, runCheckSuite } from './lint.mjs';
import { LINT_NAMES } from './lints/collect.mjs';
import { readLintConfig } from './lints/config.mjs';
import { literalSelection, selectionDigest } from './evidence/selection.mjs';
import { verificationEnvironment } from './git-environment.mjs';
import { unresolvableModules } from './lints/test-modules.mjs';
import { spawnLimited } from './test-spawn.mjs';

const checkout = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const baseChecks = [
  'toolchain',
  'javascript-lint',
  'skill-metadata',
  'writing-references',
  'vendored-dependencies',
  'plugin-package',
  'payload-lint-coverage',
  'plugin-payload',
  'package-references',
  'tests',
];
// Payload lint coverage compares Git-listed files and loads no toolchain, so it stays independent.
const requiringToolchain = [
  'javascript-lint',
  'module-root-lint',
  'holding-pen-lint',
  'no-external-refs-lint',
  'no-transcript-refs-lint',
  'tests',
];
const entry = (name) => {
  const found = registry.find((check) => check.name === name);
  assert.ok(found, `registered ${name}`);
  return found;
};

test('one registry contains every existing verification check and every house lint exactly once', () => {
  assert.deepEqual(registry.map(({ name }) => name).sort(), [...baseChecks, ...LINT_NAMES].sort());
  assert.equal(new Set(registry.map(({ name }) => name)).size, registry.length);
  for (const check of registry) {
    assert.equal(check.command, process.execPath);
    assert.ok(Array.isArray(check.args));
    assert.equal(check.cwd, checkout);
  }
  assert.deepEqual(entry('tests').args, ['--test']);
});

test('house lint entries use one operational command and their registered name', () => {
  for (const name of LINT_NAMES)
    assert.deepEqual(entry(name).args, [path.join(checkout, 'devops/scripts/lints/cli.mjs'), name]);
  assert.deepEqual(entry('javascript-lint').args, [path.join(checkout, 'devops/scripts/check.mjs'), 'javascript-lint']);
  assert.deepEqual(entry('toolchain').args, [path.join(checkout, 'devops/scripts/check.mjs'), 'toolchain']);
});

test('only checks requiring the authoring toolchain depend on its capability check', () => {
  for (const check of registry)
    assert.deepEqual(check.requires ?? [], requiringToolchain.includes(check.name) ? ['toolchain'] : [], check.name);
  for (const name of requiringToolchain) entry(name);
});

// The registry's owner decides what runs; an importer that alters the shared
// array, an entry or its nested lists would change what every later caller
// runs and records, so those references are read-only.
test('the canonical registry, its entries and their nested lists cannot be altered by an importer', () => {
  const before = literalSelection(registry);
  const names = registry.map(({ name }) => name);
  const attempts = [
    () => registry.push({ name: 'injected', command: process.execPath, args: ['-e', ''], cwd: checkout }),
    () => registry.splice(0, 1),
    () => {
      registry[0].args.push('--injected');
    },
    () => {
      registry.find(({ name }) => name === 'tests').requires.push('injected');
    },
    () => {
      registry.find(({ name }) => name === 'tests').advisory = true;
    },
    () => {
      evidenceAdditions.security.args.push('--injected');
    },
    () => {
      evidenceAdditions.extra = { name: 'extra', command: process.execPath, args: [], cwd: checkout };
    },
    () => {
      CHECKS.injected = () => true;
    },
  ];
  for (const attempt of attempts) assert.throws(attempt, TypeError);
  assert.deepEqual(literalSelection(registry), before, 'nothing the attempts touched reached the selection');
  const called = [];
  runCheckSuite(registry, [], { log: () => {}, spawn: (_c, args) => (called.push(args), { status: 0 }) });
  assert.deepEqual(
    called.map((args) => args.at(-1)),
    registry.map(({ args }) => args.at(-1)),
  );
  assert.deepEqual(
    registry.map(({ name }) => name),
    names,
  );
  assert.equal(Object.hasOwn(CHECKS, 'injected'), false);
});

test('the generic runner still runs an ordinary caller-built registry, including entries added after construction', () => {
  const fixture = [{ name: 'first', command: process.execPath, args: ['-e', ''], cwd: checkout }];
  fixture.push({ name: 'second', command: process.execPath, args: ['-e', ''], cwd: checkout, requires: ['first'] });
  fixture[1].args.push('--fixture');
  const called = [];
  const status = runCheckSuite(fixture, [], {
    log: () => {},
    spawn: (_command, args) => (called.push(args), { status: 0 }),
  });
  assert.equal(status, 0);
  assert.deepEqual(called, [
    ['-e', ''],
    ['-e', '', '--fixture'],
  ]);
});

function simulate(failedName) {
  const called = [];
  const status = runCheckSuite(registry, [], {
    log: () => {},
    spawn: (command, args) => {
      const check = registry.find(
        (entry) => entry.command === command && JSON.stringify(entry.args) === JSON.stringify(args),
      );
      assert.ok(check, 'each command has one registry identity');
      called.push(check.name);
      return { status: check.name === failedName ? 1 : 0 };
    },
  });
  return { status, called };
}

test('missing toolchain blocks only true dependents and every independent check still runs', () => {
  const { status, called } = simulate('toolchain');
  assert.equal(status, 1);
  assert.deepEqual(
    called,
    registry.filter((check) => !requiringToolchain.includes(check.name)).map(({ name }) => name),
  );
  assert.ok(!called.includes('no-external-refs-lint'), 'a lint that reads Markdown needs the toolchain');
  assert.ok(called.includes('no-plan-refs-lint'), 'a lint that reads no parser still runs');
  assert.ok(called.includes('skill-metadata'));
});

// Which house lints need the toolchain is declared in the registry, so a lint
// that comes to load it must be declared as requiring it. This runs every
// lint, in a child process without the toolchain's packages, over a checkout
// holding a file of each kind the lints parse, and compares the lints that
// stop for the toolchain with those the registry declares. The toolchain is
// the root manifest's development dependencies.
test('every house lint that loads the authoring toolchain is declared as requiring it, and no other', (t) => {
  const outer = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(), 'lint toolchain-')));
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
  const root = path.join(outer, 'repository');
  const sources = {
    'index.mjs': 'export const value = 1;\n',
    'tools/value.mjs': '// A module the structure lints read.\nexport const value = 1;\n',
    'tools/value.ts': '// A TypeScript module.\nexport const value: number = 1;\n',
    'config/setting.yml': '# A YAML comment.\nkey: value\n',
    'config/setting.toml': '# A TOML comment.\nkey = "value"\n',
    'docs/guide.md': '# Guide\n\nSee [the module](../tools/value.mjs).\n',
    'devops/scripts/no-transcript-refs-lint.json': '{ "transcripts": ["ai/log"] }\n',
  };
  for (const [file, text] of Object.entries(sources)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  fs.writeFileSync(path.join(outer, 'empty-config'), '');
  const env = {
    ...verificationEnvironment(),
    GIT_CONFIG_GLOBAL: path.join(outer, 'empty-config'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
  assert.equal(spawnLimited('git', ['init', '-q'], { cwd: root, env }).status, 0);
  const toolchain = Object.keys(
    JSON.parse(fs.readFileSync(path.join(checkout, 'package.json'), 'utf8')).devDependencies,
  );
  const escape = (name) => name.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&');
  const probe = `import { runLintCommand } from ${JSON.stringify(new URL('./lints/cli.mjs', import.meta.url).href)};
const outcome = {};
for (const lint of ${JSON.stringify(LINT_NAMES)}) {
  const lines = [];
  runLintCommand([lint], { root: ${JSON.stringify(root)}, env: ${JSON.stringify(env)}, log: (line) => lines.push(line) });
  outcome[lint] = lines;
}
console.log(JSON.stringify(outcome));`;
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const child = spawnLimited(
    process.execPath,
    [
      ...unresolvableModules(new RegExp(`^(?:${toolchain.map(escape).join('|')})$`, 'u')),
      '--input-type=module',
      '-e',
      probe,
    ],
    { encoding: 'utf8', env: childEnv },
  );
  assert.equal(child.status, 0, child.stderr);
  const outcome = JSON.parse(child.stdout);
  const stopped = (lines) =>
    lines.some((line) => line.includes('[lint-execution-error] Cannot load the authoring toolchain'));
  for (const [lint, lines] of Object.entries(outcome)) {
    assert.ok(!lines.some((line) => / skipped; /u.test(line)), `${lint} examined the checkout: ${lines.join(' | ')}`);
  }
  assert.deepEqual(
    LINT_NAMES.filter((lint) => stopped(outcome[lint])),
    LINT_NAMES.filter((lint) => entry(lint).requires?.includes('toolchain')),
  );
});

test('formatting findings do not prevent AST analysis, independent validators, or tests', () => {
  const { status, called } = simulate('javascript-lint');
  assert.equal(status, 1);
  assert.deepEqual(
    called,
    registry.map(({ name }) => name),
  );
  assert.equal(called.filter((name) => name === 'tests').length, 1);
});

test('the real runner uses the registered cwd and removes Node test context without mutating its caller', () => {
  let options;
  const before = process.env.NODE_TEST_CONTEXT;
  runCheckSuite([{ name: 'fixture', command: process.execPath, args: ['--test'], cwd: checkout }], [], {
    log: () => {},
    spawn: (_command, _args, opts) => {
      options = opts;
      return { status: 0 };
    },
  });
  assert.equal(options.cwd, checkout);
  assert.equal(typeof options.env, 'object');
  assert.equal(Object.hasOwn(options.env, 'NODE_TEST_CONTEXT'), false);
  assert.equal(process.env.NODE_TEST_CONTEXT, before);
});

test('runner main publishes process status and still executes later independent commands', (t) => {
  const scratch = fs.mkdtempSync(path.join(tmpdir(), 'registry main-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const file = path.join(scratch, 'command.mjs');
  fs.writeFileSync(
    file,
    `import { main } from ${JSON.stringify(new URL('./runner.mjs', import.meta.url).href)};\nmain([{name:'first', command:process.execPath, args:['-e','process.exitCode=1']}, {name:'last', command:process.execPath, args:['-e',"console.log('last independently ran')"]}]);\n`,
  );
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const failed = spawnLimited(process.execPath, [file], { cwd: scratch, env, encoding: 'utf8' });
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stdout, /last independently ran/u);
  const scoped = spawnLimited(process.execPath, [file, '--skip=first'], { cwd: scratch, env, encoding: 'utf8' });
  assert.equal(scoped.status, 0, scoped.stdout + scoped.stderr);
  assert.match(scoped.stdout, /last independently ran/u);
});

test('the aggregate entry is inert on import and validates selectors before executing checks', () => {
  const file = path.join(checkout, 'devops/scripts/lint.mjs');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const imported = spawnLimited(
    process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(file).href)});`],
    { env, encoding: 'utf8' },
  );
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout + imported.stderr, '');
  const bad = spawnLimited(process.execPath, [file, '--only=not-registered'], { cwd: tmpdir(), env, encoding: 'utf8' });
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stdout + bad.stderr, /not-registered/u);
});

// The registry names the house lints without loading any of them: importing it
// loads no lint module but the import-free list of names, and no package of
// the authoring toolchain or the vendored payload. A child records every module
// it loads through a load hook: `registerHooks` where Node has it, which sees
// both `import` and `require`. Otherwise an off-thread hook registered with
// `register` reports each imported module over a port, flushed by loading one
// last module of its own; that hook does not see `require`, through which the
// toolchain loads, so each CommonJS module is also recorded as it loads.
test('importing the registry loads no lint module but the list of names, and no toolchain or vendored package', () => {
  const hooks = `export function initialize({ port }) { globalThis.port = port; }
export async function load(url, context, nextLoad) { globalThis.port.postMessage(url); return nextLoad(url, context); }`;
  const probe = `import module from 'node:module';
import { pathToFileURL } from 'node:url';
const loaded = [];
const flushed = 'data:text/javascript,export%20default%201;';
if (typeof module.registerHooks === 'function') {
  const hooks = module.registerHooks({ load: (url, context, nextLoad) => (loaded.push(url), nextLoad(url, context)) });
  try {
    await import(${JSON.stringify(pathToFileURL(path.join(checkout, 'devops/scripts/lint.mjs')).href)});
  } finally {
    hooks.deregister();
  }
} else {
  const { port1, port2 } = new MessageChannel();
  const load = module.prototype.load;
  module.prototype.load = function (filename) {
    loaded.push(pathToFileURL(filename).href);
    return load.call(this, filename);
  };
  try {
    const done = new Promise((resolve) => port1.on('message', (url) => (url === flushed ? resolve() : loaded.push(url))));
    module.register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(hooks)}`)}, { data: { port: port2 }, transferList: [port2] });
    await import(${JSON.stringify(pathToFileURL(path.join(checkout, 'devops/scripts/lint.mjs')).href)});
    await import(flushed);
    await done;
  } finally {
    module.prototype.load = load;
    port1.close();
    port2.close();
  }
}
console.log(JSON.stringify(loaded));`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnLimited(process.execPath, ['--input-type=module', '-e', probe], { env, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const files = JSON.parse(child.stdout)
    .filter((url) => url.startsWith('file:'))
    .map((url) => path.relative(checkout, fileURLToPath(url)).split(path.sep).join('/'));
  for (const file of ['devops/scripts/lint.mjs', 'devops/scripts/lints/names.mjs']) {
    assert.ok(files.includes(file), `the hook saw ${file}: ${files.join(', ')}`);
  }
  assert.deepEqual(
    files.filter(
      (file) =>
        (file.startsWith('devops/scripts/lints/') && file !== 'devops/scripts/lints/names.mjs') ||
        file.split('/').includes('node_modules') ||
        file.startsWith('tools/vendor/') ||
        file === 'tools/lib/yaml.mjs',
    ),
    [],
  );
});

test('the real registry can run a house check from another working directory', () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnLimited(
    process.execPath,
    [path.join(checkout, 'devops/scripts/lint.mjs'), '--only=no-transcript-refs-lint'],
    { cwd: tmpdir(), env, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /no-transcript-refs-lint: skipped; no transcript tree is declared/u);
});

// The selection digest names checkout-relative paths, so it must not depend on
// how the path to these tools was spelled when the registry was loaded.
test('the registry loaded through a non-canonical spelling of the checkout gives the canonical selection digest', (t) => {
  const scratch = fs.mkdtempSync(path.join(tmpdir(), 'registry link-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const canonical = fs.realpathSync.native(checkout);
  const link = path.join(scratch, 'checkout');
  fs.symlinkSync(canonical, link, process.platform === 'win32' ? 'junction' : 'dir');
  const through = (relative) => JSON.stringify(pathToFileURL(path.join(link, ...relative.split('/'))).href);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnLimited(
    process.execPath,
    [
      '--preserve-symlinks',
      '--preserve-symlinks-main',
      '--input-type=module',
      '-e',
      [
        `const { registry } = await import(${through('devops/scripts/lint.mjs')});`,
        `const { literalSelection, selectionDigest } = await import(${through('devops/scripts/evidence/selection.mjs')});`,
        `console.log(selectionDigest(literalSelection(registry), ${JSON.stringify(canonical)}));`,
      ].join('\n'),
    ],
    { cwd: scratch, env, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), selectionDigest(literalSelection(registry), canonical));
});

// A check command reads and reports through the root and output it is given:
// a usage error exits 2 before any check runs, a check that throws or fails
// exits 1 with its report, and a passing check exits 0.
test('runCheck exits 2 for a usage error, 1 for a throwing and for a failing check, and 0 for a passing one', async (t) => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'check root-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = async (argv) => {
    const lines = [];
    const out = { info: (line) => lines.push(`info: ${line}`), error: (line) => lines.push(`error: ${line}`) };
    return { status: await runCheck(argv, { root, out }), lines };
  };
  const usage = `error: usage: node devops/scripts/check.mjs <${Object.keys(CHECKS).join('|')}>`;
  for (const argv of [[], ['unregistered'], ['toolchain', 'toolchain']])
    assert.deepEqual(await run(argv), { status: 2, lines: [usage] }, `usage error for [${argv.join(', ')}]`);
  // The toolchain check reads the root's package manifest, which this root lacks.
  const thrown = await run(['toolchain']);
  assert.equal(thrown.status, 1, 'a throwing check exits 1');
  assert.equal(thrown.lines.length, 1);
  // The thrown error's own message follows the check's name, which tells the
  // throw apart from the check's own failure report, `toolchain: cannot load …`.
  assert.ok(
    thrown.lines[0].startsWith("error: toolchain: Cannot find module './package.json'"),
    `the report names the check and the thrown message: ${thrown.lines[0]}`,
  );
  const passed = await run(['package-references']);
  assert.equal(passed.status, 0, 'a passing check exits 0');
  assert.match(passed.lines.at(-1), /^info: ok /u);
  fs.writeFileSync(path.join(root, 'README.md'), '[missing](missing.md)\n');
  const failed = await run(['package-references']);
  assert.equal(failed.status, 1, 'a failing check exits 1');
  assert.ok(
    failed.lines.some((line) => line.startsWith('error: FAIL    README.md:1:')),
    `the failure is reported: ${failed.lines.join(' | ')}`,
  );
});

test('the repository declares explicitly that it keeps no transcript tree', () => {
  const file = 'devops/scripts/no-transcript-refs-lint.json';
  const text = fs.readFileSync(path.join(checkout, file), 'utf8');
  const { config, findings } = readLintConfig('no-transcript-refs-lint', text, file);
  assert.deepEqual(findings, []);
  assert.deepEqual(config.transcripts, []);
});
