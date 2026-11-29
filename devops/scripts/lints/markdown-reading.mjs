// How the house lints read Markdown, and the line table they share.
//
// Markdown is read as CommonMark by `mdast-util-from-markdown`, the one parser
// both the comment reader (`comment-context.mjs`) and the link reader
// (`no-external-refs.mjs`) use, after any byte-order mark. The parser reports
// offsets into the text it was given, so this module also owns the table that
// places an offset on its line, numbered as the lints number lines: at `\n` or
// `\r\n`. The comment reader uses that table for every format it reads, not
// only Markdown.
import { loadToolchainPackage } from '../../../tools/lib/lint.mjs';

/**
 * `text` without a leading byte-order mark, which opens a file and is not its
 * content, and the offset in `text` at which that remainder starts. A parser
 * that would read the mark as content reads the remainder instead.
 */
export function withoutByteOrderMark(text) {
  return text.startsWith('\uFEFF') ? { body: text.slice(1), offset: 1 } : { body: text, offset: 0 };
}

/** The offset at which each line of `text` starts, lines ending at `\n` or `\r\n`. */
export function lineStarts(text) {
  const starts = [0];
  for (const match of text.matchAll(/\r?\n/gu)) starts.push(match.index + match[0].length);
  return starts;
}

/** The zero-based line holding `offset`, in the `starts` that `lineStarts` returned. */
export function lineOf(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

/**
 * The house lints' one reading of Markdown: `mdast-util-from-markdown`,
 * loaded now so that a missing toolchain fails here. The returned function
 * parses `text` as CommonMark, after any leading byte-order mark, with the
 * given `mdastExtensions`, and returns `{ tree, offset }`: the syntax tree and
 * the offset in `text` that its positions count from.
 */
export function markdownParser() {
  const { fromMarkdown } = loadToolchainPackage('mdast-util-from-markdown');
  return (text, { mdastExtensions = [] } = {}) => {
    const { body, offset } = withoutByteOrderMark(text);
    return { tree: fromMarkdown(body, { mdastExtensions }), offset };
  };
}
