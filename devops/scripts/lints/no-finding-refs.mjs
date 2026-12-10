// Detection of literal numbered finding references in authored repository content.
//
// Review findings are transient Run records and confer no authority. Maintained
// prose, plans, guidance and code state the underlying issue, solution,
// rationale or a concise standalone description instead of a finding number.

import { readOrRecord } from './source-read.mjs';

export const FINDING_REFERENCE = 'finding-reference';

const FINDING_ID = /(?<![A-Za-z0-9])F-\d+(?![A-Za-z0-9])/giu;

// A comment or quote leader after indentation: `//` or `>`, or a `#` or `*`
// standing alone before horizontal whitespace or the end of the line, so
// headings such as `##`, anchors such as `#name` and emphasis are not leaders.
const LEADER = /^[ \t]*(?:\/\/|>|[#*](?=[ \t]|$))/u;
const leaderOf = (line) => LEADER.exec(line)?.[0].trimStart();

const MESSAGE =
  'names a numbered review finding; findings confer no authority. ' +
  'State the underlying issue, solution, rationale or a concise standalone description instead, ' +
  'and record a decision when the authority must survive across plans or concerns repository design, decisions, intent or architecture.';

/**
 * Findings `{code, path, line, message}` for numbered finding references in
 * `text`, the content of repository-relative `file`. URLs are scanned too,
 * since a public link can carry a finding number in its path or anchor. Each
 * line is tested on its own and joined with its predecessor, because a
 * reference wrapped across a line break hides from a per-line scan; a wrapped
 * reference is reported at the line where it starts. When both lines open with
 * the same comment or quote leader, the second line's leader is dropped before
 * joining, so a reference wrapped inside a comment or quotation is found too.
 */
export function noFindingRefFindings(text, file) {
  const lines = text.split(/\r?\n/u);
  const findings = [];
  const report = (line, token) =>
    findings.push({
      code: FINDING_REFERENCE,
      path: file,
      line,
      message: `\`${token.replace(/\s+/gu, '')}\` ${MESSAGE}`,
    });
  const direct = lines.map((line) => [...line.matchAll(FINDING_ID)]);
  lines.forEach((line, index) => {
    for (const match of direct[index]) report(index + 1, match[0]);
    if (index === 0) return;
    const previous = lines[index - 1].trimEnd();
    const leader = LEADER.exec(line);
    const continued = leader && leaderOf(lines[index - 1]) === leaderOf(line) ? line.slice(leader[0].length) : line;
    const joined = previous + continued.trimStart();
    for (const match of joined.matchAll(FINDING_ID)) {
      const end = match.index + match[0].length;
      // A complete reference on the first line takes precedence: a joined match
      // overlapping it only extends it with the next line's opening characters.
      const extendsDirect = direct[index - 1].some(
        (found) => found.index < end && match.index < found.index + found[0].length,
      );
      if (match.index < previous.length && end > previous.length && !extendsDirect) report(index, match[0]);
    }
  });
  return findings.sort((a, b) => a.line - b.line);
}

/** Run the lint over repository-relative `files`, reading each through `read`. */
export function collectFindingRefs({ files, read }) {
  const outcome = { lint: 'no-finding-refs-lint', findings: [], notes: [], skipped: null, summary: '' };
  let scanned = 0;
  for (const original of files) {
    const file = original.replaceAll('\\', '/');
    const text = readOrRecord(read, original, outcome.findings, { path: file });
    if (text === undefined) continue;
    scanned += 1;
    outcome.findings.push(...noFindingRefFindings(text, file));
  }
  if (!files.length) outcome.skipped = 'no authored files were found to examine';
  outcome.summary = `${scanned} file(s) scanned`;
  return outcome;
}
