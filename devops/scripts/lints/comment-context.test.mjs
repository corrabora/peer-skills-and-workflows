import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LINT_INSTALL } from '../../../tools/lib/lint.mjs';
import { MissingDependencyError } from '../../../tools/lib/yaml.mjs';
import { spawnLimited } from '../test-spawn.mjs';
import { MARKDOWN, SLASH, TOML, YAML, commentLines } from './comment-context.mjs';
import { collectTranscriptRefs } from './no-transcript-refs.mjs';
import { throwingExport, unresolvableModules } from './test-modules.mjs';

// Each case gives a file's lines and the comments the reader must report
// per zero-based line: text, and whether the comment is the whole line or
// trails other content. Content that merely looks like a comment inside a
// string, template, scalar, code block or quoted example yields
// nothing. Cases are labeled by the construct they cover.
const C = (text, whole = false, trailing = false) => ({ text, whole, trailing });
const cases = [
  [
    SLASH,
    'line and block comments',
    ['// a', 'x(); // b', '/* c */', 'x(); /* d */', '/* e */ x();'],
    { 0: [C('a', true)], 1: [C('b', false, true)], 2: [C('c', true)], 3: [C('d', false, true)], 4: [C('e')] },
  ],
  [
    SLASH,
    'a block comment spanning lines, opened alone or after code',
    ['/* a', ' * b', 'c */ x();', 'x(); /* e', ' */'],
    { 0: [C('a', true)], 1: [C('b', true)], 2: [C('c')], 3: [C('e', false, true)], 4: [C('', true)] },
  ],
  [
    SLASH,
    'strings hide comment openers',
    ["'// a' // b", '"/* c */" /* d */', "'\\'// e' // f"],
    { 0: [C('b', false, true)], 1: [C('d', false, true)], 2: [C('f', false, true)] },
  ],
  [
    SLASH,
    'a string continued by a trailing backslash hides comment openers until it closes',
    ['const s = "first\\', '// a \\', '/* b */ \\', '"; // c', "const t = 'unterminated", '// d'],
    { 3: [C('c', false, true)], 5: [C('d', true)] },
  ],
  [
    SLASH,
    'a template literal spanning lines hides comment openers',
    ['`', '// a', '/* b */', '` // c'],
    { 3: [C('c', false, true)] },
  ],
  [
    SLASH,
    'template placeholders return to code and back',
    ['`${', '// a', 'f({ b: 1 })', '} // c', '${`// d`}', '// e', '` // f'],
    { 1: [C('a', true)], 6: [C('f', false, true)] },
  ],
  [
    SLASH,
    'escapes inside a template literal keep it open',
    ['`\\` // a', '// b', '` // c'],
    { 2: [C('c', false, true)] },
  ],
  [
    SLASH,
    'a `<` is a comparison, so element-like text is read as code',
    ['const a = <p>See // a</p>;'],
    { 0: [C('a</p>;', false, true)] },
  ],
  // A regular-expression literal is recognized only where an expression may
  // begin. Each literal below holds a quote, so a `/` misread as division
  // opens a string that hides the comment after it, and a division misread
  // as a literal swallows the comment instead.
  [
    SLASH,
    'a regular expression after a keyword',
    ["return /'/; // a", "x = typeof /'/; // b", "throw /'/; // c"],
    { 0: [C('a', false, true)], 1: [C('b', false, true)], 2: [C('c', false, true)] },
  ],
  [
    SLASH,
    'a regular expression after an opening bracket or a comma',
    ["f(/'/); // a", "[/'/]; // b", "x = { k: 1 }; { /'/ } // c", "f(a, /'/); // d"],
    { 0: [C('a', false, true)], 1: [C('b', false, true)], 2: [C('c', false, true)], 3: [C('d', false, true)] },
  ],
  [
    SLASH,
    'a regular expression after an operator other than =',
    ["x = !/'/.test(s); // a", "x = a || /'/; // b", "x = a && /'/; // c", "x = a ? /'/ : 0; // d"],
    { 0: [C('a', false, true)], 1: [C('b', false, true)], 2: [C('c', false, true)], 3: [C('d', false, true)] },
  ],
  [
    SLASH,
    'a regular expression at the start of a line, indented or not',
    ["/'/.test(s); // a", "  /'/.test(s); // b"],
    { 0: [C('a', false, true)], 1: [C('b', false, true)] },
  ],
  [
    SLASH,
    'a division after a name, a closing bracket or a number is not a regular expression',
    ['const half = total / 2; // a', 'x = f(y) / 2; // b', 'x = a[0] / 2; // c', 'x = 4 / 2; // d'],
    { 0: [C('a', false, true)], 1: [C('b', false, true)], 2: [C('c', false, true)], 3: [C('d', false, true)] },
  ],
  [
    SLASH,
    'a division after a postfix operator or an empty object and a regular expression after a condition are read as the language reads them',
    ['x = a++ / 2; // a', 'x = {} / 2; // b', "if (a) /'/.test(s); // c"],
    { 0: [C('a', false, true)], 1: [C('b', false, true)], 2: [C('c', false, true)] },
  ],
  [SLASH, 'an escaped slash does not close a regular expression', ["x = /\\/'/; // a"], { 0: [C('a', false, true)] }],
  [
    SLASH,
    'a slash inside a character class does not close a regular expression',
    ["x = /[/']/; // a"],
    { 0: [C('a', false, true)] },
  ],
  [
    SLASH,
    'an unclosed regular expression ends with its line, so a trailing backslash continues nothing',
    ["x = /'\\", '// b'],
    { 1: [C('b', true)] },
  ],
  [
    YAML,
    'hash comments after whitespace, outside quotes',
    ['# a', 'k: v # b', 'k: v#c', 'k: "# d" # e', "k: '# f'"],
    { 0: [C('a', true)], 1: [C('b', false, true)], 3: [C('e', false, true)] },
  ],
  [
    YAML,
    'quoted scalars after tags, anchors and explicit keys',
    [
      'k: !!str "# a" # b',
      "m: &x '# c' # d",
      '? "# e" # f',
      ': v',
      'l:',
      '  - !t "# g" # h',
      'n: !!str "',
      '  # i',
      '  " # j',
    ],
    {
      0: [C('b', false, true)],
      1: [C('d', false, true)],
      2: [C('f', false, true)],
      5: [C('h', false, true)],
      8: [C('j', false, true)],
    },
  ],
  [
    YAML,
    'block scalars by indentation',
    ['k: |', '  # a', '', '  # b', 'm: >-  # c', '    # d', 'n: 1 # e', 'l:', '  - |2', '    # f', '  - # g'],
    { 4: [C('c', false, true)], 6: [C('e', false, true)], 10: [C('g', false, true)] },
  ],
  [
    TOML,
    'hash comments outside strings',
    ['# a', 'k = 1 # b', 'l = "# c" # d', "m = '# e' # f", 'n = "a\\"# g" # h'],
    {
      0: [C('a', true)],
      1: [C('b', false, true)],
      2: [C('d', false, true)],
      3: [C('f', false, true)],
      4: [C('h', false, true)],
    },
  ],
  [
    TOML,
    'multi-line strings spanning lines',
    ['k = """', '# a', '""" # b', "m = '''", '# c', "'''", '# d'],
    { 2: [C('b', false, true)], 6: [C('d', true)] },
  ],
  [
    TOML,
    'an escaped delimiter keeps a basic multi-line string open; extra quotes beside a delimiter are content',
    ['k = """', '\\"""', '# a', '""" # b', 'm = """"x"""" # c', "n = '''", "\\''' # d", '# e'],
    { 3: [C('b', false, true)], 4: [C('c', false, true)], 6: [C('d', false, true)], 7: [C('e', true)] },
  ],
  [
    MARKDOWN,
    'HTML comments on one line',
    ['<!-- a -->', 'x <!-- b -->', '<!-- c --> x', '<!-- d --> <!-- e -->'],
    { 0: [C('a', true)], 1: [C('b', false, true)], 2: [C('c')], 3: [C('d'), C('e', false, true)] },
  ],
  [
    MARKDOWN,
    'code spans hide comments',
    ['`<!-- a -->` <!-- b -->', '``<!-- c --> ` x`` <!-- d -->', '` <!-- e -->'],
    { 0: [C('b', false, true)], 1: [C('d', false, true)], 2: [C('e', false, true)] },
  ],
  [
    MARKDOWN,
    'a code span continues to a later line of its paragraph; an unmatched backtick is text',
    ['Example: `', 'see <!-- a -->', '` <!-- b -->', '', 'Lone ` <!-- c -->', '<!-- d -->'],
    { 2: [C('b', false, true)], 4: [C('c', false, true)], 5: [C('d', true)] },
  ],
  [
    MARKDOWN,
    'an HTML comment alone on a line interrupts a paragraph, so a backtick before it opens no code span',
    ['Example: `', '<!-- a -->', '` <!-- b -->'],
    { 1: [C('a', true)], 2: [C('b', false, true)] },
  ],
  [
    MARKDOWN,
    'fenced and indented code blocks hide comments',
    [
      '```',
      '<!-- a -->',
      '```',
      '<!-- b -->',
      '',
      '    <!-- c -->',
      '<!-- d -->',
      'para',
      '    <!-- e -->',
      '\t<!-- f -->',
    ],
    { 3: [C('b', true)], 6: [C('d', true)], 8: [C('e', true)], 9: [C('f', true)] },
  ],
  [
    MARKDOWN,
    'a fence opens inside a list item or blockquote, closes only on a bare run, and needs a clean info string',
    [
      '- ```js',
      '  <!-- a -->',
      '  ``` not a closer',
      '  ```',
      '<!-- b -->',
      '> ```',
      '> <!-- c -->',
      '> ```',
      '> <!-- d -->',
      '```js `x`',
      '<!-- e -->',
    ],
    { 4: [C('b', true)], 10: [C('e', true)] },
  ],
  [
    MARKDOWN,
    'a fence in a list item ends with the item, so an unindented line after it is outside the fence',
    ['- ```js', '<!-- a -->'],
    { 1: [C('a', true)] },
  ],
  [
    MARKDOWN,
    'a comment spanning lines yields nothing inside it',
    ['<!--', 'a', '--> <!-- b -->', '<!-- c -->'],
    { 3: [C('c', true)] },
  ],
  // Genuine comments, literals and their neighbors: text inside a comment
  // opens no string or scalar, and the constructs beside them keep
  // their own boundaries.
  [
    SLASH,
    'a leading star on a one-line block comment is decoration, as on continuation lines',
    ['/** a */', 'x(); /** b */', '/** c', ' * d', ' */'],
    { 0: [C('a', true)], 1: [C('b', false, true)], 2: [C('c', true)], 3: [C('d', true)], 4: [C('', true)] },
  ],
  [
    YAML,
    'a quote inside a comment opens no scalar',
    ['# example: "', '# a', 'k: v # b'],
    { 0: [C('example: "', true)], 1: [C('a', true)], 2: [C('b', false, true)] },
  ],
  [
    YAML,
    'a block scalar ends at the column of the node that owns it: the key under a compact sequence entry, or the entry indicator',
    [
      'steps:',
      '  - run: |',
      '      # a',
      '    # b',
      '    env: x # c',
      '  - |',
      '    # d',
      '  # e',
      'more:',
      '  - - |',
      '      # f',
      '    # g',
      '  - !!str |',
      '    # h',
      '  # i',
    ],
    { 3: [C('b', true)], 4: [C('c', false, true)], 7: [C('e', true)], 11: [C('g', true)], 14: [C('i', true)] },
  ],
  [
    TOML,
    'quotes inside a comment open no string',
    ['# use """ here', '# a', 'k = 1 # b', "# don't", '# c'],
    {
      0: [C('use """ here', true)],
      1: [C('a', true)],
      2: [C('b', false, true)],
      3: [C("don't", true)],
      4: [C('c', true)],
    },
  ],
  // Ordinary constructs of the listed formats beside genuine comments: a
  // block scalar's content indentation and header.
  [
    YAML,
    'a block scalar ends at the first non-blank line indented less than its content, taken from its first line or an explicit indicator; blank lines neither set nor end it',
    [
      'k: |',
      '    deep',
      '  # a',
      'm: |2',
      '    deeper',
      '  normal',
      '  # b',
      ' # c',
      'steps:',
      '  - run: |',
      '      body',
      '     # d',
      '    env: x # e',
      'n: |',
      '',
      '  body',
      '',
      '  # f',
      '',
      ' # g',
      'o: |',
      '# h',
    ],
    {
      2: [C('a', true)],
      7: [C('c', true)],
      11: [C('d', true)],
      12: [C('e', false, true)],
      19: [C('g', true)],
      21: [C('h', true)],
    },
  ],
  [
    YAML,
    'a block scalar header takes its indentation and chomping indicators in either order and keeps a trailing comment',
    ['k: |2- # a', '  # b', '  body', ' # c', 'm: >+1', ' # d', ' body', '# e'],
    { 0: [C('a', false, true)], 3: [C('c', true)], 7: [C('e', true)] },
  ],
  [
    YAML,
    'a `|` or `>` that ends a plain scalar is text, not a block scalar header; a header at a node-content start after a key, an entry, a tag or an anchor opens a block',
    [
      'note: a > b >',
      '  # a',
      'other: a | b | # b',
      '  # c',
      'list:',
      '  - a > b',
      '    # d',
      'key: !!str |',
      '  # e',
      '# f',
      'seq2:',
      '  - &anchor >-',
      '    # g',
      '# h',
      '"quoted key": |',
      '  # i',
      '# j',
    ],
    {
      1: [C('a', true)],
      2: [C('b', false, true)],
      3: [C('c', true)],
      6: [C('d', true)],
      9: [C('f', true)],
      13: [C('h', true)],
      16: [C('j', true)],
    },
  ],
  // A `,`, `[` or `{` begins a scalar only inside a flow collection, whose
  // depth is kept across lines; outside one, a quote after it is plain text.
  [
    YAML,
    'a quote after a comma in a block plain scalar opens no scalar',
    ["note: a,'b", '# transcript-ref: r'],
    { 1: [C('transcript-ref: r', true)] },
  ],
  [
    YAML,
    'a quote after a `[` that does not begin a node opens no scalar',
    ["note: see x['b", '# transcript-ref: r'],
    { 1: [C('transcript-ref: r', true)] },
  ],
  [
    YAML,
    'a quote after a `{` that does not begin a node opens no scalar',
    ["note: x{'b", '# transcript-ref: r'],
    { 1: [C('transcript-ref: r', true)] },
  ],
  [
    YAML,
    'a `[` that does not begin a node opens no flow collection for later lines',
    ['note: see x[', "other: a,'b # c", '# transcript-ref: r'],
    { 1: [C('c', false, true)], 2: [C('transcript-ref: r', true)] },
  ],
  [
    YAML,
    'a comma after a `[` that does not begin a node opens no scalar on the same line',
    ["note: x[y,'z", '# transcript-ref: r'],
    { 1: [C('transcript-ref: r', true)] },
  ],
  [
    YAML,
    'inside a flow sequence spanning lines, a quote after a comma opens a scalar, so its `#` is text',
    ['items: [a,', "  x, 'b # c',", '  d]', '# transcript-ref: r'],
    { 3: [C('transcript-ref: r', true)] },
  ],
  [
    YAML,
    'a stray `]` outside a flow collection leaves the depth at zero, so a later flow sequence still opens its quoted items',
    ['note: a]', "items: [a, 'b # c']", '# transcript-ref: r'],
    { 2: [C('transcript-ref: r', true)] },
  ],
  // A `-` or `?` inside a block plain scalar is text, and a `#` in a quoted
  // item of a flow collection is text however the collection's keys and
  // values are joined. Each input is valid YAML; a directive after it is
  // still a directive.
  ...[
    ["note: a - 'b", 'a `-` inside a plain scalar'],
    ["note: is it ? 'b", 'a `?` inside a plain scalar'],
    ["- step - 'b", 'a `-` inside a plain scalar of a sequence entry'],
    ["note: a - [b, 'c", 'a `-` before a `[` inside a plain scalar'],
  ].map(([line, label]) => [
    YAML,
    `${label} opens no scalar and no flow collection`,
    [line, '# transcript-ref: r'],
    { 1: [C('transcript-ref: r', true)] },
  ]),
  ...[
    ["- 'a # x'", 'after a `- `'],
    ["- - 'a # x'", 'after nested `- ` entries'],
    ["? 'k # x'", 'after a `? `'],
    ["[? 'a # x' : b]", 'after a `? ` in a flow sequence'],
  ].map(([line, label]) => [
    YAML,
    `a quote ${label} opens a scalar, so its \`#\` is text`,
    [line, '# transcript-ref: r'],
    { 1: [C('transcript-ref: r', true)] },
  ]),
  ...[
    ['{"a":[1], "x # transcript-ref: forged": 1}', 'a bracketed value after a quoted key without a space'],
    ['{"a": [1], "x # transcript-ref: forged": 1}', 'a bracketed value after a quoted key with a space'],
    ['{a:[1], "x # transcript-ref: forged": 1}', 'a bracketed value after a plain key'],
    ['{"a":"x # transcript-ref: forged"}', 'a quoted value after a quoted key without a space'],
    ["{[a]:'x # transcript-ref: forged'}", 'a quoted value after a flow-sequence key'],
  ].map(([flow, label]) => [
    YAML,
    `in a flow mapping, ${label} leaves the \`#\` of a later quoted scalar as text`,
    [`data: ${flow}`, '# transcript-ref: r'],
    { 1: [C('transcript-ref: r', true)] },
  ]),
  [
    YAML,
    "a flow mapping `{a:'b}` in a sequence entry ends at its `}`, so a later directive is found",
    ["- {a:'b}", '# transcript-ref: r'],
    { 1: [C('transcript-ref: r', true)] },
  ],
  [
    YAML,
    'a flow sequence closed on one line lowers the depth, so a later quote after a comma is text',
    ['items: [a]', "note: a,'b", '# transcript-ref: r'],
    { 2: [C('transcript-ref: r', true)] },
  ],
  [
    YAML,
    'a flow mapping opened by `{` raises the depth across lines, so a quoted item after a comma there holds its `#`',
    ['data: {a: 1,', "  b: 2, 'c # d': 3}", "note: a,'b", '# transcript-ref: r'],
    { 3: [C('transcript-ref: r', true)] },
  ],
  // A byte-order mark opens the file and is no content: the first line's
  // comment is still the whole line or trails what follows the mark.
  [
    SLASH,
    'a byte-order mark before the first line',
    ['\uFEFF// a', 'x(); // b'],
    { 0: [C('a', true)], 1: [C('b', false, true)] },
  ],
  [
    YAML,
    'a byte-order mark before the first line',
    ['\uFEFF# a', 'k: v # b'],
    { 0: [C('a', true)], 1: [C('b', false, true)] },
  ],
  [
    TOML,
    'a byte-order mark before the first line',
    ['\uFEFF# a', 'k = 1 # b'],
    { 0: [C('a', true)], 1: [C('b', false, true)] },
  ],
  [
    MARKDOWN,
    'a byte-order mark before the first line',
    ['\uFEFF<!-- a -->', 'x <!-- b -->'],
    { 0: [C('a', true)], 1: [C('b', false, true)] },
  ],
];

for (const [syntax, label, lines, expected] of cases) {
  test(`${syntax}: ${label}`, () => {
    assert.deepEqual(Object.fromEntries(commentLines(lines.join('\n'), syntax).lines), expected);
  });
}

// A line ends at `\n` or `\r\n`, whatever the reader of the format counts as a
// line end: `\r\n` gives the comments `\n` does, and a lone `\r` moves no
// comment to another line.
test('CRLF line ends give the same comments as LF, and a lone CR starts no new line', () => {
  for (const [syntax, lines] of [
    [SLASH, ['x(); // a', '/* b', 'c */', '// d']],
    [YAML, ['k: v # a', "m: 'b", "c' # d", '# e']],
    [TOML, ['k = 1 # a', 'm = """', '# b', '""" # c', '# d']],
    [MARKDOWN, ['<!-- a -->', 'x <!-- b -->', '<!-- c', 'd -->', '<!-- e -->']],
  ]) {
    assert.deepEqual(
      commentLines(lines.join('\r\n'), syntax).lines,
      commentLines(lines.join('\n'), syntax).lines,
      `${syntax}: CRLF`,
    );
    const joined = commentLines(lines.join('\r'), syntax).lines;
    assert.ok(
      [...joined.keys()].every((line) => line === 0),
      `${syntax}: a lone CR is not a line end`,
    );
  }
});

// One long line, such as minified content, is read in time linear in its
// length. The line holds a division or a quote every few characters, so a
// reader that re-read the whole prefix at each would take time growing with
// the square of the line's length. The test bounds that growth, not a
// duration, so a slow or loaded machine does not fail it: a line four times
// as long must take less than ten times as long, the best of three readings
// of each, where a quadratic reader takes about sixteen times as long. Below
// a few milliseconds the timer and the collector decide, so the shorter
// time counts as at least that much.
test('one very long line is read in linear time by the slash and YAML readers', () => {
  const floor = 5;
  const best = (read) => {
    let fastest = Infinity;
    for (let run = 0; run < 3; run++) {
      const started = performance.now();
      read();
      fastest = Math.min(fastest, performance.now() - started);
    }
    return fastest;
  };
  // Each reader's shorter line takes well above the floor, so the ratio is measured.
  for (const [syntax, repeats, line] of [
    [SLASH, 25_000, (count) => `x = a${' / b'.repeat(count)}; // tail`],
    [YAML, 500_000, (count) => `key: a${"'b".repeat(count)} # tail`],
  ]) {
    const short = line(repeats);
    const long = line(4 * repeats);
    for (const text of [short, long]) {
      assert.deepEqual(Object.fromEntries(commentLines(text, syntax).lines), { 0: [C('tail', false, true)] }, syntax);
    }
    const shortTime = best(() => commentLines(short, syntax));
    const longTime = best(() => commentLines(long, syntax));
    assert.ok(
      longTime < 10 * Math.max(shortTime, floor),
      `${syntax}: ${short.length} characters took ${Math.round(shortTime)} ms, ${long.length} took ${Math.round(longTime)} ms`,
    );
  }
});

// A reader that fails, here by exhausting the call stack on deep nesting,
// reports no comments: the file then has no directives, and its references
// are still reported.
test('a file its parser cannot read has no comments', () => {
  const depth = 10_000;
  for (const [syntax, text] of [
    [SLASH, `x = ${'['.repeat(depth)}${']'.repeat(depth)}; // a`],
    [TOML, 'k = 1 # a\nk = 2 # b'],
    [TOML, 'k = "abc # a'],
  ]) {
    assert.deepEqual(commentLines(text, syntax).lines, new Map(), syntax);
  }
});

// `commentLines` returns the comments by line and, beside them, why none were
// read: the cause, as one line, when a reader failed or refused an invalid
// document, and null when the document was read, whether or not it holds a
// comment. A missing toolchain still throws, below.
test('commentLines reports the cause when a reader fails or refuses an invalid document, and none when it reads', () => {
  const depth = 10_000;
  for (const [syntax, text, cause] of [
    [SLASH, `x = ${'['.repeat(depth)}${']'.repeat(depth)}; // a`, 'Maximum call stack size exceeded'],
    [TOML, 'k = 1 # a\nk = 2 # b', 'Defining a key multiple times is invalid'],
    [TOML, 'k = "abc # a', 'Unterminated string constant'],
    [YAML, 'k: v # a\n- x # b', 'Implicit keys need to be on a single line'],
    [YAML, 'n: |0\n  # f', 'Block scalar header includes extra characters'],
  ]) {
    const { lines, unread } = commentLines(text, syntax);
    assert.deepEqual(lines, new Map(), syntax);
    assert.equal(typeof unread, 'string', `${syntax}: ${text}`);
    assert.ok(unread.includes(cause), `${syntax}: ${unread}`);
    assert.ok(!unread.includes('\n'), `${syntax}: one line`);
  }
  for (const [syntax, text] of [
    [SLASH, 'x(); // a'],
    [TOML, 'k = 1 # a'],
    [YAML, 'k: v # a'],
    [MARKDOWN, '<!-- a -->'],
    [YAML, ''],
    ['unknown', '# a'],
  ]) {
    assert.equal(commentLines(text, syntax).unread, null, `${syntax}: ${text}`);
  }
  // Duplicate keys do not make a YAML document invalid: its comments are read.
  const duplicated = commentLines('a: 1 # x\na: 2 # y', YAML);
  assert.equal(duplicated.unread, null);
  assert.equal(duplicated.lines.size, 2);
});

// YAML the parser reports as invalid is read the same way, so a directive
// never rests on a reading the format does not define. A duplicate key is the
// exception: the document is still read, and its comments are its own.
test('YAML the parser reports as invalid, other than for a duplicate key, has no comments', () => {
  for (const [label, lines] of [
    ['a mapping and a sequence at one level', ['k: v # a', '- x # b']],
    ['a quoted scalar continued at the indentation of its key', ['n: "', '# i', '" # j']],
    ['a block scalar with an indentation of zero', ['n: |0', '  # f']],
  ]) {
    assert.deepEqual(commentLines(lines.join('\n'), YAML).lines, new Map(), label);
  }
  assert.deepEqual(Object.fromEntries(commentLines(['a: 1 # x', 'a: 2 # y'].join('\n'), YAML).lines), {
    0: [C('x', false, true)],
    1: [C('y', false, true)],
  });
});

// Each parser loads on first use. A checkout without the development
// toolchain still loads the lint, and a file that needs a missing parser stops
// it with the install instruction, not as a file without comments. The child
// process stands in for that checkout: its preload makes every parser
// unresolvable, so nothing here depends on removing an installed package.
const PARSERS = /^(?:typescript|toml-eslint-parser|mdast-util-from-markdown)$|vendor[\\/]node_modules[\\/]yaml/u;
test('a missing parser fails when a file needs it, not when the lint loads', () => {
  const probe = `await import(${JSON.stringify(new URL('./no-transcript-refs.mjs', import.meta.url).href)});
const lint = await import(${JSON.stringify(new URL('./comment-context.mjs', import.meta.url).href)});
const failures = {};
for (const syntax of [lint.SLASH, lint.YAML, lint.TOML, lint.MARKDOWN]) {
  try {
    lint.commentLines('x', syntax);
    failures[syntax] = null;
  } catch (error) {
    failures[syntax] = error.message;
  }
}
console.log(JSON.stringify(failures));`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnLimited(process.execPath, [...unresolvableModules(PARSERS), '--input-type=module', '-e', probe], {
    encoding: 'utf8',
    env,
  });
  assert.equal(child.status, 0, `the lint did not load without its parsers: ${child.stderr}`);
  const message = (name) => `Cannot load the authoring toolchain (${name}: MODULE_NOT_FOUND); run ${LINT_INSTALL}`;
  // The vendored `yaml` is the one parser that is not a root package: its loader
  // reports its own missing payload, as the tools that read YAML do.
  assert.deepEqual(JSON.parse(child.stdout), {
    slash: message('typescript'),
    yaml: new MissingDependencyError().message,
    toml: message('toml-eslint-parser'),
    markdown: message('mdast-util-from-markdown'),
  });
});

// A checkout whose toolchain is installed but whose vendored payload lacks
// `yaml` is told that the vendored payload is incomplete, not to install the
// toolchain: only the YAML reader stops, and the others still read.
test('a missing vendored yaml stops only the YAML reader, with the vendored-payload message', () => {
  const probe = `const lint = await import(${JSON.stringify(new URL('./comment-context.mjs', import.meta.url).href)});
const results = {};
for (const [syntax, text] of [[lint.SLASH, 'x(); // a'], [lint.YAML, 'k: v # a'], [lint.TOML, 'k = 1 # a'], [lint.MARKDOWN, '<!-- a -->']]) {
  try {
    const { lines, unread } = lint.commentLines(text, syntax);
    results[syntax] = { lines: lines.size, unread };
  } catch (error) {
    results[syntax] = { error: error.name, message: error.message };
  }
}
console.log(JSON.stringify(results));`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnLimited(
    process.execPath,
    [...unresolvableModules(/vendor[\\/]node_modules[\\/]yaml$/u), '--input-type=module', '-e', probe],
    { encoding: 'utf8', env },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), {
    slash: { lines: 1, unread: null },
    yaml: { error: 'MissingDependencyError', message: new MissingDependencyError().message },
    toml: { lines: 1, unread: null },
    markdown: { lines: 1, unread: null },
  });
});

// Every reader fails closed whatever makes its parser fail, not only on the
// inputs that break today's parser: each row replaces one parser, in a child
// process, with a stand-in that throws when called, and the file then has no
// comments, the cause is the stand-in's error, the lint notes the file, and
// the reference its directive would have exempted is reported. The seam is
// the same for all four: a preload over `Module._load` (`throwingExport`)
// that returns a copy of the package with its parsing export replaced, since
// every parser is loaded through `createRequire`. An ES-module package's
// namespace cannot be changed in place, so its exports are copied as well.
for (const [syntax, file, text, pattern, name] of [
  [
    SLASH,
    'tools/tool.mjs',
    "// transcript-ref: the tool names the tree it maintains\nconst root = 'ai/log/one';",
    /^typescript$/u,
    'createSourceFile',
  ],
  [
    YAML,
    'config/tree.yml',
    '# transcript-ref: the setting names the tree it declares\nroot: ai/log/one',
    /vendor[\\/]node_modules[\\/]yaml$/u,
    'parseAllDocuments',
  ],
  [
    TOML,
    'config/tree.toml',
    '# transcript-ref: the setting names the tree it declares\nroot = "ai/log/one"',
    /^toml-eslint-parser$/u,
    'parseTOML',
  ],
  [
    MARKDOWN,
    'docs/tree.md',
    '<!-- transcript-ref: the guide explains the log layout -->\nSee ai/log/one.',
    /^mdast-util-from-markdown$/u,
    'fromMarkdown',
  ],
]) {
  test(`${syntax}: a parser that throws when called leaves no directives, and the lint notes the file with the cause`, () => {
    const input = { files: [file], transcripts: ['ai/log'], allowlistPath: 'allowlist.json' };
    const control = collectTranscriptRefs({ ...input, read: () => text });
    assert.deepEqual([control.findings, control.notes], [[], []], 'the directive exempts the reference when read');
    const message = `stand-in ${name} failed`;
    const probe = `const { commentLines } = await import(${JSON.stringify(new URL('./comment-context.mjs', import.meta.url).href)});
const { collectTranscriptRefs } = await import(${JSON.stringify(new URL('./no-transcript-refs.mjs', import.meta.url).href)});
const text = ${JSON.stringify(text)};
const { lines, unread } = commentLines(text, ${JSON.stringify(syntax)});
const outcome = collectTranscriptRefs({ ...${JSON.stringify(input)}, read: () => text });
console.log(JSON.stringify({ lines: lines.size, unread, notes: outcome.notes, findings: outcome.findings.map(({ path, line }) => ({ path, line })) }));`;
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawnLimited(
      process.execPath,
      [...throwingExport(pattern, name, message), '--input-type=module', '-e', probe],
      { encoding: 'utf8', env },
    );
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), {
      lines: 0,
      unread: message,
      notes: [`${file}: directives not read: ${message}`],
      findings: [{ path: file, line: 2 }],
    });
  });
}

// The cause in the note is never empty: it is the first line of the parser's
// message that still holds text once a trailing colon is removed, trimmed,
// and a fixed phrase when no line does. Each row throws a message of that
// shape from the YAML parser's stand-in, in a child process.
for (const [label, message, cause] of [
  ['an empty message', '', 'the parser failed without a message'],
  ['a message whose first line is empty', '\nsecond line only', 'second line only'],
  ['a message that is only a colon', ':', 'the parser failed without a message'],
  ['a first line ending in a colon', 'bad input at line 1:\n\nk: v', 'bad input at line 1'],
]) {
  test(`a parser failure with ${label} still notes the file, with a cause of text`, () => {
    const file = 'config/tree.yml';
    const text = '# transcript-ref: the setting names the tree it declares\nroot: ai/log/one';
    const input = { files: [file], transcripts: ['ai/log'], allowlistPath: 'allowlist.json' };
    const probe = `const { commentLines } = await import(${JSON.stringify(new URL('./comment-context.mjs', import.meta.url).href)});
const { collectTranscriptRefs } = await import(${JSON.stringify(new URL('./no-transcript-refs.mjs', import.meta.url).href)});
const text = ${JSON.stringify(text)};
const { unread } = commentLines(text, 'yaml');
const outcome = collectTranscriptRefs({ ...${JSON.stringify(input)}, read: () => text });
console.log(JSON.stringify({ unread, notes: outcome.notes, findings: outcome.findings.map(({ path, line }) => ({ path, line })) }));`;
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawnLimited(
      process.execPath,
      [
        ...throwingExport(/vendor[\\/]node_modules[\\/]yaml$/u, 'parseAllDocuments', message),
        '--input-type=module',
        '-e',
        probe,
      ],
      { encoding: 'utf8', env },
    );
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), {
      unread: cause,
      notes: [`${file}: directives not read: ${cause}`],
      findings: [{ path: file, line: 2 }],
    });
  });
}

test('an unknown syntax has no comments', () => {
  assert.deepEqual(commentLines('# a\n// b\n<!-- c -->', 'unknown'), { lines: new Map(), unread: null });
});

// Ruby, Perl, Python, HTML and JSX are not formats this repository's own work
// is written in, so they have no reader: text that would be a comment to
// those languages is not a comment here, and so never a directive.
test('a Ruby, Perl, Python, HTML or JSX file has no comments, whatever its text looks like', () => {
  for (const syntax of ['ruby', 'perl']) {
    assert.deepEqual(
      commentLines(['# a', 'x = 1 # b', '=begin', 'c', '=end', '=pod', 'd', '=cut'].join('\n'), syntax).lines,
      new Map(),
    );
  }
  for (const syntax of ['python', 'html', 'jsx']) {
    assert.deepEqual(
      commentLines(['# a', 'x = 1 # b', '<!-- c -->', '<p>{/* d */}</p>', '// e'].join('\n'), syntax).lines,
      new Map(),
    );
  }
});
