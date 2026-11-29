// no-plan-refs-lint:allow this module defines the vocabulary the rule detects
// Detection of planning provenance embedded in implementation content.
//
// Code describes what a thing is and does, not which plan or phase introduced
// it: renumbering the plans must produce no code-file diff. Provenance belongs
// in plans, decision records and commit history.
import { applyFileAllowance, fileAllowance } from './allowances.mjs';
import { escapeRegExp } from './regexp-literal.mjs';
import { readOrRecord } from './source-read.mjs';

export const PLAN_REFERENCE = 'plan-reference';
export const PHASE_REFERENCE = 'phase-reference';

const PLAN_MARKER = 'plan-ref:';
// Two-phase commits and multi-pass algorithms also read "Phase N", so a phase
// carries its own annotation rather than the plan one.
const DOMAIN_PHASE_MARKER = 'domain-phase:';

const PLAN_WORDS = ['plan', 'dev-plan', 'feature-plan', 'spot-plan', 'debt'];
const PLAN_ROOTS = ['docs', 'plans', 'dev-plans', 'feature-plans', 'spot-plans', 'tech-debt'];

const alternatives = (words) =>
  [...new Set(words)]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');

function detectors({ planWords = [], planRoots = [] }) {
  return [
    {
      // `Plan 005`, `plan-24`, `Spot-Plan 07`, `Debt 02`.
      pattern: new RegExp(`\\b(?:${alternatives([...PLAN_WORDS, ...planWords])})[\\s_-]?\\d+(?:_|\\b)`, 'giu'),
      code: PLAN_REFERENCE,
      description: 'names a plan',
      marker: PLAN_MARKER,
    },
    {
      // `FP08`, `SP 24`: exactly two digits, so `SP800` (a standards number) does not match.
      pattern: /\b(?:FP|SP)[\s_-]?\d{2}(?:_|\b)/gu,
      code: PLAN_REFERENCE,
      description: 'names a plan',
      marker: PLAN_MARKER,
    },
    {
      // A path into a numbered plan tree, anchored on the family directory.
      pattern: new RegExp(
        `\\b(?:${alternatives([...PLAN_ROOTS, ...planRoots])})/(?:[a-z0-9._-]+/)*\\d{2,3}-[a-z0-9][a-z0-9-]*`,
        'gu',
      ),
      code: PLAN_REFERENCE,
      description: 'points into a numbered plan tree',
      marker: PLAN_MARKER,
    },
    {
      pattern: /\bphase[\s_-]?\d+(?:_|\b)/giu,
      code: PHASE_REFERENCE,
      description: 'names a phase',
      marker: DOMAIN_PHASE_MARKER,
    },
  ];
}

/** The reason a file gives for carrying the vocabulary, within its first forty lines; null when none. */
function fileAllowReason(text) {
  return fileAllowance(text, 'no-plan-refs-lint')?.reason || null;
}

/** True when a candidate line carries `marker` followed by a rationale. */
function annotated(candidates, marker) {
  return candidates.some((line) => {
    const at = line?.indexOf(marker) ?? -1;
    return at >= 0 && line.slice(at + marker.length).trim().length > 0;
  });
}

const overlaps = (taken, start, end) => taken.some(([from, to]) => start < to && from < end);

/**
 * Findings `{code, path, line, message}` for plan and phase references in
 * `text`. Each line is tested on its own and joined with its predecessor,
 * because a reference wrapped across a line break hides from a per-line scan;
 * a wrapped reference is reported at the line where it starts. Every
 * independent reference is reported, not only the first on a line.
 */
export function noPlanRefFindings(text, file, options = {}) {
  if (fileAllowReason(text)) return [];
  const lines = text.split(/\r?\n/u);
  const findings = [];
  const report = (line, column, match, detector) =>
    findings.push({
      column,
      finding: {
        code: detector.code,
        path: file,
        line,
        message:
          `\`${match.replace(/_+$/u, '')}\` ${detector.description}; code refers to implementation, not to plans. ` +
          `Move the provenance to the plan, a decision record or the commit, or annotate the line with ` +
          `\`${detector.marker} <reason>\`.`,
      },
    });

  lines.forEach((line, index) => {
    const previous = index > 0 ? lines[index - 1] : undefined;
    const beforePrevious = index > 1 ? lines[index - 2] : undefined;
    const taken = [];
    for (const detector of detectors(options)) {
      if (!annotated([line, previous], detector.marker)) {
        for (const match of line.matchAll(detector.pattern)) {
          const end = match.index + match[0].length;
          if (overlaps(taken, match.index, end)) continue;
          taken.push([match.index, end]);
          report(index + 1, match.index, match[0], detector);
        }
      }
      if (previous === undefined || annotated([previous, beforePrevious], detector.marker)) continue;
      const joined = `${previous} ${line}`;
      for (const match of joined.matchAll(detector.pattern)) {
        const end = match.index + match[0].length;
        if (match.index < previous.length && end > previous.length) report(index, match.index, match[0], detector);
      }
    }
  });

  return findings.sort((a, b) => a.finding.line - b.finding.line || a.column - b.column).map(({ finding }) => finding);
}

/** Run the lint over repository-relative `files`, reading each through `read`. */
export function collectPlanRefs({ files, read, planWords, planRoots }) {
  const outcome = { lint: 'no-plan-refs-lint', findings: [], notes: [], skipped: null, summary: '' };
  const provenance = new Set();
  let candidates = 0;
  let scanned = 0;
  for (const original of files) {
    const file = original.replaceAll('\\', '/');
    const home = ['docs/', 'ai/'].find((prefix) => file.startsWith(prefix));
    if (home) {
      provenance.add(home);
      continue;
    }
    const name = file.split('/').at(-1);
    if (['IMPLEMENTATION-LOG.md', 'DECISION-LOG.md'].includes(name)) continue;
    if (
      !CODE_EXTENSIONS.has(name.split('.').at(-1)) &&
      !CODE_FILE_NAMES.has(name) &&
      !(file.startsWith('.githooks/') && !name.includes('.'))
    )
      continue;
    candidates += 1;
    const text = readOrRecord(read, original, outcome.findings, { path: file });
    if (text === undefined) continue;
    if (applyFileAllowance(fileAllowance(text, outcome.lint), file, outcome)) continue;
    scanned += 1;
    outcome.findings.push(...noPlanRefFindings(text, file, { planWords, planRoots }));
  }
  for (const home of provenance) outcome.notes.push(`${home} not searched: it is a home for plan provenance`);
  if (!candidates) outcome.skipped = 'no code-tier files were found outside the paths that carry plan provenance';
  outcome.summary = `${scanned} code-tier file(s) scanned`;
  return outcome;
}

const CODE_EXTENSIONS = new Set([
  'c',
  'cc',
  'cjs',
  'cpp',
  'css',
  'go',
  'graphql',
  'h',
  'hpp',
  'html',
  'java',
  'js',
  'json',
  'jsx',
  'kt',
  'kts',
  'lock',
  'm',
  'mjs',
  'mm',
  'proto',
  'py',
  'rb',
  'rs',
  'scss',
  'sh',
  'sql',
  'swift',
  'toml',
  'ts',
  'tsx',
  'yaml',
  'yml',
]);
const CODE_FILE_NAMES = new Set(['.env.example', '.gitignore', '.npmrc', 'Dockerfile', 'Justfile', 'justfile']);
