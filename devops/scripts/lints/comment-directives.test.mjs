import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALLOWANCE_HEADER_LINES } from './allowances.mjs';
import { allowanceDirectives, commentSyntax } from './comment-directives.mjs';

const markers = { lineMarker: 'transcript-ref:', fileMarker: 'no-transcript-refs-lint:allow' };

test('a format is mapped to its comment syntax by extension or interpreter line, and otherwise to none', () => {
  assert.deepEqual(
    Object.fromEntries(
      [
        'a.mjs',
        'b/c.TS',
        'd.jsx',
        'd.tsx',
        'e.sh',
        'e.bash',
        'e.zsh',
        'f.yml',
        'g.toml',
        'h.md',
        'i.html',
        'i.HTM',
        'l.py',
        'm.rb',
        'n.pl',
        'n.pm',
        'j.json',
        'k.txt',
        'o.xml',
        'LICENSE',
        '.gitignore',
      ].map((file) => [file, commentSyntax(file)]),
    ),
    {
      'a.mjs': 'slash',
      'b/c.TS': 'slash',
      'd.jsx': null,
      'd.tsx': null,
      'e.sh': null,
      'e.bash': null,
      'e.zsh': null,
      'f.yml': 'yaml',
      'g.toml': 'toml',
      'h.md': 'markdown',
      'i.html': null,
      'i.HTM': null,
      'l.py': null,
      'm.rb': null,
      'n.pl': null,
      'n.pm': null,
      'j.json': null,
      'k.txt': null,
      'o.xml': null,
      LICENSE: null,
      '.gitignore': null,
    },
  );
  assert.equal(commentSyntax('hooks/commit-msg', '#!/usr/bin/env node\n'), 'slash');
  assert.equal(commentSyntax('bin/run', '#!/bin/sh\n'), null);
  assert.equal(commentSyntax('bin/run', '#!/usr/bin/env bash\n'), null);
  assert.equal(commentSyntax('bin/run', '#!/usr/bin/env python3\n'), null);
  assert.equal(commentSyntax('bin/run', '#!/usr/bin/python3.12\n'), null);
  assert.equal(commentSyntax('bin/run', '#!/usr/bin/env python\n'), null);
  assert.equal(commentSyntax('bin/run', '#!/usr/bin/env ruby\n'), null);
  assert.equal(commentSyntax('bin/run', '#!/usr/bin/perl -w\n'), null);
  assert.equal(commentSyntax('bin/run', '#!/usr/bin/env pythonic\n'), null);
  assert.equal(commentSyntax('bin/run', 'no interpreter line\n'), null);
});

// Each case is labeled by what it is for a reader of the lint's output:
// an allowance the author intended and the grammar recognizes; a violation,
// where marker text appears but must exempt nothing because it is not a
// comment; or a near miss, a real comment the grammar declines because its
// directive is incomplete or misplaced. `lines` maps the zero-based line
// index of a recognized line directive to its reason; `whole` is the
// recognized whole-file directive. Multi-line fixtures join their lines.
const L = (...lines) => lines.join('\n');
const cases = [
  // Allowances: comments in the file's own syntax.
  {
    kind: 'allowance',
    label: 'a whole-line slash comment',
    file: 'a.mjs',
    text: '// transcript-ref: reason',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a one-line block comment',
    file: 'a.ts',
    text: '/* transcript-ref: reason */',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a block-comment continuation line',
    file: 'a.cjs',
    text: L('/*', ' * transcript-ref: reason', ' */'),
    lines: { 1: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a block-comment line without an asterisk',
    file: 'a.mjs',
    text: L('/*', '   transcript-ref: reason', '*/'),
    lines: { 1: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a block comment opened on the directive line and closed later',
    file: 'a.mjs',
    text: L('/* transcript-ref: reason', ' */'),
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing slash comment after code',
    file: 'a.mjs',
    text: 'run(); // transcript-ref: reason',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing slash comment after a closed string',
    file: 'a.mjs',
    text: "const root = 'ai/log'; // transcript-ref: reason",
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing slash comment after a closed template literal',
    file: 'a.mjs',
    text: 'const m = `${a}x`; // transcript-ref: reason',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing block comment after code',
    file: 'a.mjs',
    text: 'run(); /* transcript-ref: reason */',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a comment after a closed template literal that spanned lines',
    file: 'a.mjs',
    text: L('const t = `', 'ai/log', '`; // transcript-ref: reason'),
    lines: { 2: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a comment after a closed block comment that spanned lines',
    file: 'a.mjs',
    text: L('/* note', 'more */ run(); // transcript-ref: reason'),
    lines: { 1: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing hash comment after a YAML value',
    file: 'a.yml',
    text: 'key: value # transcript-ref: reason',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing hash comment after a quoted YAML value holding a hash',
    file: 'a.yml',
    text: "color: '#fff' # transcript-ref: reason",
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a hash comment after a closed YAML block scalar',
    file: 'a.yaml',
    text: L('note: |', '  ai/log', 'key: value # transcript-ref: reason'),
    lines: { 2: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing hash comment after a TOML value',
    file: 'a.toml',
    text: 'key = "value" # transcript-ref: reason',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a hash comment after a closed TOML multi-line string',
    file: 'a.toml',
    text: L('note = """', 'ai/log', '"""', '# transcript-ref: reason'),
    lines: { 3: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a whole-line HTML comment in Markdown',
    file: 'a.md',
    text: '<!-- transcript-ref: reason -->',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing HTML comment after Markdown prose',
    file: 'a.md',
    text: 'ai/log/one <!-- transcript-ref: reason -->',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing HTML comment after a closed code span',
    file: 'a.md',
    text: 'Read `ai/log/x` <!-- transcript-ref: reason -->',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing HTML comment after a closed double-backtick span',
    file: 'a.md',
    text: 'see ``a ` b`` <!-- transcript-ref: reason -->',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'an HTML comment after a closed fence',
    file: 'a.md',
    text: L('```', '<!-- transcript-ref: shown -->', '```', '<!-- transcript-ref: reason -->'),
    lines: { 3: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'an HTML comment in a list item indented under four spaces',
    file: 'a.md',
    text: '  - ai/log <!-- transcript-ref: reason -->',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a slash comment in an extensionless Node script',
    file: 'hooks/commit-msg',
    text: L('#!/usr/bin/env node', '// transcript-ref: reason'),
    lines: { 1: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a reason keeps its own punctuation',
    file: 'a.mjs',
    text: '// transcript-ref: see RFC 1 (section 2): ok',
    lines: { 0: 'see RFC 1 (section 2): ok' },
  },
  {
    kind: 'allowance',
    label: 'Windows line endings',
    file: 'a.mjs',
    text: '// transcript-ref: reason\r\nrun();\r\n',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'an upper-case extension',
    file: 'A.MD',
    text: '<!-- transcript-ref: reason -->',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a whole-file slash directive',
    file: 'a.mjs',
    text: L('// no-transcript-refs-lint:allow reason', 'run();'),
    whole: { line: 1, reason: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a whole-file block-comment directive',
    file: 'a.mjs',
    text: L('/*', ' * no-transcript-refs-lint:allow reason', ' */'),
    whole: { line: 2, reason: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a whole-file HTML directive',
    file: 'a.md',
    text: L('# Title', '<!-- no-transcript-refs-lint:allow reason -->'),
    whole: { line: 2, reason: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a whole-file hash directive',
    file: 'a.toml',
    text: '# no-transcript-refs-lint:allow reason',
    whole: { line: 1, reason: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a whole-file directive on the last line of the shared header window',
    file: 'a.mjs',
    text: `${'\n'.repeat(ALLOWANCE_HEADER_LINES - 1)}// no-transcript-refs-lint:allow reason`,
    whole: { line: ALLOWANCE_HEADER_LINES, reason: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a block comment opened after code on the directive line and closed later',
    file: 'a.mjs',
    text: L('run(); /* transcript-ref: reason', ' */'),
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a slash comment after a string continued by a trailing backslash',
    file: 'a.mjs',
    text: L('const s = "first\\', 'second"; // transcript-ref: reason'),
    lines: { 1: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing hash comment after a tagged quoted YAML value',
    file: 'a.yml',
    text: 'root: !!str "#ai/log" # transcript-ref: reason',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing hash comment after an anchored quoted YAML value',
    file: 'a.yaml',
    text: "root: &log 'ai/log' # transcript-ref: reason",
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a hash comment after a TOML multi-line string holding an escaped delimiter',
    file: 'a.toml',
    text: L('note = """', '\\"""', '"""', '# transcript-ref: reason'),
    lines: { 3: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'an HTML comment after a code span that spanned lines',
    file: 'a.md',
    text: L('see `', 'ai/log', '` <!-- transcript-ref: reason -->'),
    lines: { 2: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'an HTML comment after a fence opened and closed inside a list item',
    file: 'a.md',
    text: L('- ```', '  <!-- transcript-ref: shown -->', '  ```', '<!-- transcript-ref: reason -->'),
    lines: { 3: 'reason' },
  },
  // Violations: marker text that is content, not a comment, and must exempt nothing.
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a string continued by a trailing backslash',
    file: 'a.mjs',
    text: L('const s = "first\\', '// transcript-ref: reason\\', '";'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a whole-file directive inside a string continued by a trailing backslash',
    file: 'a.js',
    text: L('const s = "first\\', '// no-transcript-refs-lint:allow reason\\', '";'),
    whole: null,
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a tagged YAML quoted scalar spanning lines',
    file: 'a.yml',
    text: L('note: !!str "', '  # transcript-ref: reason', '  "'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a marker inside an anchored YAML quoted scalar',
    file: 'a.yml',
    text: "note: &a '# transcript-ref: reason'",
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line after an escaped delimiter inside a TOML multi-line basic string',
    file: 'a.toml',
    text: L('note = """', '\\"""', '# transcript-ref: reason', '"""'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a whole-file directive after an escaped delimiter inside a TOML multi-line basic string',
    file: 'a.toml',
    text: L('note = """', '\\"""', '# no-transcript-refs-lint:allow reason', '"""'),
    whole: null,
  },
  {
    kind: 'violation',
    label: 'a directive inside a code span that spans lines',
    file: 'a.md',
    text: L('Example: `', 'see <!-- transcript-ref: reason -->', '`'),
    lines: {},
  },
  {
    kind: 'allowance',
    label: 'a directive alone on a line interrupts a paragraph, so a backtick before it opens no code span',
    file: 'a.md',
    text: L('Example: `', '<!-- transcript-ref: reason -->', '`'),
    lines: { 1: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a whole-file directive alone on a line interrupts a paragraph, so a backtick before it opens no code span',
    file: 'a.md',
    text: L('Example: `', '<!-- no-transcript-refs-lint:allow reason -->', '`'),
    whole: { line: 2, reason: 'reason' },
  },
  {
    kind: 'violation',
    label: 'a directive quoted in a blockquote',
    file: 'a.md',
    text: '> <!-- transcript-ref: reason -->',
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive inside a fence opened in a list item',
    file: 'a.md',
    text: L('- ```', '  <!-- transcript-ref: reason -->', '  ```'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive inside a fence whose would-be closer carries text',
    file: 'a.md',
    text: L('```', '``` text', '<!-- transcript-ref: reason -->', '```'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a marker inside a single-line string',
    file: 'a.mjs',
    text: "const m = '// transcript-ref: reason';",
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a marker inside a single-line template literal',
    file: 'a.mjs',
    text: 'const m = `// transcript-ref: reason`;',
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a multi-line template literal',
    file: 'a.mjs',
    text: L('const t = `', '// transcript-ref: reason', '`;'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a template placeholder expression',
    file: 'a.mjs',
    text: L('const t = `${', 'f({a:1})', '} // transcript-ref: reason', '`;'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a nested template literal',
    file: 'a.mjs',
    text: L('const t = `${`', '// transcript-ref: reason', '`}`;'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a whole-file directive inside a multi-line template literal',
    file: 'a.mjs',
    text: L('const t = `', '// no-transcript-refs-lint:allow reason', '`;'),
    whole: null,
  },
  {
    kind: 'allowance',
    label: 'a whole-file directive after a string holding a block-comment opener',
    file: 'a.ts',
    text: L("const s = '/*';", '// no-transcript-refs-lint:allow reason'),
    whole: { line: 2, reason: 'reason' },
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a YAML literal block scalar',
    file: 'a.yml',
    text: L('note: |', '  # transcript-ref: reason', 'next: 1'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a YAML folded block scalar after a blank line',
    file: 'a.yml',
    text: L('note: >-', '', '  # transcript-ref: reason'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a YAML sequence block scalar',
    file: 'a.yml',
    text: L('- |', '  # transcript-ref: reason'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a marker inside a quoted YAML value',
    file: 'a.yml',
    text: 'note: "# transcript-ref: reason"',
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a YAML quoted scalar spanning lines',
    file: 'a.yml',
    text: L('note: "', '  # transcript-ref: reason', '  "'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a marker inside a JavaScript regular-expression literal',
    file: 'a.mjs',
    text: 'const r = /\\/\\/ transcript-ref: reason/u;',
    lines: {},
  },
  {
    kind: 'allowance',
    label: 'a trailing slash comment after a regular-expression literal holding a quote',
    file: 'a.mjs',
    text: "const r = /'/u; // transcript-ref: reason",
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing hash comment after a YAML plain scalar with an apostrophe',
    file: 'a.yml',
    text: "note: don't # transcript-ref: reason",
    lines: { 0: 'reason' },
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a TOML multi-line basic string',
    file: 'a.toml',
    text: L('note = """', '# transcript-ref: reason', '"""'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a TOML multi-line literal string',
    file: 'a.toml',
    text: L("note = '''", '# transcript-ref: reason', "'''"),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a marker inside a TOML string',
    file: 'a.toml',
    text: 'note = "# transcript-ref: reason"',
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive quoted in an inline code span',
    file: 'a.md',
    text: '`<!-- transcript-ref: reason -->`',
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive inside a double-backtick span holding a single backtick',
    file: 'a.md',
    text: '``<!-- transcript-ref: reason --> ` x``',
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive inside a backtick fence',
    file: 'a.md',
    text: L('```', '<!-- transcript-ref: reason -->', '```'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a whole-file directive inside a tilde fence',
    file: 'a.md',
    text: L('~~~', '<!-- no-transcript-refs-lint:allow reason -->', '~~~'),
    whole: null,
  },
  {
    kind: 'violation',
    label: 'a directive inside a fence whose closer is shorter',
    file: 'a.md',
    text: L('````', '```', '<!-- transcript-ref: reason -->', '````'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive inside an indented code block',
    file: 'a.md',
    text: L('', '    <!-- transcript-ref: reason -->'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive inside a tab-indented code block',
    file: 'a.md',
    text: L('para', '', '\t<!-- transcript-ref: reason -->'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive inside a multi-line HTML comment',
    file: 'a.md',
    text: L('<!--', 'transcript-ref: reason', '-->'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'marker text in Markdown prose',
    file: 'a.md',
    text: 'transcript-ref: reason, in a sentence',
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a slash comment in Markdown',
    file: 'a.md',
    text: '// transcript-ref: reason',
    lines: {},
  },
  {
    kind: 'violation',
    label: 'an HTML comment in JavaScript',
    file: 'a.mjs',
    text: '<!-- transcript-ref: reason -->',
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a JSON file, which has no comment syntax',
    file: 'a.json',
    text: '// transcript-ref: reason',
    lines: {},
    syntax: null,
  },
  {
    kind: 'violation',
    label: 'a plain-text file',
    file: 'a.txt',
    text: '# transcript-ref: reason',
    lines: {},
    syntax: null,
  },
  {
    kind: 'violation',
    label: 'an XML file, whose format is outside the roster',
    file: 'a.xml',
    text: '<!-- transcript-ref: reason -->',
    lines: {},
    syntax: null,
  },
  {
    kind: 'violation',
    label: 'an extensionless file without an interpreter line',
    file: 'LICENSE',
    text: '// transcript-ref: reason',
    lines: {},
    syntax: null,
  },
  {
    kind: 'violation',
    label: 'a longer token ending in the marker',
    file: 'a.mjs',
    text: '// xtranscript-ref: reason',
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a longer token starting with the marker',
    file: 'a.mjs',
    text: '// transcript-refs: reason',
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a longer token starting with the whole-file marker',
    file: 'a.mjs',
    text: '// no-transcript-refs-lint:allowed reason',
    whole: null,
  },
  // Genuine comments, literals and their neighbors: a quote, triple quote or
  // backslash inside a comment opens no string, a block scalar ends where its
  // format says, and a one-line JSDoc opener carries a directive like any
  // block comment.
  {
    kind: 'allowance',
    label: 'a one-line JSDoc comment',
    file: 'a.mjs',
    text: '/** transcript-ref: reason */',
    lines: { 0: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a whole-file JSDoc directive',
    file: 'a.mjs',
    text: L('/** no-transcript-refs-lint:allow reason */', 'run();'),
    whole: { line: 1, reason: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a hash comment after a YAML comment holding a quote',
    file: 'a.yml',
    text: L('# example: "', '# transcript-ref: reason'),
    lines: { 1: 'reason' },
  },
  {
    kind: 'allowance',
    label: "a hash comment at the owning key's column after a block scalar under a compact sequence entry",
    file: 'a.yml',
    text: L('steps:', '  - run: |', '      echo', '    # transcript-ref: reason', '    env: ai/log'),
    lines: { 3: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a trailing hash comment on the sibling key after a block scalar under a compact sequence entry',
    file: 'a.yml',
    text: L('steps:', '  - run: |', '      echo', '    env: ai/log # transcript-ref: reason'),
    lines: { 3: 'reason' },
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a block scalar under a compact sequence entry',
    file: 'a.yml',
    text: L('steps:', '  - run: |', '      # transcript-ref: reason', '      ai/log'),
    lines: {},
  },
  {
    kind: 'allowance',
    label: 'a hash comment after a TOML comment holding triple quotes',
    file: 'a.toml',
    text: L('# use """ for multi-line strings', '# transcript-ref: reason'),
    lines: { 1: 'reason' },
  },
  {
    kind: 'violation',
    label: 'a whole-file directive inside a TOML multi-line string after a comment holding triple quotes',
    file: 'a.toml',
    text: L('# use """ for multi-line strings', 'example = """', '# no-transcript-refs-lint:allow reason', '"""'),
    whole: null,
  },
  // Ordinary operators, literals and boundaries of the listed formats beside
  // genuine directives: a block scalar's content indentation and header.
  {
    kind: 'allowance',
    label: 'a hash comment dedented from YAML block scalar content but deeper than the owning key',
    file: 'a.yml',
    text: L('key: |', '    literal', '  # transcript-ref: reason'),
    lines: { 2: 'reason' },
  },
  {
    kind: 'allowance',
    label: "a hash comment between a compact sequence entry's key column and its scalar content",
    file: 'a.yml',
    text: L('steps:', '  - run: |', '      body', '     # transcript-ref: reason'),
    lines: { 3: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a whole-file YAML directive dedented from block scalar content',
    file: 'a.yaml',
    text: L('key: |', '    literal', '  # no-transcript-refs-lint:allow reason'),
    whole: { line: 3, reason: 'reason' },
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line at the content indentation an explicit indicator sets',
    file: 'a.yml',
    text: L('key: |2', '    deeper', '  # transcript-ref: reason'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line after a blank line inside a block scalar',
    file: 'a.yml',
    text: L('key: |', '  body', '', '  # transcript-ref: reason'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a block scalar whose header puts the indentation indicator first',
    file: 'a.yml',
    text: L('key: |2-', '  # transcript-ref: reason'),
    lines: {},
  },
  {
    kind: 'violation',
    label: 'a whole-file directive inside a folded scalar whose header puts the chomping indicator first',
    file: 'a.yml',
    text: L('key: >+1', ' # no-transcript-refs-lint:allow reason'),
    whole: null,
  },
  {
    kind: 'allowance',
    label: 'a hash comment after a block scalar whose header puts the indentation indicator first',
    file: 'a.yml',
    text: L('key: |2-', '  body', '# transcript-ref: reason'),
    lines: { 2: 'reason' },
  },
  // A YAML plain scalar ending in an indicator.
  {
    kind: 'allowance',
    label: 'a hash comment indented after a YAML plain scalar ending in `>`',
    file: 'a.yml',
    text: L('note: a > b >', '  # transcript-ref: reason', 'other: 1'),
    lines: { 1: 'reason' },
  },
  {
    kind: 'allowance',
    label: 'a whole-file YAML directive indented after a plain scalar ending in `|`',
    file: 'a.yaml',
    text: L('note: a | b |', '  # no-transcript-refs-lint:allow reason', 'other: 1'),
    whole: { line: 2, reason: 'reason' },
  },
  {
    kind: 'violation',
    label: 'a directive-shaped line inside a tagged YAML block scalar',
    file: 'a.yml',
    text: L('key: !!str |', '  # transcript-ref: reason', 'other: 1'),
    lines: {},
  },
  // Marker text in a format with no comment syntax here: Ruby and Perl are
  // not formats this repository's own work is written in, so a file of theirs
  // has no comments, nothing in it is a directive, and a marker exempts
  // nothing, inline or at the top of the file; references in such a file are
  // reported, and the allowlist is the route for it.
  {
    kind: 'violation',
    label: 'inline and whole-file markers in a Ruby file, which has no comment syntax here',
    file: 'a.rb',
    text: L(
      '# no-transcript-refs-lint:allow reason',
      'root = "ai/log" # transcript-ref: reason',
      '# transcript-ref: reason',
    ),
    lines: {},
    whole: null,
    syntax: null,
  },
  {
    kind: 'violation',
    label: 'inline and whole-file markers in a shell script, which has no comment syntax here',
    file: 'a.sh',
    text: L(
      '# no-transcript-refs-lint:allow reason',
      'root=ai/log # transcript-ref: reason',
      '# transcript-ref: reason',
    ),
    lines: {},
    whole: null,
    syntax: null,
  },
  {
    kind: 'violation',
    label: 'inline and whole-file markers in a Perl script, which has no comment syntax here',
    file: 'a.pl',
    text: L('# no-transcript-refs-lint:allow reason', 'my $root = "ai/log"; # transcript-ref: reason'),
    lines: {},
    whole: null,
    syntax: null,
  },
  {
    kind: 'violation',
    label: 'a whole-file marker in a Perl module, which has no comment syntax here',
    file: 'a.pm',
    text: L('# no-transcript-refs-lint:allow reason', 'our $root = "ai/log";'),
    lines: {},
    whole: null,
    syntax: null,
  },
  {
    kind: 'violation',
    label: 'markers in an extensionless script whose interpreter line names ruby',
    file: 'bin/run',
    text: L(
      '#!/usr/bin/env ruby',
      '# no-transcript-refs-lint:allow reason',
      'root = "ai/log" # transcript-ref: reason',
    ),
    lines: {},
    whole: null,
    syntax: null,
  },
  {
    kind: 'violation',
    label: 'markers in an extensionless script whose interpreter line names perl',
    file: 'bin/run',
    text: L(
      '#!/usr/bin/perl -w',
      '# no-transcript-refs-lint:allow reason',
      'my $root = "ai/log"; # transcript-ref: reason',
    ),
    lines: {},
    whole: null,
    syntax: null,
  },
  // Near misses: real comments the grammar declines.
  {
    kind: 'near-miss',
    label: 'a marker that does not begin the comment',
    file: 'a.mjs',
    text: '// note transcript-ref: reason',
    lines: {},
  },
  {
    kind: 'near-miss',
    label: 'a second comment opener before the marker',
    file: 'a.mjs',
    text: 'run(); // see // transcript-ref: reason',
    lines: {},
  },
  {
    kind: 'near-miss',
    label: 'an HTML comment opened earlier on the line',
    file: 'a.md',
    text: '<!-- a <!-- transcript-ref: reason -->',
    lines: {},
  },
  {
    kind: 'near-miss',
    label: 'a block comment followed by code on the same line',
    file: 'a.mjs',
    text: 'run(); /* transcript-ref: reason */ more();',
    lines: {},
  },
  {
    kind: 'near-miss',
    label: 'an HTML comment followed by prose on the same line',
    file: 'a.md',
    text: '<!-- transcript-ref: reason --> ai/log',
    lines: {},
  },
  { kind: 'near-miss', label: 'a bare line directive', file: 'a.mjs', text: '// transcript-ref:', lines: { 0: '' } },
  {
    kind: 'near-miss',
    label: 'a bare HTML line directive',
    file: 'a.md',
    text: '<!-- transcript-ref: -->',
    lines: { 0: '' },
  },
  {
    kind: 'near-miss',
    label: 'a bare whole-file directive',
    file: 'a.mjs',
    text: '// no-transcript-refs-lint:allow',
    whole: { line: 1, reason: '' },
  },
  {
    kind: 'near-miss',
    label: 'a whole-file directive in trailing position',
    file: 'a.mjs',
    text: 'run(); // no-transcript-refs-lint:allow reason',
    whole: null,
    lines: {},
  },
  {
    kind: 'near-miss',
    label: 'a whole-file directive on the line after the shared header window',
    file: 'a.mjs',
    text: `${'\n'.repeat(ALLOWANCE_HEADER_LINES)}// no-transcript-refs-lint:allow reason`,
    whole: null,
  },
  {
    kind: 'near-miss',
    label: 'no whitespace after the marker',
    file: 'a.mjs',
    text: '// transcript-ref:reason',
    lines: {},
  },
];

for (const { kind, label, file, text, lines = {}, whole = null, syntax } of cases) {
  test(`${kind}: ${label}`, () => {
    const result = allowanceDirectives(text, file, markers);
    assert.deepEqual(Object.fromEntries(result.lines), lines);
    assert.deepEqual(result.file, whole);
    if (syntax !== undefined) assert.equal(result.syntax, syntax);
  });
}

test('the whole-file window is the shared forty-line policy, and a caller may still supply its own', () => {
  assert.equal(ALLOWANCE_HEADER_LINES, 40);
  const text = `${'\n'.repeat(4)}// no-transcript-refs-lint:allow reason`;
  assert.deepEqual(allowanceDirectives(text, 'a.mjs', { ...markers, headerLines: 5 }).file, {
    line: 5,
    reason: 'reason',
  });
  assert.equal(allowanceDirectives(text, 'a.mjs', { ...markers, headerLines: 4 }).file, null);
});

test('the labeled cases cover every kind, every supported syntax and a multi-line context for each', () => {
  assert.deepEqual([...new Set(cases.map(({ kind }) => kind))].sort(), ['allowance', 'near-miss', 'violation']);
  for (const syntax of ['slash', 'yaml', 'toml', 'markdown']) {
    const of = (kind) =>
      cases.filter((entry) => entry.kind === kind && commentSyntax(entry.file, entry.text) === syntax);
    assert.ok(of('allowance').length > 0, `allowance case for ${syntax}`);
    assert.ok(
      of('violation').some((entry) => entry.text.includes('\n')),
      `multi-line violation case for ${syntax}`,
    );
  }
});
