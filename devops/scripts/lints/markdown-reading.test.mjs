import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineOf, lineStarts, markdownParser, withoutByteOrderMark } from './markdown-reading.mjs';

// A byte-order mark opens a file and is not its content, so a parser reads what
// follows it, and positions in that reading count from the offset given here.
test('a leading byte-order mark is set aside with the offset its removal shifts positions by', () => {
  assert.deepEqual(withoutByteOrderMark('\uFEFF# T'), { body: '# T', offset: 1 });
  assert.deepEqual(withoutByteOrderMark('# T'), { body: '# T', offset: 0 });
  assert.deepEqual(withoutByteOrderMark('a\uFEFF'), { body: 'a\uFEFF', offset: 0 }, 'only a leading mark');
});

// The lints number lines as they split them, at `\n` or `\r\n`, so an offset
// a parser reports is placed on the line the reader sees.
test('the line table places every offset on its line, lines ending at a newline or a carriage return and newline', () => {
  const text = 'a\nbc\r\nd\re\n';
  const starts = lineStarts(text);
  assert.deepEqual(starts, [0, 2, 6, 10]);
  const lines = [...text].map((_, offset) => lineOf(starts, offset));
  assert.deepEqual(lines, [0, 0, 1, 1, 1, 1, 2, 2, 2, 2]);
  assert.equal(lineOf(starts, text.length), 3, 'the end of the text is on the last line');
  assert.deepEqual(lineStarts(''), [0]);
});

// The house lints read Markdown one way: CommonMark through
// `mdast-util-from-markdown`, after any byte-order mark, with the caller's
// syntax-tree extensions.
test('the Markdown parser reads CommonMark after a byte-order mark and runs the given extensions', () => {
  const parse = markdownParser();
  const { tree, offset } = parse('\uFEFF# Title\n\n[a](b.md)\n');
  assert.equal(offset, 1);
  assert.equal(tree.type, 'root');
  assert.deepEqual(
    tree.children.map(({ type }) => type),
    ['heading', 'paragraph'],
  );
  assert.equal(tree.children[0].position.start.offset, 0, 'positions count from after the mark');
  const opened = [];
  parse('[a](b.md)', {
    mdastExtensions: [{ enter: { resourceDestination: (token) => opened.push(token.start.offset) } }],
  });
  assert.deepEqual(opened, [4]);
});
