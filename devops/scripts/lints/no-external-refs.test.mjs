import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { collectExternalRefs, externalRefFindings } from './no-external-refs.mjs';

function repository(t) {
  const outer = mkdtempSync(path.join(tmpdir(), 'external-refs-'));
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  const repoRoot = path.join(outer, 'repo');
  for (const name of ['docs/guide', '.git', 'node_modules/cache'])
    mkdirSync(path.join(repoRoot, name), { recursive: true });
  for (const name of ['README.md', 'docs/guide/rule.md', '.git/local.md', 'node_modules/cache/local.md']) {
    writeFileSync(path.join(repoRoot, name), 'content');
  }
  mkdirSync(path.join(outer, 'sibling'));
  writeFileSync(path.join(outer, 'sibling', 'outside.md'), 'outside');
  return { repoRoot, outer };
}

for (const { label, file = 'docs/page.md', text, codes } of [
  { label: 'missing inline link', text: '[missing](guide/missing.md)', codes: ['unresolvable-link'] },
  { label: 'missing reference definition', text: '[rule]: guide/missing.md "title"', codes: ['unresolvable-link'] },
  {
    label: 'document-relative and root-relative targets',
    text: '[local](guide/rule.md#part) [root](docs/guide/rule.md)',
    codes: [],
  },
  { label: 'future filename in ordinary prose', text: 'Create `docs/future/file.md` next.', codes: [] },
  {
    label: 'public URL and local fragment',
    text: '[web](https://example.test/Users/account/file.md) [here](#part)',
    codes: [],
  },
  { label: 'link markup inside a list fence', text: '- ~~~markdown\n  [missing](guide/missing.md)\n  ~~~', codes: [] },
  {
    label: 'a list fence ends with its item, so an unindented link after it is checked',
    text: '- ~~~markdown\n[missing](guide/missing.md)',
    codes: ['unresolvable-link'],
  },
  {
    label: 'checking resumes after the fence',
    text: '```md\n[example](guide/missing.md)\n```\n[missing](guide/missing.md)',
    codes: ['unresolvable-link'],
  },
  { label: 'escaping prose path', text: 'Read ../../sibling/outside.md', codes: ['cross-repo-path'] },
  { label: 'escaping link reported once', text: '[outside](../../sibling/outside.md)', codes: ['cross-repo-path'] },
  {
    label: 'escaping path even inside a fence',
    text: '```md\n../../sibling/outside.md\n```',
    codes: ['cross-repo-path'],
  },
  {
    label: 'code paths are data',
    file: 'tools/example.mjs',
    text: 'const x = "../../sibling/outside.md"; // [example](missing/file.md)',
    codes: [],
  },
  // external-ref: the test intentionally carries the machine-local reference it checks
  {
    label: 'machine path also in code',
    file: 'tools/example.mjs',
    // external-ref: the fixture intentionally reproduces a machine-local reference to verify its rejection
    text: 'const x = "/Users/someone/work";',
    codes: ['dev-machine-path'],
  },
  // external-ref: the test intentionally carries the machine-local reference it checks
  { label: 'machine path also inside a fence', text: '```text\n/home/ada/work\n```', codes: ['dev-machine-path'] },
  {
    label: 'same-line reasoned exception',
    text: '[missing](guide/missing.md) <!-- external-ref: demonstrates a broken link -->',
    codes: [],
  },
  {
    label: 'previous-line reasoned exception',
    text: '<!-- external-ref: demonstrates a broken link -->\n[missing](guide/missing.md)',
    codes: [],
  },
  {
    label: 'reasonless marker is not an exception',
    text: '<!-- external-ref: -->\n[missing](guide/missing.md)',
    codes: ['unresolvable-link'],
  },
  {
    label: 'exception two lines above is too far',
    text: '<!-- external-ref: demonstrates a broken link -->\n\n[missing](guide/missing.md)',
    codes: ['unresolvable-link'],
  },
  {
    label: 'machine state is not repository content',
    text: '[git](.git/local.md) [deps](node_modules/cache/local.md)',
    codes: ['unresolvable-link', 'unresolvable-link'],
  },
]) {
  test(`external references: ${label}`, (t) => {
    const { repoRoot } = repository(t);
    const findings = externalRefFindings(text, file, { repoRoot });
    assert.deepEqual(
      findings.map(({ code }) => code),
      codes,
    );
    for (const finding of findings) {
      assert.equal(finding.path, file);
      assert.ok(Number.isInteger(finding.line) && finding.line > 0);
      assert.ok(finding.message.length > 0);
    }
  });
}

// A link, image or reference-definition destination is read as CommonMark
// defines it: link syntax shown as code, or inside an HTML comment, is not a
// link; a destination in angle brackets may hold spaces and an unescaped
// balanced pair of parentheses belongs to it; backslash escapes are removed,
// and a percent escape is kept as written.
for (const { label, text, destinations } of [
  { label: 'link syntax in a code span', text: 'Write `[label](missing.md)` to link.', destinations: [] },
  { label: 'link syntax in an indented code block', text: 'Example:\n\n    [label](missing.md)', destinations: [] },
  {
    label: 'link syntax in a fence inside a blockquote',
    text: '> ```\n> [label](missing.md)\n> ```',
    destinations: [],
  },
  { label: 'link syntax in an HTML comment', text: '<!-- [label](missing.md) -->', destinations: [] },
  {
    label: 'an angle-bracket destination with a space',
    text: '[label](<README copy.md>)',
    destinations: ['README copy.md'],
  },
  { label: 'a destination with balanced parentheses', text: '[label](docs/a(b).md)', destinations: ['docs/a(b).md'] },
  {
    label: 'a backslash escape in a destination',
    text: '[label](missing\\_file.md)',
    destinations: ['missing_file.md'],
  },
  { label: 'a percent escape in a destination', text: '[label](my%20file.md)', destinations: ['my%20file.md'] },
  { label: 'an image destination', text: '![label](missing.png "title")', destinations: ['missing.png'] },
  {
    label: 'a reference definition destination',
    text: '[rule]: <guide/my missing.md> "title"',
    destinations: ['guide/my missing.md'],
  },
]) {
  test(`external references read a link destination as CommonMark does: ${label}`, (t) => {
    const { repoRoot } = repository(t);
    const findings = externalRefFindings(text, 'docs/page.md', { repoRoot });
    assert.deepEqual(
      findings.map(({ code, message }) => [code, message.slice(0, message.indexOf(' ('))]),
      destinations.map((destination) => ['unresolvable-link', destination]),
    );
  });
}

// A destination is reported on the line where it starts, and an
// `external-ref:` comment on the line above that line exempts it, wherever the
// link or definition begins. Each row gives a document and the lines its
// findings are on, and a version with the comment on the line above each
// destination, which reports nothing. Where that line can hold an HTML
// comment, the marker is one; a reference definition's label line cannot, so
// there the marker is label text, which the lint matches anywhere on a line.
for (const { label, text, lines, exempted } of [
  {
    label: 'a link wrapped across lines is on the line of its destination',
    text: '[the rule\n](guide/missing.md)',
    lines: [2],
    exempted: '[the rule <!-- external-ref: waits for the guide -->\n](guide/missing.md)',
  },
  {
    label: 'a marker two lines above the destination of a wrapped link exempts nothing',
    text: 'external-ref: waits for the guide\n[the\nrule](guide/missing.md)',
    lines: [3],
    exempted: 'external-ref: waits for the guide\n[the external-ref: waits for the guide\nrule](guide/missing.md)',
  },
  {
    label: 'a reference definition whose destination is on the next line is on that line',
    text: '[rule]:\n  guide/missing.md "title"',
    lines: [2],
    exempted: '[rule external-ref: waits for the guide]:\n  guide/missing.md "title"',
  },
  {
    label: 'a CRLF document numbers its lines at the carriage return and line feed',
    text: '[a](guide/missing.md)\r\n[b](guide/missing.md)\r\n',
    lines: [1, 2],
    exempted: '<!-- external-ref: waits for the guide -->\r\n[b](guide/missing.md)\r\n',
  },
  {
    label: 'a document with a byte-order mark numbers its lines as if it had none',
    text: '\uFEFF[a](guide/missing.md)\n\n[rule]:\nguide/missing.md',
    lines: [1, 4],
    exempted:
      '\uFEFF[a external-ref: waits for the guide](guide/missing.md)\n\n[rule external-ref: waits]:\nguide/missing.md',
  },
]) {
  test(`external references: ${label}`, (t) => {
    const { repoRoot } = repository(t);
    const reported = (document) =>
      externalRefFindings(document, 'docs/page.md', { repoRoot }).map(({ code, line }) => [code, line]);
    assert.deepEqual(
      reported(text),
      lines.map((line) => ['unresolvable-link', line]),
    );
    assert.deepEqual(reported(exempted), []);
  });
}

test('external references reject an existing directory symlink outside the checkout', (t) => {
  const { repoRoot, outer } = repository(t);
  symlinkSync(
    path.join(outer, 'sibling'),
    path.join(repoRoot, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const findings = externalRefFindings('[outside](linked/outside.md)', 'README.md', { repoRoot });
  assert.deepEqual(
    findings.map(({ code }) => code),
    ['cross-repo-path'],
  );
});

test('external references aggregate independent defects with their actual line numbers', (t) => {
  const { repoRoot } = repository(t);
  // external-ref: two prohibited path forms exercise aggregate diagnostic reporting
  const text = '[missing](guide/missing.md)\n/Users/ada/work and ~bob/file\n../../sibling/outside.md';
  assert.deepEqual(
    externalRefFindings(text, 'docs/page.md', { repoRoot }).map(({ code, path, line }) => ({ code, path, line })),
    [
      { code: 'unresolvable-link', path: 'docs/page.md', line: 1 },
      { code: 'dev-machine-path', path: 'docs/page.md', line: 2 },
      { code: 'tilde-account', path: 'docs/page.md', line: 2 },
      { code: 'cross-repo-path', path: 'docs/page.md', line: 3 },
    ],
  );
});

test('a repository filename beginning with two periods is not parent traversal', (t) => {
  const { repoRoot } = repository(t);
  writeFileSync(path.join(repoRoot, '..notes.md'), 'notes');
  for (const [file, text] of [
    ['README.md', '[notes](..notes.md)'],
    ['docs/page.md', '[root notes](..notes.md) and the future ..draft/plan.md'],
  ]) {
    assert.deepEqual(externalRefFindings(text, file, { repoRoot }), [], `${file}: ${text}`);
  }
});

test('external collector reads supported code, config, Markdown and tests, leaving binary content unread', (t) => {
  const { repoRoot } = repository(t);
  const sources = {
    'docs/page.md': '[missing](guide/missing.md)',
    // external-ref: fixture content must reproduce a machine-local reference
    'tools/feature.mjs': 'const root = "/home/ada/work";',
    // external-ref: fixture deliberately annotated inside its content
    'tools/test/fixture.test.mjs': '// external-ref: reproduces the literal under test\n/home/ada/work',
    // external-ref: fixture content must reproduce an account-qualified path
    '.githooks/commit-msg': '// run ~bob/work',
    'package.json': '{"name":"portable"}',
    'assets/icon.png': 'binary input is not in the text scope',
  };
  const reads = [];
  const outcome = collectExternalRefs({
    files: Object.keys(sources),
    repoRoot,
    read: (file) => {
      reads.push(file);
      return sources[file];
    },
  });
  assert.equal(outcome.lint, 'no-external-refs-lint');
  assert.equal(outcome.skipped, null);
  assert.deepEqual(
    reads,
    Object.keys(sources).filter((file) => file !== 'assets/icon.png'),
  );
  assert.deepEqual(
    outcome.findings.map(({ code, path, line }) => ({ code, path, line })),
    [
      { code: 'unresolvable-link', path: 'docs/page.md', line: 1 },
      { code: 'dev-machine-path', path: 'tools/feature.mjs', line: 1 },
      { code: 'tilde-account', path: '.githooks/commit-msg', line: 1 },
    ],
  );
  assert.match(outcome.summary, /5.*file/u);
});

test('external collector continues past every independent file-read failure', (t) => {
  const { repoRoot } = repository(t);
  const outcome = collectExternalRefs({
    files: ['tools/locked.mjs', 'docs/locked.md', 'docs/page.md'],
    repoRoot,
    read: (file) => {
      if (file !== 'docs/page.md') throw new Error('permission denied');
      return '[missing](guide/missing.md)';
    },
  });
  assert.deepEqual(
    outcome.findings.map(({ code, path, line }) => ({ code, path, line })),
    [
      { code: 'file-read-error', path: 'tools/locked.mjs', line: 1 },
      { code: 'file-read-error', path: 'docs/locked.md', line: 1 },
      { code: 'unresolvable-link', path: 'docs/page.md', line: 1 },
    ],
  );
});

test('external collector reports an auditable skip when no supported text content exists', (t) => {
  const { repoRoot } = repository(t);
  const outcome = collectExternalRefs({
    files: ['assets/icon.png', 'LICENSE'],
    repoRoot,
    read: () => assert.fail('unsupported content must not be read'),
  });
  assert.deepEqual(outcome.findings, []);
  assert.match(outcome.skipped ?? '', /supported|text|content|extension/u);
});

// The guide names the extensions this lint reads; each is read, and a file of
// another type is not.
for (const extension of ['md', 'json', 'yaml', 'yml', 'toml', 'txt', 'js', 'mjs', 'cjs', 'sh']) {
  test(`external collector reads a .${extension} file`, (t) => {
    const { repoRoot } = repository(t);
    const file = `docs/sample.${extension}`;
    const reads = [];
    collectExternalRefs({
      files: [file],
      repoRoot,
      read: (name) => {
        reads.push(name);
        return 'content';
      },
    });
    assert.deepEqual(reads, [file]);
  });
}

for (const extension of ['png', 'ts', 'py', 'rs']) {
  test(`external collector leaves a .${extension} file unread`, (t) => {
    const { repoRoot } = repository(t);
    const outcome = collectExternalRefs({
      files: [`docs/sample.${extension}`],
      repoRoot,
      read: () => assert.fail('a file outside the documented extensions is not read'),
    });
    assert.match(outcome.skipped ?? '', /no supported text file/u);
  });
}
