// Explicit allowance directives, recognized only as comments of the file's
// format.
//
// A directive is one comment whose whole text is the marker, a whitespace
// boundary and its reason, such as `// transcript-ref: reason`,
// `# transcript-ref: reason` or `<!-- transcript-ref: reason -->`. Which text
// is a comment is decided by the parser for the format
// (`comment-context.mjs`): marker text inside a string, template literal,
// scalar, inline code span, code block or quoted example is content, not a
// comment, and exempts nothing. A directive stands alone on its line, or ends a
// line of other content. A whole-file directive stands alone. The marker is exact
// and followed by whitespace or the comment's end, so a longer token is not a
// marker. A format without a known comment syntax has no directives.
import { ALLOWANCE_HEADER_LINES } from './allowances.mjs';
import { MARKDOWN, SLASH, TOML, YAML, commentLines } from './comment-context.mjs';
import { escapeRegExp } from './regexp-literal.mjs';

// The formats whose comment syntax is known, by extension: those this
// repository's own skills, workflows and tooling are written in. A file of
// any other format has no directives, and its references are still reported.
const FORMATS = new Map([
  ...['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'].map((extension) => [extension, SLASH]),
  ...['.yaml', '.yml'].map((extension) => [extension, YAML]),
  ['.toml', TOML],
  ...['.md', '.markdown'].map((extension) => [extension, MARKDOWN]),
]);
// Interpreters an extensionless script may name on its first line.
const INTERPRETERS = new Map([['node', SLASH]]);

/** The comment syntax of `file`, or null when its format has none known here. */
export function commentSyntax(file, text = '') {
  const name = file.slice(file.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot > 0) return FORMATS.get(name.slice(dot).toLowerCase()) ?? null;
  const shebang = /^#!\s*(\S+)(?:\s+(\S+))?/u.exec(text);
  if (!shebang) return null;
  const interpreter = shebang[1].endsWith('/env') && shebang[2] ? shebang[2] : shebang[1];
  const base = interpreter.slice(interpreter.lastIndexOf('/') + 1);
  return INTERPRETERS.get(base) ?? null;
}

const directive = (marker) => new RegExp(`^${escapeRegExp(marker)}(?:\\s+(.*?))?$`, 'u');

/**
 * The directives in `text`, the content of `file`: `file` is the whole-file
 * directive carrying `fileMarker` within the first `headerLines` lines
 * (by default the shared `ALLOWANCE_HEADER_LINES`), as
 * `{ line, reason }` with an empty reason when it is bare, or null; `lines`
 * maps each zero-based line index holding a `lineMarker` directive to its
 * reason, empty when bare. `syntax` names the comment syntax used, or null
 * when the format has none and so nothing can be a directive. `unread` is
 * null, or the cause for which the file's comments, and so its directives,
 * could not be read.
 */
export function allowanceDirectives(text, file, { lineMarker, fileMarker, headerLines = ALLOWANCE_HEADER_LINES }) {
  const syntax = commentSyntax(file, text);
  const result = { syntax, file: null, lines: new Map(), unread: null };
  if (!syntax) return result;
  const line = directive(lineMarker);
  const header = directive(fileMarker);
  const { lines, unread } = commentLines(text, syntax);
  result.unread = unread;
  for (const [index, comments] of lines) {
    for (const { text: body, whole, trailing } of comments) {
      if (!whole && !trailing) continue;
      const found = line.exec(body);
      if (found && !result.lines.has(index)) result.lines.set(index, (found[1] ?? '').trim());
      const named = whole && index < headerLines && result.file === null ? header.exec(body) : null;
      if (named) result.file = { line: index + 1, reason: (named[1] ?? '').trim() };
    }
  }
  return result;
}
