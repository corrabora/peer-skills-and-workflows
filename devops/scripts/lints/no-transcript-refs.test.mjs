import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALLOWANCE_HEADER_LINES } from './allowances.mjs';
import { collectTranscriptRefs, transcriptRefFindings } from './no-transcript-refs.mjs';

const ALLOWLIST = 'devops/scripts/no-transcript-refs-lint-allowlist.json';
const trees = ['ai/log', 'records/conversations'];
for (const { label, text, lines, file = 'docs/intent.md' } of [
  { label: 'a transcript filename', text: 'Read ai/log/session/index.md', lines: [1] },
  { label: 'a directory without an extension', text: '`ai/log/context/`', lines: [1] },
  { label: 'a tree on its own', text: 'ai/log', lines: [1] },
  { label: 'a template path with braces', text: '[record](ai/log/{engine}-{id}/index.md)', lines: [1] },
  { label: 'another declared root', text: 'records/conversations/session', lines: [1] },
  { label: 'a longer preceding word is not a boundary', text: 'xai/log/context', lines: [] },
  {
    label: 'independent references are all reported',
    text: 'ai/log/one and records/conversations/two\nai/log/three',
    lines: [1, 1, 2],
  },
  { label: 'the same reference is not repeated on a line', text: 'ai/log/one and ai/log/one', lines: [1] },
  {
    label: 'a deliberate same-line reference',
    text: 'ai/log/one <!-- transcript-ref: explains the log-maintenance format -->',
    lines: [],
  },
  {
    label: 'a deliberate previous-line reference in a code comment',
    file: 'tools/log-maintenance.mjs',
    text: "// transcript-ref: log tooling names the tree it maintains\nconst root = 'ai/log/one';",
    lines: [],
  },
  {
    label: 'a reasonless annotation cannot hide a reference',
    text: '<!-- transcript-ref: -->\nai/log/one',
    lines: [2],
  },
  {
    label: 'an annotation two lines away does not apply',
    text: '<!-- transcript-ref: example -->\n\nai/log/one',
    lines: [3],
  },
  {
    label: 'a whole file explains the transcript format',
    text: '<!-- no-transcript-refs-lint:allow specifies the transcript tree -->\nai/log/{engine}-{id}/index.md',
    lines: [],
  },
  {
    label: 'a reasonless whole-file marker is insufficient',
    text: '<!-- no-transcript-refs-lint:allow -->\nai/log/one',
    lines: [2],
  },
  {
    label: 'a file marker after the shared header window is too late',
    file: 'tools/log-maintenance.mjs',
    text: `${'\n'.repeat(ALLOWANCE_HEADER_LINES)}// no-transcript-refs-lint:allow example\nconst root = 'ai/log/one';`,
    lines: [ALLOWANCE_HEADER_LINES + 2],
  },
  // Genuine comments of every supported format keep their allowances.
  // The directive must be a comment of the file's own syntax; marker text in
  // prose, a code comment inside Markdown, a string, an inline code span, a
  // fenced example or a format without comments exempts nothing.
  {
    label: 'a code-comment marker in Markdown prose is not a Markdown comment',
    text: '// transcript-ref: not a comment here\nai/log/one',
    lines: [2],
  },
  {
    label: 'marker text in prose on the reference line',
    text: 'ai/log/one, with transcript-ref: words in running text',
    lines: [1],
  },
  {
    label: 'a directive quoted as an inline code example',
    text: '`ai/log/one <!-- transcript-ref: shown as an example -->`',
    lines: [1],
  },
  {
    label: 'a directive shown inside a fenced example',
    text: '```markdown\nai/log/one <!-- transcript-ref: shown as an example -->\n```',
    lines: [2],
  },
  {
    label: 'a whole-file directive shown inside a fenced example',
    text: '```markdown\n<!-- no-transcript-refs-lint:allow shown as an example -->\n```\nai/log/one',
    lines: [4],
  },
  {
    label: 'a marker inside a string literal',
    file: 'tools/log-maintenance.mjs',
    text: "const note = 'ai/log/one // transcript-ref: inside a string';",
    lines: [1],
  },
  {
    label: 'a marker in a file whose format has no comment syntax',
    file: 'config/log.json',
    text: '{ "note": "// transcript-ref: no comment syntax", "root": "ai/log/one" }',
    lines: [1],
  },
  {
    label: 'a longer token containing the marker',
    text: 'ai/log/one <!-- transcript-refs: longer token -->',
    lines: [1],
  },
  // Content that spans lines is still content: a directive-shaped line inside
  // a template literal, block scalar, multi-line string or code block
  // exempts neither the next line nor the file.
  {
    label: 'a directive-shaped line inside a multi-line template literal',
    file: 'tools/log-maintenance.mjs',
    text: 'const note = `\n// transcript-ref: shown inside a template\nai/log/one\n`;',
    lines: [3],
  },
  {
    label: 'a whole-file directive inside a multi-line template literal',
    file: 'tools/log-maintenance.mjs',
    text: "const note = `\n// no-transcript-refs-lint:allow shown inside a template\n`;\nconst root = 'ai/log/one';",
    lines: [4],
  },
  {
    label: 'a real comment after a closed multi-line template literal',
    file: 'tools/log-maintenance.mjs',
    text: "const note = `\nexample\n`; // transcript-ref: the tool names the tree it maintains\nconst root = 'ai/log/one';",
    lines: [],
  },
  {
    label: 'a directive-shaped line inside a YAML block scalar',
    file: 'config/notes.yml',
    text: 'note: |\n  # transcript-ref: shown inside a scalar\n  ai/log/one',
    lines: [3],
  },
  {
    label: 'a directive-shaped line inside a TOML multi-line string',
    file: 'config/notes.toml',
    text: 'note = """\n# transcript-ref: shown inside a string\nai/log/one\n"""',
    lines: [3],
  },
  {
    label: 'a directive-shaped line inside an indented Markdown code block',
    text: 'Example:\n\n    <!-- transcript-ref: shown as an example -->\n    ai/log/one',
    lines: [4],
  },
  // Genuine comments beside literals and their neighbors: text inside a
  // comment opens no string or scalar, so a genuine directive after
  // it exempts and a marker inside the literal beside it does not.
  {
    label: 'a genuine TOML comment after a comment holding triple quotes',
    file: 'config/notes.toml',
    text: '# use """ for multi-line strings\n# transcript-ref: the setting names the tree it declares\nroot = "ai/log/one"',
    lines: [],
  },
  {
    label: 'a whole-file marker inside a TOML string after a comment holding triple quotes',
    file: 'config/notes.toml',
    text: '# use """ for multi-line strings\nexample = """\n# no-transcript-refs-lint:allow shown as an example\n"""\nroot = "ai/log/one"',
    lines: [5],
  },
  {
    label: 'a genuine YAML comment after a comment holding a quote',
    file: 'config/notes.yml',
    text: '# example: "\n# transcript-ref: the workflow names the tree it uploads\npath: ai/log/one',
    lines: [],
  },
  {
    label: "a genuine YAML comment at the owning key's column after a compact sequence block scalar",
    file: 'config/workflow.yml',
    text: 'steps:\n  - run: |\n      echo hi\n    # transcript-ref: the step names the tree it uploads\n    path: ai/log/one',
    lines: [],
  },
  {
    label: 'a directive-shaped line inside a compact sequence block scalar',
    file: 'config/workflow.yml',
    text: 'steps:\n  - run: |\n      # transcript-ref: shown inside a scalar\n      ai/log/one',
    lines: [4],
  },
  {
    label: 'a one-line JSDoc directive',
    file: 'tools/log-maintenance.mjs',
    text: '/** transcript-ref: log tooling names the tree it maintains */\nconst root = "ai/log/one";',
    lines: [],
  },
  {
    label: 'a one-line JSDoc whole-file directive',
    file: 'tools/log-maintenance.mjs',
    text: '/** no-transcript-refs-lint:allow log tooling maintains the tree */\nconst root = "ai/log/one";',
    lines: [],
  },
  // Ordinary operators, literals and boundaries beside genuine directives: a
  // YAML block scalar's content indentation and header.
  {
    label: 'a genuine YAML comment dedented from block scalar content but deeper than the owning key',
    file: 'config/notes.yml',
    text: 'key: |\n    literal\n  # transcript-ref: the workflow names the tree it uploads\nnext: ai/log/one',
    lines: [],
  },
  {
    label: "a whole-file YAML directive between a compact sequence entry's key column and its scalar content",
    file: 'config/workflow.yml',
    text: 'steps:\n  - run: |\n      body\n     # no-transcript-refs-lint:allow the workflow uploads the tree\n    env: ai/log/one',
    lines: [],
  },
  {
    label: 'a directive-shaped line at the content indentation an explicit indicator sets',
    file: 'config/notes.yml',
    text: 'key: |2\n    deeper\n  # transcript-ref: shown inside a scalar\n  ai/log/one',
    lines: [4],
  },
  {
    label: 'a directive-shaped line inside a block scalar whose header puts the indentation indicator first',
    file: 'config/notes.yml',
    text: 'key: |2-\n  # transcript-ref: shown inside a scalar\n  ai/log/one\nother: ai/log/two',
    lines: [3, 4],
  },
  {
    label: 'a genuine YAML comment after a folded scalar whose header puts the chomping indicator first',
    file: 'config/notes.yml',
    text: 'key: >+1\n body\n# transcript-ref: the workflow names the tree it uploads\nnext: ai/log/one',
    lines: [],
  },
  // A YAML plain scalar ending in an indicator.
  {
    label: 'a genuine YAML comment indented after a plain scalar ending in `>`',
    file: 'config/notes.yml',
    text: 'note: a > b >\n  # transcript-ref: the workflow names the tree it uploads\nother: ai/log/one',
    lines: [],
  },
  {
    label: 'a whole-file YAML directive indented after a plain scalar ending in `|`',
    file: 'config/notes.yml',
    text: 'note: a | b |\n  # no-transcript-refs-lint:allow the workflow uploads the tree\nother: ai/log/one',
    lines: [],
  },
  {
    label: 'a directive-shaped line inside a tagged YAML block scalar',
    file: 'config/notes.yml',
    text: 'key: !!str |\n  # transcript-ref: shown inside a scalar\n  ai/log/one\nother: ai/log/two',
    lines: [3, 4],
  },
  // Ruby and Perl are not formats this repository's own work is written in,
  // so they have no comment syntax here: every reference in such a file is
  // reported, and a marker there, inline or at the top of the file, exempts
  // nothing; the allowlist is the route for such a file.
  {
    label: 'a reference in a Ruby file beside an ineffective same-line marker',
    file: 'tools/log.rb',
    text: "root = 'ai/log/one' # transcript-ref: the tool names the tree it maintains",
    lines: [1],
  },
  {
    label: 'a reference in a Ruby file after an ineffective previous-line marker',
    file: 'tools/log.rb',
    text: "# transcript-ref: the tool names the tree it maintains\nroot = 'ai/log/one'",
    lines: [2],
  },
  {
    label: 'references in a Ruby file after an ineffective whole-file marker, inside and outside a heredoc',
    file: 'tools/log.rb',
    text: "# no-transcript-refs-lint:allow the tool maintains the tree\nnote = <<EOS\nai/log/one\nEOS\nroot = 'ai/log/two'",
    lines: [3, 5],
  },
  {
    label: 'a reference in a Perl script after an ineffective whole-file marker',
    file: 'tools/log.pl',
    text: '# no-transcript-refs-lint:allow the tool maintains the tree\nmy $root = "ai/log/one";',
    lines: [2],
  },
  {
    label: 'a reference in a Perl module beside an ineffective same-line marker',
    file: 'lib/Log.pm',
    text: 'our $root = "ai/log/one"; # transcript-ref: the module names the tree it maintains',
    lines: [1],
  },
  {
    label: 'references in an extensionless script whose interpreter line names ruby',
    file: 'bin/log',
    text: "#!/usr/bin/env ruby\n# no-transcript-refs-lint:allow the tool maintains the tree\nroot = 'ai/log/one' # transcript-ref: shown",
    lines: [3],
  },
  {
    label: 'references in an extensionless script whose interpreter line names perl',
    file: 'bin/log',
    text: '#!/usr/bin/perl -w\n# transcript-ref: the tool names the tree it maintains\nmy $root = "ai/log/one";',
    lines: [3],
  },
]) {
  test(`transcript references: ${label}`, () => {
    const findings = transcriptRefFindings(text, file, { transcripts: trees, allowlistPath: ALLOWLIST });
    assert.deepEqual(
      findings.map(({ line }) => line),
      lines,
    );
    for (const finding of findings) {
      assert.equal(finding.path, file);
      assert.equal(finding.code, 'transcript-reference');
      assert.match(finding.message, /transcript/u);
    }
  });
}

test('the collector exempts a file on a genuine whole-file directive, scans one whose marker sits in a literal, and scans a Ruby file whatever markers it holds', () => {
  const sources = {
    'tools/genuine.toml':
      '# use """ in docstrings\n# no-transcript-refs-lint:allow the tool maintains the tree\nroot = "ai/log/one"',
    'tools/literal.toml':
      '# use """ in docstrings\nexample = """\n# no-transcript-refs-lint:allow shown as an example\n"""\nroot = "ai/log/one"',
    // Ruby has no comment syntax here: a reasoned whole-file marker exempts
    // nothing, a bare one is not a directive missing its reason, and every
    // reference is reported with the allowlist as the route.
    'tools/marked.rb':
      'note = <<EOS\nbody\nEOS\n# no-transcript-refs-lint:allow the tool maintains the tree\nroot = "ai/log/one"',
    'tools/bare.rb': '# no-transcript-refs-lint:allow\nroot = "ai/log/one" # transcript-ref: shown',
  };
  const outcome = collectTranscriptRefs({
    files: Object.keys(sources),
    transcripts: trees,
    allowlistPath: ALLOWLIST,
    read: (file) => sources[file],
  });
  assert.deepEqual(
    outcome.notes.map((note) => note.split(' ')[0]),
    ['tools/genuine.toml'],
  );
  assert.deepEqual(
    outcome.findings.map(({ code, path, line }) => ({ code, path, line })),
    [
      { code: 'transcript-reference', path: 'tools/literal.toml', line: 5 },
      { code: 'transcript-reference', path: 'tools/marked.rb', line: 5 },
      { code: 'transcript-reference', path: 'tools/bare.rb', line: 2 },
    ],
  );
  for (const finding of outcome.findings.filter(({ path }) => path.endsWith('.rb'))) {
    assert.match(
      finding.message,
      /accept the file with a reasoned row in devops\/scripts\/no-transcript-refs-lint-allowlist\.json, because its format has no comment syntax this lint knows\.$/u,
    );
  }
  assert.equal(outcome.summary, `scanned 3 authored file(s) against ${trees.length} transcript tree(s)`);
});

test('a finding tells a file with comment syntax to annotate, and a file without one to use the allowlist', () => {
  const [annotate] = transcriptRefFindings('ai/log/one', 'docs/intent.md', {
    transcripts: trees,
    allowlistPath: ALLOWLIST,
  });
  assert.match(
    annotate.message,
    /annotate the line with a `transcript-ref: <reason>` comment in this file's syntax\.$/u,
  );
  const [allowlist] = transcriptRefFindings('{ "root": "ai/log/one" }', 'config/log.json', {
    transcripts: trees,
    allowlistPath: ALLOWLIST,
  });
  assert.match(
    allowlist.message,
    /accept the file with a reasoned row in devops\/scripts\/no-transcript-refs-lint-allowlist\.json, because its format has no comment syntax this lint knows\.$/u,
  );
});

test('the allowlist remedy names the allowlist path the caller supplies, not a path of its own', () => {
  const allowlistPath = 'config/transcript-exceptions.json';
  const outcome = collectTranscriptRefs({
    files: ['config/log.json'],
    transcripts: trees,
    allowlistPath,
    read: () => '{ "root": "ai/log/one" }',
  });
  assert.equal(outcome.findings.length, 1);
  assert.ok(
    outcome.findings[0].message.endsWith(
      `accept the file with a reasoned row in ${allowlistPath}, because its format has no comment syntax this lint knows.`,
    ),
    outcome.findings[0].message,
  );
});

test('a bare whole-file directive is reported as missing its reason while the file is still examined', () => {
  const sources = {
    'docs/intent.md': '<!-- no-transcript-refs-lint:allow -->\nai/log/one',
    'tools/tooling.mjs': "// no-transcript-refs-lint:allow\nconst root = 'ai/log/one';",
    'docs/prose.md': 'no-transcript-refs-lint:allow is a marker, not a directive, in prose\nai/log/one',
  };
  const outcome = collectTranscriptRefs({
    files: Object.keys(sources),
    transcripts: trees,
    allowlistPath: ALLOWLIST,
    read: (file) => sources[file],
  });
  assert.deepEqual(
    outcome.findings.map(({ code, path, line }) => ({ code, path, line })),
    [
      { code: 'allowance-reason-missing', path: 'docs/intent.md', line: 1 },
      { code: 'transcript-reference', path: 'docs/intent.md', line: 2 },
      { code: 'allowance-reason-missing', path: 'tools/tooling.mjs', line: 1 },
      { code: 'transcript-reference', path: 'tools/tooling.mjs', line: 2 },
      { code: 'transcript-reference', path: 'docs/prose.md', line: 2 },
    ],
  );
  assert.deepEqual(outcome.notes, []);
});

test('transcript collector reports the absent declaration and does not inspect guessed log trees', () => {
  const outcome = collectTranscriptRefs({
    files: ['ai/log/session.md', 'docs/intent.md'],
    transcripts: [],
    allowlistPath: ALLOWLIST,
    read: () => assert.fail('an inapplicable check must not read guessed transcript or authored trees'),
  });
  assert.equal(outcome.lint, 'no-transcript-refs-lint');
  assert.deepEqual(outcome.findings, []);
  assert.match(outcome.skipped ?? '', /no transcript tree.*declared/u);
});

test('transcript collector never reads transcript files or the configuration that declares them', () => {
  const configPath = 'devops/scripts/no-transcript-refs-lint.json';
  const sources = {
    'docs/intent.md': 'State the intent here; ai/log/session is not its authority.',
    'tools/log-maintenance.mjs':
      '// no-transcript-refs-lint:allow maintains the declared log trees\nconst root = "ai/log";',
  };
  const read = [];
  const outcome = collectTranscriptRefs({
    files: ['ai/log/session.md', 'records/conversations/one.md', configPath, ...Object.keys(sources)],
    transcripts: ['ai\\log/', 'records/conversations/'],
    allowlistPath: ALLOWLIST,
    configPath,
    read: (file) => {
      read.push(file);
      assert.ok(Object.hasOwn(sources, file), `must not read ${file}`);
      return sources[file];
    },
  });
  assert.deepEqual(read, Object.keys(sources));
  assert.equal(outcome.skipped, null);
  assert.deepEqual(
    outcome.findings.map(({ code, path, line }) => ({ code, path, line })),
    [{ code: 'transcript-reference', path: 'docs/intent.md', line: 1 }],
  );
  assert.ok(outcome.notes.some((note) => note.includes('tools/log-maintenance.mjs') && note.includes('maintains')));
});

test('transcript collector reports every independent read error and continues to readable authored content', () => {
  const outcome = collectTranscriptRefs({
    files: ['docs/unreadable.md', 'tools/also-unreadable.mjs', 'docs/intent.md'],
    transcripts: trees,
    allowlistPath: ALLOWLIST,
    read: (file) => {
      if (file !== 'docs/intent.md') throw new Error('permission denied');
      return 'ai/log/session';
    },
  });
  assert.deepEqual(
    outcome.findings.map(({ code, path, line }) => ({ code, path, line })),
    [
      { code: 'file-read-error', path: 'docs/unreadable.md', line: 1 },
      { code: 'file-read-error', path: 'tools/also-unreadable.mjs', line: 1 },
      { code: 'transcript-reference', path: 'docs/intent.md', line: 1 },
    ],
  );
});

// A file whose parser cannot read it has no directives, so its references are
// still reported; the lint also says which file's directives were not read and
// why, so an author whose directive did not exempt anything can tell. A file
// that reads, and a format with no comment syntax, get no such note.
test('transcript collector notes each file whose directives could not be read, with the cause, and still reports its references', () => {
  const sources = {
    'config/broken.yml': 'k: v\n- x\n# transcript-ref: the directive the parser never read\nroot: ai/log/one',
    'config/repeated.toml': 'k = 1\nk = 2\n# transcript-ref: shown\nroot = "ai/log/one"',
    'config/fine.yml': '# transcript-ref: the tool maintains the tree\nroot: ai/log/one',
    'config/data.json': '{ "root": "ai/log/one" }',
  };
  const outcome = collectTranscriptRefs({
    files: Object.keys(sources),
    transcripts: trees,
    allowlistPath: ALLOWLIST,
    read: (file) => sources[file],
  });
  assert.equal(outcome.notes.length, 2, outcome.notes.join('\n'));
  // The parser's first line ends in a colon, which the cause drops.
  assert.equal(
    outcome.notes[0],
    'config/broken.yml: directives not read: Implicit keys need to be on a single line at line 2, column 1',
  );
  assert.equal(outcome.notes[1], 'config/repeated.toml: directives not read: Defining a key multiple times is invalid');
  for (const note of outcome.notes) assert.ok(!note.includes('\n'), 'a note is one line');
  assert.deepEqual(
    outcome.findings.map(({ path, line }) => ({ path, line })),
    [
      { path: 'config/broken.yml', line: 4 },
      { path: 'config/repeated.toml', line: 4 },
      { path: 'config/data.json', line: 1 },
    ],
  );
});

test('transcript collector explains when the declared trees cover every candidate file', () => {
  const outcome = collectTranscriptRefs({
    files: ['ai/log/session.md'],
    transcripts: trees,
    allowlistPath: ALLOWLIST,
    read: () => assert.fail('transcript content is not authored authority'),
  });
  assert.deepEqual(outcome.findings, []);
  assert.match(outcome.skipped ?? '', /no authored content|cover every file/u);
});
