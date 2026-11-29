// no-plan-refs-lint:allow these fixtures exercise the rule vocabulary through the shared loader
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { LINTS, collectLint, metadataPaths } from './collect.mjs';
import { LINT_NAMES } from './names.mjs';

const config = (lint) => `devops/scripts/${lint}.json`;
const allowlist = (lint) => `devops/scripts/${lint}-allowlist.json`;
const pen = ['Anchor', 'Beacon', 'Compass', 'Delta', 'Echo'].map((name) => `export class ${name} {}`).join('\n');
function repository(t, sources) {
  const repoRoot = mkdtempSync(path.join(tmpdir(), 'lint-loader-'));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  mkdirSync(path.join(repoRoot, 'docs'));
  writeFileSync(path.join(repoRoot, 'README.md'), '# Fixture');
  const reads = [];
  return {
    repoRoot,
    files: Object.keys(sources),
    reads,
    read: (file) => {
      reads.push(file);
      if (!Object.hasOwn(sources, file)) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
      if (sources[file] instanceof Error) throw sources[file];
      return sources[file];
    },
  };
}

for (const { lint, sources, code, file } of [
  {
    lint: 'module-root-lint',
    sources: { 'index.mjs': 'function implementation() {}' },
    code: 'module-root-definition',
    file: 'index.mjs',
  },
  {
    lint: 'holding-pen-lint',
    sources: { 'tools/domain.mjs': pen },
    code: 'holding-pen-concerns',
    file: 'tools/domain.mjs',
  },
  {
    lint: 'no-plan-refs-lint',
    sources: { 'tools/domain.mjs': '// Plan 005' },
    code: 'plan-reference',
    file: 'tools/domain.mjs',
  },
  {
    lint: 'no-external-refs-lint',
    // external-ref: the fixture reproduces the machine-local reference the collector must reject
    sources: { 'tools/domain.mjs': 'const root = "/home/ada/work";' },
    code: 'dev-machine-path',
    file: 'tools/domain.mjs',
  },
  {
    lint: 'no-transcript-refs-lint',
    sources: {
      [config('no-transcript-refs-lint')]: JSON.stringify({ transcripts: ['ai/log'] }),
      'docs/intent.md': 'Read ai/log/session.',
    },
    code: 'transcript-reference',
    file: 'docs/intent.md',
  },
]) {
  test(`the shared loader delegates to ${lint} with its validated settings`, (t) => {
    const fixture = repository(t, sources);
    const outcome = collectLint(lint, fixture);
    assert.equal(outcome.lint, lint);
    assert.deepEqual(
      outcome.findings.map(({ code, path }) => ({ code, path })),
      [{ code, path: file }],
    );
  });
}

// Each lint's own rule codes, as its collector produces them, are the only
// codes an allowlist row may exempt; the row is consumed, so it is not stale.
for (const { lint, sources, file } of [
  { lint: 'module-root-lint', sources: { 'index.mjs': 'function implementation() {}' }, file: 'index.mjs' },
  { lint: 'holding-pen-lint', sources: { 'tools/domain.mjs': pen }, file: 'tools/domain.mjs' },
  {
    lint: 'holding-pen-lint',
    sources: { 'tools/utils.mjs': ['Anchor', 'Beacon', 'Compass'].map((name) => `export class ${name} {}`).join('\n') },
    file: 'tools/utils.mjs',
  },
  { lint: 'no-plan-refs-lint', sources: { 'tools/domain.mjs': '// Plan 005' }, file: 'tools/domain.mjs' },
  {
    lint: 'no-external-refs-lint',
    // external-ref: the fixture reproduces the machine-local reference the exception covers
    sources: { 'tools/domain.mjs': 'const root = "/home/ada/work";' },
    file: 'tools/domain.mjs',
  },
  {
    lint: 'no-transcript-refs-lint',
    sources: {
      [config('no-transcript-refs-lint')]: JSON.stringify({ transcripts: ['ai/log'] }),
      'docs/intent.md': 'Read ai/log/session.',
    },
    file: 'docs/intent.md',
  },
]) {
  test(`an allowlist row exempts ${lint}'s own finding at ${file} through the shared loader`, (t) => {
    const fixture = repository(t, {
      ...sources,
      [allowlist(lint)]: JSON.stringify({ allow: [{ file, reason: 'accepted for this fixture' }] }),
    });
    const outcome = collectLint(lint, fixture);
    assert.deepEqual(outcome.findings, []);
    assert.ok(outcome.notes.some((note) => note.includes(file) && note.includes('accepted for this fixture')));
  });
}

// The registry lists the lints from `names.mjs` without loading them, so the
// loader must define exactly those lints, in that order: a lint named in one
// place and not the other would run without a definition or never run.
test('the loader defines exactly the lints names.mjs lists, in its order', () => {
  assert.deepEqual(Object.keys(LINTS), [...LINT_NAMES]);
});

test('the lint definitions reject mutation and an allowlisted unreadable file still reports a read error', (t) => {
  const lint = 'holding-pen-lint';
  const definition = LINTS[lint];
  const { allowCodes, collect } = definition;
  const originalLength = allowCodes.length;
  try {
    assert.throws(() => allowCodes.push('file-read-error'), TypeError);
    assert.throws(() => {
      definition.collect = () => ({ findings: [] });
    }, TypeError);
  } finally {
    if (allowCodes.length !== originalLength) allowCodes.length = originalLength;
    if (definition.collect !== collect) definition.collect = collect;
  }

  const file = 'tools/domain.mjs';
  const fixture = repository(t, {
    [allowlist(lint)]: JSON.stringify({ allow: [{ file, reason: 'accepted source finding for this fixture' }] }),
    [file]: Object.assign(new Error('access denied'), { code: 'EACCES' }),
  });
  assert.deepEqual(
    collectLint(lint, fixture).findings.map(({ code, path }) => ({ code, path })),
    [{ code: 'file-read-error', path: file }],
  );
});

// Listing the lints must not load any of them, their parsers or the modules
// those need, so `names.mjs` imports nothing.
test('names.mjs imports nothing', () => {
  const source = readFileSync(new URL('./names.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bimport\b|\brequire\s*\(/u);
});

// A file whose format has no comment syntax the transcript lint knows, such
// as Ruby, cannot carry a directive: its references are reported, and the
// exact-file allowlist row, with its reason, is the only exception route.
// The row is judged like any other: it needs a reason and must still match.
test('an exact reasoned allowlist row is the route for a transcript reference in a Ruby file, whose markers exempt nothing', (t) => {
  const lint = 'no-transcript-refs-lint';
  const ruby =
    "# no-transcript-refs-lint:allow a marker Ruby would read as a comment\nroot = 'ai/log/one' # transcript-ref: shown";
  const sources = { [config(lint)]: JSON.stringify({ transcripts: ['ai/log'] }), 'tools/log.rb': ruby };
  const unallowed = collectLint(lint, repository(t, sources));
  assert.deepEqual(
    unallowed.findings.map(({ code, path, line }) => ({ code, path, line })),
    [{ code: 'transcript-reference', path: 'tools/log.rb', line: 2 }],
    'the markers in the Ruby file are not directives: the reference is reported and no bare directive is',
  );
  assert.match(
    unallowed.findings[0].message,
    /reasoned row in devops\/scripts\/no-transcript-refs-lint-allowlist\.json/u,
  );
  assert.ok(
    unallowed.findings[0].message.includes(`reasoned row in ${metadataPaths(lint).allowlistPath},`),
    'the remedy names the allowlist path the loader reads',
  );
  const allowed = collectLint(
    lint,
    repository(t, {
      ...sources,
      [allowlist(lint)]: JSON.stringify({
        allow: [
          { file: 'tools/log.rb', reason: 'the tool names the tree it maintains; Ruby has no comment syntax here' },
        ],
      }),
    }),
  );
  assert.deepEqual(allowed.findings, [], 'the exact reasoned row accepts the file');
  assert.ok(
    allowed.notes.some(
      (note) =>
        note.startsWith(`tools/log.rb exempted by ${allowlist(lint)} /allow/0 (`) &&
        note.includes('Ruby has no comment syntax here'),
    ),
    `the reason is echoed: ${allowed.notes.join(' | ')}`,
  );
  const unreasoned = collectLint(
    lint,
    repository(t, {
      ...sources,
      [allowlist(lint)]: JSON.stringify({ allow: [{ file: 'tools/log.rb', reason: ' ' }] }),
    }),
  );
  assert.deepEqual(
    unreasoned.findings.map(({ code, path, pointer }) => ({ code, path, pointer })),
    [{ code: 'allowlist-reason-missing', path: allowlist(lint), pointer: '/allow/0/reason' }],
    'a row without a reason stops the lint before any content is read',
  );
  assert.ok(unreasoned.notes.some((note) => note.includes('not run')));
  const stale = collectLint(
    lint,
    repository(t, {
      ...sources,
      'tools/log.rb': "root = 'elsewhere'",
      [allowlist(lint)]: JSON.stringify({ allow: [{ file: 'tools/log.rb', reason: 'once named the tree' }] }),
    }),
  );
  assert.deepEqual(
    stale.findings.map(({ code, path, pointer }) => ({ code, path, pointer })),
    [{ code: 'allowlist-stale', path: allowlist(lint), pointer: '/allow/0' }],
    'a row that matches no finding fails as stale',
  );
});

test('a manifest an index.js depends on that does not parse leaves the run incomplete and cannot be exempted', (t) => {
  const lint = 'module-root-lint';
  const fixture = repository(t, {
    'package.json': '{',
    'index.js': 'export const x = 1;',
    [allowlist(lint)]: JSON.stringify({
      allow: [
        { file: 'package.json', reason: 'an exception row cannot hide a parse failure' },
        { file: 'tools/old.mjs', reason: 'old root' },
      ],
    }),
  });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })),
    [{ code: 'manifest-parse-error', path: 'package.json' }],
  );
  assert.ok(outcome.notes.some((note) => /staleness.*not|incomplete/u.test(note)));
});

test('the shared loader applies exclusions before content reads and passes plan vocabulary through', (t) => {
  const lint = 'no-plan-refs-lint';
  const fixture = repository(t, {
    [config(lint)]: JSON.stringify({
      exclude: [{ glob: 'generated/**', reason: 'generated from authored sources' }],
      planWords: ['initiative'],
      planRoots: ['proposals'],
    }),
    'generated/bad.mjs': '// Plan 005',
    'tools/domain.mjs': '// initiative 12',
    'docs/intent.md': 'Plan 005 provenance',
  });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })),
    [{ code: 'plan-reference', path: 'tools/domain.mjs' }],
  );
  assert.equal(fixture.reads.includes('generated/bad.mjs'), false);
  assert.equal(fixture.reads.includes('docs/intent.md'), false);
  assert.ok(outcome.notes.some((note) => note.includes('generated') && note.includes('authored sources')));
});

test('independent malformed settings and allowlist records are both reported before source analysis stops', (t) => {
  const lint = 'holding-pen-lint';
  const fixture = repository(t, { [config(lint)]: '{', [allowlist(lint)]: '{', 'tools/domain.mjs': pen });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })).sort((a, b) => a.code.localeCompare(b.code)),
    [
      { code: 'allowlist-parse-error', path: allowlist(lint) },
      { code: 'config-parse-error', path: config(lint) },
    ],
  );
  assert.equal(fixture.reads.includes('tools/domain.mjs'), false);
  assert.ok(outcome.notes.some((note) => /not examined|not run|incomplete/u.test(note)));
});

test('an explicit null allowlist member stops the lint before any authored source is read', (t) => {
  const lint = 'holding-pen-lint';
  const fixture = repository(t, { [allowlist(lint)]: '{"allow":null}', 'tools/domain.mjs': pen });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(
    outcome.findings.map(({ code, path, pointer }) => ({ code, path, pointer })),
    [{ code: 'config-invalid-value', path: allowlist(lint), pointer: '/allow' }],
  );
  assert.equal(fixture.reads.includes('tools/domain.mjs'), false);
});

test('metadata read failures are independent located errors, while absent files alone mean defaults', (t) => {
  const lint = 'holding-pen-lint';
  const denied = () => Object.assign(new Error('permission denied'), { code: 'EACCES' });
  const fixture = repository(t, { [config(lint)]: denied(), [allowlist(lint)]: denied(), 'tools/domain.mjs': pen });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })).sort((a, b) => a.path.localeCompare(b.path)),
    [
      { code: 'file-read-error', path: allowlist(lint) },
      { code: 'file-read-error', path: config(lint) },
    ],
  );
  assert.equal(fixture.reads.includes('tools/domain.mjs'), false);
});

test('the shared loader applies an exact allowlist row without hiding independent files', (t) => {
  const lint = 'holding-pen-lint';
  const fixture = repository(t, {
    [allowlist(lint)]: JSON.stringify({ allow: [{ file: 'tools/wire.mjs', reason: 'mirrors an external schema' }] }),
    'tools/wire.mjs': pen,
    'tools/domain.mjs': pen,
  });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })),
    [{ code: 'holding-pen-concerns', path: 'tools/domain.mjs' }],
  );
  assert.ok(outcome.notes.some((note) => note.includes('tools/wire.mjs') && note.includes('external schema')));
});

test('unused allowlist rows fail after successful analysis of an applicable source scope', (t) => {
  const lint = 'holding-pen-lint';
  const fixture = repository(t, {
    [allowlist(lint)]: JSON.stringify({ allow: [{ file: 'tools/old.mjs', reason: 'old shape' }] }),
    'tools/domain.mjs': 'export class Request {}',
  });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(
    outcome.findings.map(({ code, path, pointer }) => ({ code, path, pointer })),
    [{ code: 'allowlist-stale', path: allowlist(lint), pointer: '/allow/0' }],
  );
});

test('an incomplete source parse stays loud and cannot establish stale exception rows', (t) => {
  const lint = 'holding-pen-lint';
  const fixture = repository(t, {
    [allowlist(lint)]: JSON.stringify({ allow: [{ file: 'tools/old.mjs', reason: 'old shape' }] }),
    'tools/domain.mjs': 'export const = 1;',
  });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })),
    [{ code: 'javascript-parse-error', path: 'tools/domain.mjs' }],
  );
  assert.ok(outcome.notes.some((note) => /staleness.*not|incomplete/u.test(note)));
});

test('a declared inapplicable transcript check reads no authored content and judges no stale rows', (t) => {
  const lint = 'no-transcript-refs-lint';
  const fixture = repository(t, {
    [config(lint)]: JSON.stringify({
      transcripts: [],
      exclude: [{ glob: 'absent/**', reason: 'not present in this scope' }],
    }),
    [allowlist(lint)]: JSON.stringify({ allow: [{ file: 'tools/old.mjs', reason: 'old shape' }] }),
    'tools/domain.mjs': 'const safe = 1;',
  });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(outcome.findings, []);
  assert.match(outcome.skipped ?? '', /no transcript tree.*declared/u);
  assert.equal(fixture.reads.includes('tools/domain.mjs'), false);
});

test('declared submodules are unread scope boundaries and each is noted', (t) => {
  const fixture = repository(t, {
    'vendor/component/foreign.mjs': '// Plan 005',
    'tools/domain.mjs': 'const safe = 1;',
  });
  const outcome = collectLint('no-plan-refs-lint', { ...fixture, submodules: ['vendor/component'] });
  assert.deepEqual(outcome.findings, []);
  assert.equal(fixture.reads.includes('vendor/component/foreign.mjs'), false);
  assert.ok(outcome.notes.some((note) => note.includes('vendor/component') && note.includes('submodule')));
});

test('an unregistered lint cannot become a clean no-op or read an arbitrary configuration path', (t) => {
  const fixture = repository(t, {});
  const outcome = collectLint('unknown-lint', fixture);
  assert.deepEqual(
    outcome.findings.map(({ code }) => code),
    ['config-unknown-lint'],
  );
  assert.deepEqual(fixture.reads, []);
});

test('a root that does not parse prevents a false stale-allowlist conclusion', (t) => {
  const lint = 'module-root-lint';
  const fixture = repository(t, {
    'index.mjs': 'export const = 1;',
    [allowlist(lint)]: JSON.stringify({ allow: [{ file: 'tools/old.mjs', reason: 'old root' }] }),
  });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })),
    [{ code: 'javascript-parse-error', path: 'index.mjs' }],
  );
  assert.ok(outcome.notes.some((note) => /staleness.*not|incomplete/u.test(note)));
});

// An exclusion that matches no file is stale, but only a complete run can say
// so: an incomplete run may have missed the files it would have matched.
test('a complete run reports an exclusion that matches no file as stale', (t) => {
  const lint = 'module-root-lint';
  const fixture = repository(t, {
    'index.mjs': "export { x } from './x.mjs';",
    [config(lint)]: JSON.stringify({ exclude: [{ glob: 'generated/**', reason: 'generated from authored sources' }] }),
  });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(
    outcome.findings.map(({ code, path, pointer }) => ({ code, path, pointer })),
    [{ code: 'exclusion-stale', path: config(lint), pointer: '/exclude/0' }],
  );
  assert.equal(
    outcome.notes.some((note) => note.startsWith('exclusion staleness not judged')),
    false,
    'a complete run judges staleness',
  );
});

test('an incomplete run judges no exclusion stale and says so', (t) => {
  const lint = 'module-root-lint';
  const fixture = repository(t, {
    'index.mjs': 'export const = 1;',
    [config(lint)]: JSON.stringify({ exclude: [{ glob: 'generated/**', reason: 'generated from authored sources' }] }),
  });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })),
    [{ code: 'javascript-parse-error', path: 'index.mjs' }],
  );
  assert.ok(
    outcome.notes.includes('exclusion staleness not judged: the lint was incomplete'),
    outcome.notes.join('\n'),
  );
});

test('a TypeScript root that does not parse prevents a false stale-allowlist conclusion', (t) => {
  const lint = 'module-root-lint';
  const fixture = repository(t, {
    'index.ts': 'export interface = {};',
    [allowlist(lint)]: JSON.stringify({ allow: [{ file: 'tools/old.ts', reason: 'old root' }] }),
  });
  const outcome = collectLint(lint, fixture);
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })),
    [{ code: 'typescript-parse-error', path: 'index.ts' }],
  );
  assert.ok(outcome.notes.some((note) => /staleness.*not|incomplete/u.test(note)));
});
