// Which text of a file is a comment, as a parser for its format reads it.
//
// Each reader hands the file to a maintained parser (`typescript` for
// JavaScript and TypeScript, the vendored `yaml` package, `mdast-util-from-markdown`
// for Markdown, read through `markdown-reading.mjs`, and `toml-eslint-parser`
// for TOML), collects the comment ranges
// it finds as offsets and reports, per line, the comments that line holds:
// their text, whether the comment is all the line holds (`whole`) and whether
// it ends a line of other content (`trailing`). Text the parser reads as a
// string, template, scalar, code block or quoted example is never a comment,
// whatever it looks like. Only the formats this repository's own skills,
// workflows and tooling are written in have a reader; a file of any other
// format has no comments here, so nothing in it can be a directive, and its
// references are still reported.
//
// A reader that fails, for any reason but a missing toolchain, reports no
// comments and says why: a file its parser cannot read has no directives, and
// the cause lets the lint name the file whose directives it did not read. Each
// parser loads when a file first needs it, so a checkout without the
// development toolchain still loads the lint and stops, with the install
// instruction, only then. The vendored `yaml` package is not part of that
// toolchain: it loads through `tools/lib/yaml.mjs`, so its absence reports the
// incomplete vendored payload instead.

import { firstCauseLine, loadToolchainPackage } from '../../../tools/lib/lint.mjs';
import { loadYaml } from '../../../tools/lib/yaml.mjs';
import { lineOf, lineStarts, markdownParser, withoutByteOrderMark } from './markdown-reading.mjs';

/** The comment syntaxes known here. */
export const SLASH = 'slash';
export const YAML = 'yaml';
export const TOML = 'toml';
export const MARKDOWN = 'markdown';

const comment = (text, { whole = false, trailing = false } = {}) => ({ text: text.trim(), whole, trailing });

const loaded = new Map();

// Each parser loads on first use, so a checkout without the development
// toolchain still loads the lint and fails only when a file needs the parser,
// with the same error as the structure lints.
function load(name) {
  if (!loaded.has(name)) loaded.set(name, loadToolchainPackage(name));
  return loaded.get(name);
}

const UNEXPLAINED = 'the parser failed without a message';

/**
 * Why a reader failed, as one line of text. A fixed phrase supplies the reason
 * when the reader gives no usable message.
 */
function causeOf(error) {
  return firstCauseLine(error) || UNEXPLAINED;
}

/**
 * `{ ranges, unread }`: the comment ranges `read` returns and a null `unread`,
 * or, when reading fails for any reason, a stack overflow on deeply nested
 * input included, no ranges and the cause as `unread`. A file a parser cannot
 * read has no comments, so it has no directives and its references are still
 * reported. Load a parser before calling this, so that a missing toolchain
 * still stops the lint instead of reading as a file without comments.
 */
function orNoComments(read) {
  try {
    return { ranges: read(), unread: null };
  } catch (error) {
    return { ranges: [], unread: causeOf(error) };
  }
}

/** The offset where the content of line `index` ends, before its line break. */
function lineEnd(text, starts, index) {
  let end = index + 1 < starts.length ? starts[index + 1] : text.length;
  if (end > starts[index] && text[end - 1] === '\n') end -= 1;
  if (end > starts[index] && text[end - 1] === '\r') end -= 1;
  return end;
}

/**
 * Per-line comments of `text` from comment ranges `{ start, end, bodyStart,
 * bodyEnd }`, offsets of the whole comment and of its text: each line a
 * comment touches holds that comment's text on the line, `whole` when nothing
 * else is on the line and `trailing` when other content precedes it and
 * nothing follows it. `decorate` maps each line's text before it is trimmed.
 * With `multiLine` false, a comment that spans lines is dropped together with
 * every other comment on the lines it touches.
 */
function commentsByLine(text, ranges, { decorate = (body) => body, multiLine = true } = {}) {
  const starts = lineStarts(text);
  const found = new Map();
  const spans = [...ranges]
    .sort((a, b) => a.start - b.start)
    .map((range) => ({
      range,
      first: lineOf(starts, range.start),
      last: lineOf(starts, Math.max(range.start, range.end - 1)),
    }));
  const dropped = new Set();
  if (!multiLine) {
    for (const { first, last } of spans) {
      for (let index = first; last > first && index <= last; index++) dropped.add(index);
    }
  }
  for (const { range, first, last } of spans) {
    if (!multiLine && last > first) continue;
    for (let index = first; index <= last; index++) {
      if (dropped.has(index)) continue;
      const start = starts[index];
      const end = lineEnd(text, starts, index);
      const bodyStart = Math.max(start, range.bodyStart);
      const bodyEnd = Math.min(end, range.bodyEnd);
      const before = text.slice(start, Math.max(start, range.start)).trim() !== '';
      const after = text.slice(Math.min(end, range.end), end).trim() !== '';
      const body = bodyEnd > bodyStart ? text.slice(bodyStart, bodyEnd) : '';
      if (!found.has(index)) found.set(index, []);
      found.get(index).push(comment(decorate(body), { whole: !before && !after, trailing: before && !after }));
    }
  }
  return new Map([...found].sort(([a], [b]) => a - b));
}

/** A reader's result, `{ lines, unread }`, from the `{ ranges, unread }` its parser returned. */
const byLine = (text, { ranges, unread }, options) => ({ lines: commentsByLine(text, ranges, options), unread });

/**
 * JavaScript and TypeScript, read by the TypeScript compiler's parser, which
 * recovers from errors: every comment range before or after any node or
 * token. A JSDoc comment is reported once, as the comment it is, not again
 * through the nodes the compiler parses inside it.
 */
function slashRanges(text) {
  const ts = load('typescript');
  return orNoComments(() => {
    const source = ts.createSourceFile('input.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const ranges = new Map();
    const add = (range) => ranges.set(range.pos, range);
    const isJsDoc = (node) => node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode;
    // An explicit stack: a long chain such as `a / b / b …` nests deeper than the call stack allows.
    const pending = [source];
    while (pending.length) {
      const node = pending.pop();
      if (isJsDoc(node)) continue;
      for (const range of ts.getLeadingCommentRanges(text, node.pos) ?? []) add(range);
      for (const range of ts.getTrailingCommentRanges(text, node.end) ?? []) add(range);
      pending.push(...node.getChildren(source));
    }
    return [...ranges.values()].map(({ pos, end, kind }) => {
      const closed =
        kind === ts.SyntaxKind.MultiLineCommentTrivia && end - pos >= 4 && text.slice(end - 2, end) === '*/';
      return { start: pos, end, bodyStart: pos + 2, bodyEnd: closed ? end - 2 : end };
    });
  });
}

// The decorative `*` that may lead each line of a block comment, the opener
// line of `/** … */` included, is not part of the comment's text.
const slashComments = (text) => byLine(text, slashRanges(text), { decorate: (body) => body.replace(/^\s*\*/u, '') });

/**
 * YAML, read by the vendored `yaml` package's parser: every comment token of
 * its concrete syntax tree, which keeps each comment with its offset, so a
 * `#` inside a quoted or block scalar is never one.
 */
function yamlRanges(text) {
  const { Parser, parseAllDocuments } = loadYaml();
  return orNoComments(() => {
    // A document the package reports as invalid is not read, so an exemption
    // fails closed; the first error it reports is the cause. A duplicate key is
    // a fault of meaning, not of structure: the comments of such a document are
    // still comments.
    const invalid = parseAllDocuments(text)
      .flatMap(({ errors }) => errors)
      .find(({ code }) => code !== 'DUPLICATE_KEY');
    if (invalid) throw invalid;
    const ranges = [];
    // An explicit stack: deeply nested collections nest deeper than the call stack allows.
    const pending = [...new Parser().parse(text)];
    while (pending.length) {
      const value = pending.pop();
      if (Array.isArray(value)) pending.push(...value);
      else if (value && typeof value === 'object') {
        if (value.type === 'comment' && typeof value.source === 'string' && Number.isInteger(value.offset)) {
          const end = value.offset + value.source.length;
          ranges.push({ start: value.offset, end, bodyStart: value.offset + 1, bodyEnd: end });
        }
        for (const [key, child] of Object.entries(value)) if (key !== 'source') pending.push(child);
      }
    }
    return ranges;
  });
}

const yamlComments = (text) => byLine(text, yamlRanges(text));

/**
 * TOML, read by `toml-eslint-parser`: the comments of the file's syntax tree.
 * A file it rejects, a repeated key included, has no comments.
 */
function tomlRanges(text) {
  const { parseTOML } = load('toml-eslint-parser');
  const { body, offset } = withoutByteOrderMark(text);
  return orNoComments(() =>
    parseTOML(body).comments.map(({ range: [from, to] }) => {
      const start = offset + from;
      const end = offset + to;
      return { start, end, bodyStart: start + 1, bodyEnd: end };
    }),
  );
}

const tomlComments = (text) => byLine(text, tomlRanges(text));

const HTML_COMMENT = /<!--([\s\S]*?)-->/gu;

/**
 * Markdown, read as CommonMark by `mdast-util-from-markdown`: the `<!-- -->`
 * comments inside the document's HTML nodes, block or inline. Code spans,
 * fenced and indented code blocks are other node kinds and hold none, and the
 * HTML of a blockquote quotes material rather than comments on it.
 */
function markdownRanges(text) {
  const parse = markdownParser();
  return orNoComments(() => {
    const { tree, offset } = parse(text);
    const ranges = [];
    // An explicit stack: blockquotes and lists nest deeper than the call stack allows.
    const pending = [[tree, false]];
    while (pending.length) {
      const [node, quoted] = pending.pop();
      const inQuote = quoted || node.type === 'blockquote';
      if (node.type === 'html' && !inQuote && node.position) {
        const base = offset + node.position.start.offset;
        for (const match of text.slice(base, offset + node.position.end.offset).matchAll(HTML_COMMENT)) {
          const start = base + match.index;
          const end = start + match[0].length;
          ranges.push({ start, end, bodyStart: start + 4, bodyEnd: end - 3 });
        }
      }
      for (const child of node.children ?? []) pending.push([child, inQuote]);
    }
    return ranges;
  });
}

// A comment that spans lines is not a directive, and nothing else on the
// lines it touches is one: those lines hold no comments.
const markdownComments = (text) => byLine(text, markdownRanges(text), { multiLine: false });

const READERS = {
  [SLASH]: slashComments,
  [YAML]: yamlComments,
  [TOML]: tomlComments,
  [MARKDOWN]: markdownComments,
};

/**
 * The comments of `text` under `syntax`, as `{ lines, unread }`: `lines` maps
 * each zero-based line index to that line's comments as `{ text, whole,
 * trailing }`; `unread` is null when the reader read the file, and otherwise
 * the cause, one line, for which it read no comments: its parser failed or
 * refused the document as invalid. An unknown syntax has no comments and no
 * cause.
 */
export function commentLines(text, syntax) {
  const read = READERS[syntax];
  return read ? read(text) : { lines: new Map(), unread: null };
}
