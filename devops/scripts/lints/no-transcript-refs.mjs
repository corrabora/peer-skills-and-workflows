// no-transcript-refs-lint:allow this module defines how references to declared transcript trees are detected
// A record of how work was done is not authority for the work.
//
// A transcript may name anything; authored content may not name a transcript.
// Applicability is declared, not guessed: with no declared tree the lint
// reports a skip and reads nothing. The match is on the declared root, not on
// a path shape, because the references that matter are not all path-shaped.
// An allowance is an explicit directive in the file's own comment syntax;
// marker text in prose, strings or examples grants nothing.
import { applyFileAllowance } from './allowances.mjs';
import { readOrRecord } from './source-read.mjs';
import { allowanceDirectives } from './comment-directives.mjs';

export const TRANSCRIPT_REFERENCE = 'transcript-reference';
const DEFAULT_CONFIG_PATH = 'devops/scripts/no-transcript-refs-lint.json';

const LINE_MARKER = 'transcript-ref:';
const FILE_MARKER = 'no-transcript-refs-lint:allow';
// The whole-file window is the shared allowance policy, left to its owner's default.
const MARKERS = { lineMarker: LINE_MARKER, fileMarker: FILE_MARKER };
// Characters that may precede a reference without being part of it, so
// `xai/log` is not a reference to `ai/log` and `` `ai/log` `` is.
const BOUNDARY = new Set([' ', '\t', '"', "'", '`', '(', '<', ',', '=', '[', '/', '*', ':']);
const TAIL_END = /[\s"'`)\]>,;]/u;

const normalizeTree = (tree) => tree.replaceAll('\\', '/').replace(/\/+$/u, '');
const declaredTrees = (transcripts = []) => [...new Set(transcripts.map(normalizeTree).filter(Boolean))];

/** True when repository-relative `file` is `tree` or lies inside it. */
const within = (file, tree) => file === tree || file.startsWith(`${tree}/`);

/** The distinct transcript references one line makes, in order of appearance. */
function references(line, trees) {
  const found = [];
  for (const tree of trees) {
    for (let start = line.indexOf(tree); start >= 0; start = line.indexOf(tree, start + 1)) {
      if (start > 0 && !BOUNDARY.has(line[start - 1])) continue;
      const rest = line.slice(start + tree.length);
      const tail = rest.search(TAIL_END);
      const span = line.slice(start, start + tree.length + (tail < 0 ? rest.length : tail)).replace(/[.:]+$/u, '');
      if (!found.some((reference) => reference.span === span)) found.push({ span, start });
    }
  }
  return found.sort((a, b) => a.start - b.start).map(({ span }) => span);
}

/** The help a finding ends with: an allowance in the file's own comment syntax, or the allowlist when it has none. */
const remedy = (syntax, allowlistPath) =>
  syntax
    ? `annotate the line with a \`${LINE_MARKER} <reason>\` comment in this file's syntax.`
    : `accept the file with a reasoned row in ${allowlistPath}, because its format has no comment syntax this lint knows.`;

function referenceFindings(text, file, trees, directives, allowlistPath) {
  const reasoned = (index) => Boolean(directives.lines.get(index));
  const findings = [];
  text.split(/\r?\n/u).forEach((line, index) => {
    if (reasoned(index) || reasoned(index - 1)) return;
    for (const reference of references(line, trees)) {
      findings.push({
        code: TRANSCRIPT_REFERENCE,
        path: file,
        line: index + 1,
        message:
          `${reference} names a conversation transcript; a record of how work was done is not authority for ` +
          `the work. State the intent here and let the record hold the provenance, or ${remedy(directives.syntax, allowlistPath)}`,
      });
    }
  });
  return findings;
}

/**
 * Findings `{code, path, line, message}` for references to the declared
 * `transcripts` trees in `text`, the content of `file`. A line carrying a
 * `transcript-ref: <reason>` comment, or following one, is exempt, as is a
 * file whose first forty lines carry a `no-transcript-refs-lint:allow <reason>`
 * comment. A directive is recognized only in the file format's comment syntax
 * and only with a reason.
 */
export function transcriptRefFindings(text, file, { transcripts, allowlistPath }) {
  const trees = declaredTrees(transcripts);
  if (!trees.length) return [];
  const directives = allowanceDirectives(text, file, MARKERS);
  if (directives.file?.reason) return [];
  return referenceFindings(text, file, trees, directives, allowlistPath);
}

/**
 * Run the lint over repository-relative `files`, reading each through `read`.
 * Files inside a declared tree and the declaration at `configPath` are never
 * read: a transcript may cite anything, and declaring the trees is not citing them.
 * A file whose parser could not read it has no directives and is examined as
 * such; a note names it and the cause.
 */
export function collectTranscriptRefs({ files, read, transcripts, allowlistPath, configPath = DEFAULT_CONFIG_PATH }) {
  const outcome = { lint: 'no-transcript-refs-lint', findings: [], notes: [], skipped: null, summary: '' };
  const trees = declaredTrees(transcripts);
  if (!trees.length) {
    outcome.skipped =
      `no transcript tree is declared; ${configPath} names no transcripts, ` +
      `and a tree's shape is not a signal this lint reads`;
    return outcome;
  }
  let candidates = 0;
  let scanned = 0;
  for (const original of files) {
    const file = original.replaceAll('\\', '/');
    if (file === configPath || trees.some((tree) => within(file, tree))) continue;
    candidates += 1;
    const text = readOrRecord(read, original, outcome.findings, { path: file });
    if (text === undefined) continue;
    const directives = allowanceDirectives(text, file, MARKERS);
    // The file is still examined, with no directives; the note says why none exempted anything.
    if (directives.unread !== null) outcome.notes.push(`${file}: directives not read: ${directives.unread}`);
    if (applyFileAllowance(directives.file, file, outcome)) continue;
    scanned += 1;
    outcome.findings.push(...referenceFindings(text, file, trees, directives, allowlistPath));
  }
  if (!candidates) {
    outcome.skipped =
      `the ${trees.length} declared transcript tree(s) cover every file this lint reads, ` +
      `so no authored content remains to check`;
    return outcome;
  }
  outcome.summary = `scanned ${scanned} authored file(s) against ${trees.length} transcript tree(s)`;
  return outcome;
}
