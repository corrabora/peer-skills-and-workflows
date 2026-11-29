import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLintConfig } from './config.mjs';
import { EXCLUSION_STALE, applyExclusions } from './exclusions.mjs';
import { spawnLimited } from '../test-spawn.mjs';

const lint = 'no-external-refs-lint';
const configPath = `devops/scripts/${lint}.json`;
const row = (glob) => ({ glob, reason: 'generated inputs are checked at their authored source' });
function exclude(files, rows, options = {}) {
  const parsed = readLintConfig(lint, JSON.stringify({ exclude: rows }), configPath);
  assert.deepEqual(parsed.findings, [], 'the matcher receives only valid configuration');
  return applyExclusions({ lint, files, exclude: parsed.config.exclude, configPath, walked: true, ...options });
}

test('a directory-wide exclusion removes all descendants and reports the pruned tree once', () => {
  const outcome = exclude(['generated/a.md', 'generated/nested/b.mjs', 'docs/guide.md'], [row('generated/**')]);
  assert.deepEqual(outcome.files, ['docs/guide.md']);
  assert.deepEqual(outcome.findings, []);
  assert.equal(outcome.notes.length, 1);
  assert.match(outcome.notes[0], /generated/u);
  assert.match(outcome.notes[0], /authored source/u);
});

test('a glob matching the directory itself prunes its content too', () => {
  const outcome = exclude(['generated/a.md', 'generated/nested/b.mjs', 'docs/guide.md'], [row('generated')]);
  assert.deepEqual(outcome.files, ['docs/guide.md']);
  assert.equal(outcome.notes.length, 1);
});

test('a narrow glob excludes matching files while preserving siblings and deeper files', () => {
  const outcome = exclude(['docs/a.md', 'docs/b.md', 'docs/code.mjs', 'docs/nested/c.md'], [row('docs/*.md')]);
  assert.deepEqual(outcome.files, ['docs/code.mjs', 'docs/nested/c.md']);
  assert.deepEqual(outcome.findings, []);
  assert.equal(outcome.notes.length, 2);
});

test('whole-segment globstar spans zero or multiple directory segments and question mark spans one code point', () => {
  const outcome = exclude(
    ['a1.md', 'nested/a2.md', 'nested/deep/a3.md', 'nested/a12.md', 'nested/b2.md'],
    [row('**/a?.md')],
  );
  assert.deepEqual(outcome.files, ['nested/a12.md', 'nested/b2.md']);
  assert.deepEqual(outcome.findings, []);
});

// Every character the configuration admits other than `*`, `?` and `/` is
// literal, including those that would mean something in a regular
// expression, so a name holding one is excluded by its own spelling alone.
test('a glob holding a regular-expression character excludes only the file it spells, not a look-alike', () => {
  const literal = ['a+b.md', 'c(1).md', 'd$e.md', 'f|g.md', 'h^i.md'];
  const lookAlikes = ['aab.md', 'a+bxmd', 'c1.md', 'd.md', 'f', 'g.md', 'hi.md'];
  for (const glob of literal) {
    const outcome = exclude([...literal, ...lookAlikes], [row(glob)]);
    assert.deepEqual(
      outcome.files,
      [...literal, ...lookAlikes].filter((file) => file !== glob),
      glob,
    );
    assert.deepEqual(outcome.findings, [], glob);
  }
});

test('every stale exclusion is reported with its configuration address after a completed scope traversal', () => {
  const outcome = exclude(['docs/guide.md'], [row('gone/**'), row('old/*.mjs')]);
  assert.deepEqual(
    outcome.findings.map(({ code, path, pointer, line }) => ({ code, path, pointer, line })),
    [
      { code: 'exclusion-stale', path: configPath, pointer: '/exclude/0', line: 1 },
      { code: 'exclusion-stale', path: configPath, pointer: '/exclude/1', line: 1 },
    ],
  );
  assert.ok(outcome.findings.every(({ message }) => message.includes('gone') || message.includes('old')));
});

test('a lint that did not walk its scope cannot conclude that exclusions are stale', () => {
  const outcome = exclude([], [row('gone/**')], { walked: false });
  assert.deepEqual(outcome.findings, []);
});

test('each overlapping row is independently consumed when it matches a current file', () => {
  const outcome = exclude(['generated/a.md', 'generated/a.mjs'], [row('generated/**'), row('generated/*.md')]);
  assert.deepEqual(outcome.files, []);
  assert.deepEqual(outcome.findings, []);
});

test('matching is portable across manifest path separators and respects directory boundaries', () => {
  const outcome = exclude(['generated\\a.md', 'generated-more/b.md', 'generatedness/c.md'], [row('generated/**')]);
  assert.deepEqual(outcome.files, ['generated-more/b.md', 'generatedness/c.md']);
});

// A glob of many `**` segments that matches nothing must still be decided
// promptly. The matcher runs synchronously, which a test timer cannot
// interrupt, so it runs in a child that the spawn limit kills if it hangs.
test('a glob of many globstar segments over a deep path it does not match is decided, and the row is stale', () => {
  const glob = `${Array.from({ length: 24 }, () => '**').join('/')}/x.md`;
  const file = `${Array.from({ length: 29 }, (_, index) => `d${index}`).join('/')}/y.md`;
  const program = `import { readLintConfig } from ${JSON.stringify(new URL('./config.mjs', import.meta.url).href)};
import { applyExclusions } from ${JSON.stringify(new URL('./exclusions.mjs', import.meta.url).href)};
const parsed = readLintConfig(${JSON.stringify(lint)}, ${JSON.stringify(JSON.stringify({ exclude: [row(glob)] }))}, ${JSON.stringify(configPath)});
const outcome = applyExclusions({ lint: ${JSON.stringify(lint)}, files: [${JSON.stringify(file)}], exclude: parsed.config.exclude, configPath: ${JSON.stringify(configPath)}, walked: true });
console.log(JSON.stringify({ invalid: parsed.findings, ...outcome }));`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnLimited(process.execPath, ['--input-type=module', '-e', program], { env, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), {
    invalid: [],
    files: [file],
    findings: [
      {
        code: EXCLUSION_STALE,
        path: configPath,
        line: 1,
        pointer: '/exclude/0',
        message: `exclusion ${glob} matches no file this lint reads; remove it with the content it covered`,
      },
    ],
    notes: [],
  });
});

// A glob built from `count` copies of `unit` joined by `separator`, between
// `prefix` and `suffix`. The child builds it from these few values, so a long
// glob never has to fit on a command line.
const repeated = ({ prefix = '', unit, count, separator = '', suffix = '' }) =>
  `${prefix}${Array.from({ length: count }, () => unit).join(separator)}${suffix}`;

// Decide `shape`, a `repeated` glob, against `file` in a child that the spawn
// limit kills if matching hangs, and return the child's parsed outcome.
function decideInChild(shape, file) {
  const program = `import { readLintConfig } from ${JSON.stringify(new URL('./config.mjs', import.meta.url).href)};
import { applyExclusions } from ${JSON.stringify(new URL('./exclusions.mjs', import.meta.url).href)};
const repeated = ${repeated.toString()};
const [shape, file] = process.argv.slice(1);
const rows = [{ glob: repeated(JSON.parse(shape)), reason: ${JSON.stringify(row('').reason)} }];
const parsed = readLintConfig(${JSON.stringify(lint)}, JSON.stringify({ exclude: rows }), ${JSON.stringify(configPath)});
const outcome = applyExclusions({ lint: ${JSON.stringify(lint)}, files: [file], exclude: parsed.config.exclude, configPath: ${JSON.stringify(configPath)}, walked: true });
console.log(JSON.stringify({ invalid: parsed.findings, ...outcome }));`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnLimited(process.execPath, ['--input-type=module', '-e', program, JSON.stringify(shape), file], {
    env,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

// Stars within one segment and globstar segments are both decided in time
// bounded by the glob and the path, so neither a run of stars that cannot
// match nor thousands of `**` segments stalls the lint or exhausts its stack.
for (const [what, shape, file] of [
  [
    'a segment of many stars against a long name it does not match',
    { prefix: 'docs/', unit: '*a', count: 25, suffix: '*b' },
    `docs/${'a'.repeat(40)}`,
  ],
  [
    'thousands of globstar segments against a file they do not match',
    { unit: '**', count: 12_000, separator: '/', suffix: '/zz' },
    'visible.mjs',
  ],
]) {
  test(`${what} is decided, the file is kept and the row is stale`, () => {
    const glob = repeated(shape);
    assert.deepEqual(decideInChild(shape, file), {
      invalid: [],
      files: [file],
      findings: [
        {
          code: EXCLUSION_STALE,
          path: configPath,
          line: 1,
          pointer: '/exclude/0',
          message: `exclusion ${glob} matches no file this lint reads; remove it with the content it covered`,
        },
      ],
      notes: [],
    });
  });
}

// `?` is one Unicode code point: a character outside the Basic Multilingual
// Plane is one, though JavaScript stores it as two code units, and a letter
// written with a combining accent is two, though it shows as one.
test('question mark matches one code point, not one code unit or one displayed character', () => {
  const emoji = 'docs/\u{1F600}.md';
  const decomposed = 'docs/e\u0301.md';
  assert.equal([...decomposed].length, 'docs/??.md'.length, 'the accent is a code point of its own');
  for (const [glob, file, excluded] of [
    ['docs/?.md', emoji, true],
    ['docs/??.md', emoji, false],
    ['docs/??.md', decomposed, true],
    ['docs/?.md', decomposed, false],
  ]) {
    const outcome = exclude([file], [row(glob)]);
    assert.deepEqual(outcome.files, excluded ? [] : [file], `${glob} against ${JSON.stringify(file)}`);
  }
});

test('configuration rejects unsupported glob dialects instead of changing their meaning', () => {
  const invalid = [
    '',
    '/root/**',
    './root/**',
    '../root/**',
    'a/../b',
    'a//b',
    'a/',
    'a/**tail',
    'a/[xy]',
    'a/{x,y}',
    'a\\b',
    'C:/root/**',
  ];
  const parsed = readLintConfig(lint, JSON.stringify({ exclude: invalid.map(row) }), configPath);
  assert.deepEqual(
    parsed.findings.map(({ code, pointer }) => ({ code, pointer })),
    invalid.map((_, index) => ({ code: 'exclusion-glob-invalid', pointer: `/exclude/${index}/glob` })),
  );
});
