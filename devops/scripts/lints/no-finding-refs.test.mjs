import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { verificationEnvironment } from '../git-environment.mjs';
import { runLintCommand } from './cli.mjs';
import { collectLint, LINT_NAMES } from './collect.mjs';
import { readLintConfig } from './config.mjs';
import * as lint from './no-finding-refs.mjs';

const checkout = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));

// This file obeys the rule it tests: every numbered finding ID is assembled at
// run time, so no literal one appears in the source.
const findingId = (digits, prefix = 'F') => [prefix, digits].join('-');
const wrappedId = (digits, prefix = 'F') => `${prefix}-\n${digits}`;

const reference = (line = 1) => ({ code: 'finding-reference', line });

for (const { label, text, file, expected } of [
  {
    label: 'a numbered finding ID in Markdown prose',
    text: `The archive check passed (${findingId('0115')}).`,
    file: 'docs/guide.md',
    expected: [reference()],
  },
  {
    label: 'a numbered finding ID in a JavaScript comment',
    text: `const limit = 3;\n// keeps the retry bound from ${findingId('0042')}\n`,
    file: 'tools/lib/retry.mjs',
    expected: [reference(2)],
  },
  {
    label: 'a non-numbered placeholder',
    text: 'Each row keeps one stable finding ID (`F-<NNNN>`), never reused.',
    file: 'workflow/RECORDS.md',
    expected: [],
  },
  {
    label: 'a numbered finding ID or anchor inside a public URL is rejected',
    text: `See https://example.com/issues/${findingId('0099')} and http://example.com/report.md#${findingId('0001', 'f')}.`,
    file: 'docs/guide.md',
    expected: [reference(), reference()],
  },
  {
    label: 'a finding ID wrapped across a line break is reported where it starts',
    text: `Line one ends with ${wrappedId('0099')} on line two.`,
    file: 'docs/guide.md',
    expected: [reference(1)],
  },
]) {
  test(`no-finding-refs: ${label}`, () => {
    const actual = lint.noFindingRefFindings(text, file).map(({ code, line, path }) => {
      assert.equal(path, file);
      return { code, line };
    });
    assert.deepEqual(actual, expected);
  });
}

// Token boundaries: an ASCII letter or digit on either side joins the token to
// a longer word and hides it, matched case-insensitively; an underscore, any
// other punctuation and non-ASCII text delimit it on both sides.
const tokens = (text) =>
  lint.noFindingRefFindings(text, 'docs/guide.md').map(({ message }) => message.slice(1, message.indexOf('`', 1)));

for (const { label, text, expected } of [
  { label: 'an underscore before the token', text: `_${findingId('0194')}`, expected: [findingId('0194')] },
  { label: 'an underscore after the token', text: `${findingId('0194')}_`, expected: [findingId('0194')] },
  {
    label: 'an identifier with underscores on both sides',
    text: `const guard_${findingId('0194')}_check = true;`,
    expected: [findingId('0194')],
  },
  {
    label: 'a path segment',
    text: `docs/notes_${findingId('0194')}.md and docs/${findingId('0195')}_notes.md`,
    expected: [findingId('0194'), findingId('0195')],
  },
  {
    label: 'a Markdown anchor',
    text: `[brief](report.md#${findingId('0194', 'f')}) and [x](#${findingId('0195', 'f')}_detail)`,
    expected: [findingId('0194', 'f'), findingId('0195', 'f')],
  },
  { label: 'lowercase prefix', text: `see ${findingId('0194', 'f')}.`, expected: [findingId('0194', 'f')] },
  {
    label: 'ASCII letters or digits on either side',
    text: `x${findingId('0194')} 9${findingId('0195')} ${findingId('0196')}a ${findingId('0197')}Z`,
    expected: [],
  },
  {
    label: 'non-ASCII punctuation and letters delimit',
    text: `é${findingId('0194')} ${findingId('0195')}é —${findingId('0196')}—`,
    expected: [findingId('0194'), findingId('0195'), findingId('0196')],
  },
  {
    label: 'the Kelvin sign and long s, which case-fold to ASCII letters, still join, as before',
    text: `\u{212A}${findingId('0194')} ${findingId('0195')}\u{17F}`,
    expected: [],
  },
]) {
  test(`no-finding-refs boundary: ${label}`, () => {
    assert.deepEqual(tokens(text), expected);
  });
}

// Cross-line continuation leaders: trim the second line's leading //, #, * or >
// only when both adjacent lines share that same leader after indentation, with
// # and * counting only before horizontal whitespace or end of line.
const reported = (text) =>
  lint.noFindingRefFindings(text, 'docs/guide.md').map(({ line, message }) => ({
    line,
    token: message.slice(1, message.indexOf('`', 1)),
  }));

for (const { label, text, expected } of [
  {
    label: 'matching // leaders with and without space',
    text: '  // guards F-\n    // 0041\n// guards F-\n//0042\n',
    expected: [
      { line: 1, token: findingId('0041') },
      { line: 3, token: findingId('0042') },
    ],
  },
  {
    label: 'matching # leaders with horizontal whitespace',
    text: '  # guards F-\n  #\t0043\n',
    expected: [{ line: 1, token: findingId('0043') }],
  },
  {
    label: 'matching * leaders in a block comment',
    text: ' * guards F-\n * 0044\n',
    expected: [{ line: 1, token: findingId('0044') }],
  },
  {
    label: 'matching > leaders with and without space',
    text: '> guards F-\n> 0045\n  > guards F-\n  >0046\n',
    expected: [
      { line: 1, token: findingId('0045') },
      { line: 3, token: findingId('0046') },
    ],
  },
  {
    label: 'plain wrap preserves start-line reporting',
    text: 'intro line\nwraps F-\n  0047 on line three.\n',
    expected: [{ line: 2, token: findingId('0047') }],
  },
  {
    label: 'a leader on the first line only is a plain wrap',
    text: '// guards F-\n0052 continues\n',
    expected: [{ line: 1, token: findingId('0052') }],
  },
  {
    label: 'mixed leaders stay clean',
    text: '// guards F-\n# 0048\n> guards F-\n* 0048\n',
    expected: [],
  },
  {
    label: 'unmatched leaders on the second line stay clean',
    text: 'plain line F-\n// 0049\n/* guards F-\n * 0049\n',
    expected: [],
  },
  {
    label: 'nonleader # and * without horizontal whitespace stay clean',
    text: '#topic F-\n#0050\n*emph F-\n*0050*\n**bold F-\n**0050**\n',
    expected: [],
  },
  {
    label: 'unrelated Markdown headings stay clean',
    text: 'plain prose F-\n# 0051 overview\n## Heading F-\n## 0051\n# Heading F-\n## 0051\n',
    expected: [],
  },
]) {
  test(`no-finding-refs leader: ${label}`, () => {
    assert.deepEqual(reported(text), expected);
  });
}

// A complete reference on a line is reported once, as written; joining it to
// digits or an underscore that open the next line must not invent a longer
// reference, while a reference genuinely split across the break is still found.
for (const { label, text, expected } of [
  {
    label: 'a complete reference followed by digits on the next line',
    text: `ends with ${findingId('0194')}\n23 more\n`,
    expected: [{ line: 1, token: findingId('0194') }],
  },
  {
    label: 'a complete reference with trailing spaces followed by digits after a matching leader',
    text: `// ends with ${findingId('0194')}  \n// 23 more\n`,
    expected: [{ line: 1, token: findingId('0194') }],
  },
  {
    label: 'a complete reference followed by an underscore on the next line',
    text: `ends with ${findingId('0194')}\n_more\n`,
    expected: [{ line: 1, token: findingId('0194') }],
  },
  {
    label: 'a split after the hyphen',
    text: 'ends with F-\n0194 more\n',
    expected: [{ line: 1, token: findingId('0194') }],
  },
  {
    label: 'a split before the hyphen',
    text: 'ends with F\n-0194 more\n',
    expected: [{ line: 1, token: findingId('0194') }],
  },
  {
    label: 'a complete reference and a split on the same line',
    text: `see ${findingId('0194')} and F-\n0195 more\n`,
    expected: [
      { line: 1, token: findingId('0194') },
      { line: 1, token: findingId('0195') },
    ],
  },
]) {
  test(`no-finding-refs join: ${label}`, () => {
    assert.deepEqual(reported(text), expected);
  });
}

test('no-finding-refs: the collector reads every listed authored file, whatever its type', () => {
  const contents = new Map([
    ['README.md', `See ${findingId('0007')}.`],
    ['.githooks/commit-msg', `#!/bin/sh\n# guards ${findingId('0008', 'f')}\n`],
    ['tests/skills/suites/a/case.json', `{ "criterion": "${findingId('0009')}" }`],
    ['tools/lib/clean.mjs', 'export const clean = true;\n'],
  ]);
  const outcome = lint.collectFindingRefs({ files: [...contents.keys()], read: (file) => contents.get(file) });
  assert.equal(outcome.lint, 'no-finding-refs-lint');
  assert.equal(outcome.skipped, null);
  assert.deepEqual(
    outcome.findings.map(({ code, path, line }) => ({ code, path, line })),
    [
      { code: 'finding-reference', path: 'README.md', line: 1 },
      { code: 'finding-reference', path: '.githooks/commit-msg', line: 2 },
      { code: 'finding-reference', path: 'tests/skills/suites/a/case.json', line: 1 },
    ],
  );
  assert.equal(outcome.summary, '4 file(s) scanned');
});

const lintRun = (contents) =>
  collectLint('no-finding-refs-lint', {
    files: [...contents.keys()],
    read: (file) => {
      if (contents.has(file)) return contents.get(file);
      throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
    },
  });
const configFile = 'devops/scripts/no-finding-refs-lint.json';
const allowlistFile = 'devops/scripts/no-finding-refs-lint-allowlist.json';
const configText = fs.readFileSync(path.join(checkout, configFile), 'utf8');
const summarize = (findings) => findings.map(({ code, path: file, line }) => ({ code, path: file, line }));

test('no-finding-refs: registered in the house lint inventory, excluding only non-authored trees', () => {
  assert.ok(LINT_NAMES.includes('no-finding-refs-lint'));
  const parsed = readLintConfig('no-finding-refs-lint', configText, configFile);
  assert.deepEqual(parsed.findings, []);
  assert.deepEqual(
    parsed.config.exclude.map(({ glob }) => glob),
    ['tools/vendor/**', 'plugins/peer/**'],
  );
  const outcome = lintRun(
    new Map([
      [configFile, configText],
      ['tools/vendor/dep.js', `// ${findingId('0001')}\n`],
      ['plugins/peer/workflow/RECORDS.md', `Generated copy (${findingId('0002')}).\n`],
      ['docs/bad.md', `Authored (${findingId('0004')}).\n`],
    ]),
  );
  assert.equal(outcome.skipped, null);
  assert.deepEqual(summarize(outcome.findings), [{ code: 'finding-reference', path: 'docs/bad.md', line: 1 }]);
});

test('no-finding-refs: an allowlist row cannot waive an authored reference', () => {
  const outcome = lintRun(
    new Map([
      [configFile, configText],
      [allowlistFile, JSON.stringify({ allow: [{ file: 'docs/allowed.md', reason: 'isolated fixture exception' }] })],
      ['docs/allowed.md', `Exception (${findingId('0003')}).\n`],
    ]),
  );
  assert.deepEqual(summarize(outcome.findings), [{ code: 'allowlist-not-permitted', path: allowlistFile, line: 1 }]);
  assert.match(outcome.notes.join('\n'), /not run: its configuration did not validate/u);
});

test('no-finding-refs: a configured exclusion cannot narrow the rule to skip authored files', () => {
  const widened = JSON.stringify({
    exclude: [...JSON.parse(configText).exclude, { glob: 'docs/**', reason: 'isolated fixture exclusion' }],
  });
  const outcome = lintRun(
    new Map([
      [configFile, widened],
      ['docs/excluded.md', `Excluded (${findingId('0005')}).\n`],
    ]),
  );
  assert.deepEqual(summarize(outcome.findings), [{ code: 'exclusion-not-permitted', path: configFile, line: 1 }]);
});

test('no-finding-refs: empty file list skips with a stated rationale', () => {
  const outcome = lint.collectFindingRefs({ files: [], read: () => '' });
  assert.equal(outcome.lint, 'no-finding-refs-lint');
  assert.equal(outcome.findings.length, 0);
  assert.ok(typeof outcome.skipped === 'string' && outcome.skipped.length > 0);
});

function gitFixture(t, sources, { exclude = [] } = {}) {
  const outer = fs.mkdtempSync(path.join(tmpdir(), 'finding-refs-'));
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
  const root = path.join(outer, 'repository');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(outer, 'empty-config'), '');
  const env = {
    ...verificationEnvironment(),
    GIT_CONFIG_GLOBAL: path.join(outer, 'empty-config'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root, env }).status, 0);
  if (exclude.length) {
    fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), `\n${exclude.join('\n')}\n`);
  }
  for (const [name, content] of Object.entries(sources)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return { root, env };
}

test('no-finding-refs: isolated CLI fixture rejects authored prose and code and ignores run-local records', (t) => {
  const rejected = gitFixture(t, {
    'docs/plan.md': `See [the brief](report.md#${findingId('0115', 'f')}) and ${findingId('0099')}.\n`,
    'tools/lib/worker.mjs': `// regression guard for ${findingId('0042')}\nexport const ok = true;\n`,
  });
  const badLines = [];
  const badStatus = runLintCommand(['no-finding-refs-lint'], {
    ...rejected,
    log: (line) => badLines.push(line),
  });
  assert.equal(badStatus, 1, badLines.join('\n'));
  assert.ok(
    badLines.some((line) => line.startsWith('docs/plan.md:1: [finding-reference]')),
    badLines.join('\n'),
  );
  assert.ok(
    badLines.some((line) => line.startsWith('tools/lib/worker.mjs:1: [finding-reference]')),
    badLines.join('\n'),
  );

  const clean = gitFixture(
    t,
    {
      'docs/plan.md': 'State the underlying issue, solution or rationale instead of a finding ID (`F-<NNNN>`).\n',
      'tools/lib/worker.mjs': '// Enforce bounded retries on transient failure.\nexport const ok = true;\n',
      '.peer-skills-and-workflows/runs/run_1/findings.md': `| ${findingId('0001')} | Open finding |\n`,
    },
    { exclude: ['.peer-skills-and-workflows/'] },
  );
  const cleanLines = [];
  const cleanStatus = runLintCommand(['no-finding-refs-lint'], {
    ...clean,
    log: (line) => cleanLines.push(line),
  });
  assert.equal(cleanStatus, 0, cleanLines.join('\n'));
  assert.ok(
    cleanLines.some((line) => line.includes('no findings')),
    cleanLines.join('\n'),
  );
});
