// Inline allowances sit beside the source they describe. Unlike allowlist
// rows, they are not checked for staleness; their rationale is echoed each run.
import { nonempty, pointerPart, record } from './config.mjs';

/** Code of the finding for a whole-file allowance that gives no reason. */
export const ALLOWANCE_REASON_MISSING = 'allowance-reason-missing';

/**
 * How many leading lines a whole-file allowance may occupy: the policy every
 * lint's whole-file marker shares, whatever grammar recognizes the marker.
 */
export const ALLOWANCE_HEADER_LINES = 40;

/** A lint's whole-file marker within the first `ALLOWANCE_HEADER_LINES` lines, including a missing reason; null if absent. */
export function fileAllowance(text, lint) {
  const marker = `${lint}:allow`;
  const lines = text.split(/\r?\n/u).slice(0, ALLOWANCE_HEADER_LINES);
  for (const [index, line] of lines.entries()) {
    const comment = /^\s*(?:\/\/|#|\/\*+|\*)\s*(.*)$/u.exec(line)?.[1];
    if (!comment?.startsWith(marker) || (comment.length > marker.length && !/\s/u.test(comment[marker.length])))
      continue;
    return {
      line: index + 1,
      reason: comment
        .slice(marker.length)
        .replace(/\*\/\s*$/u, '')
        .trim(),
    };
  }
  return null;
}

/**
 * Apply `allowance`, the whole-file marker found in `file` (or null), to
 * `outcome`: a marker with a reason echoes it as a note and returns true,
 * meaning the file is exempt; a marker without one adds a finding and returns
 * false, so the file is still examined; no marker changes nothing and returns
 * false.
 */
export function applyFileAllowance(allowance, file, outcome) {
  if (allowance?.reason) {
    outcome.notes.push(`${file} exempted (${allowance.reason})`);
    return true;
  }
  if (allowance)
    outcome.findings.push({
      code: ALLOWANCE_REASON_MISSING,
      path: file,
      line: allowance.line,
      message: 'A whole-file allowance needs a nonempty reason; the source is still examined.',
    });
  return false;
}

export const ALLOWLIST_STALE = 'allowlist-stale';

/** True for an exact, forward-slash, repository-relative file path with no traversal or glob syntax. */
function exactFile(value) {
  if (!nonempty(value) || value !== value.trim() || /[\\*?[\]{}:]/u.test(value) || value.startsWith('/')) return false;
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/**
 * Validate an optional `{ allow: [{ file, reason }] }` allowlist read from
 * `file`; `text` is null when the file is absent. Returns the valid rows, every
 * independent defect, and whether validation completed.
 */
export function readAllowlist(text, file) {
  const result = { allow: [], findings: [], complete: true };
  const add = (code, pointer, message) => result.findings.push({ code, path: file, line: 1, pointer, message });
  if (text === null) return result;
  let source;
  try {
    source = JSON.parse(text);
    if (!record(source)) throw new TypeError('the allowlist is not a JSON object');
  } catch (error) {
    add(
      'allowlist-parse-error',
      '',
      `The allowlist could not be parsed (${error.message}); its rows were not validated.`,
    );
    result.complete = false;
    return result;
  }
  for (const key of Object.keys(source)) {
    if (key !== 'allow') add('config-unknown-key', `/${pointerPart(key)}`, `Unknown allowlist key ${key}.`);
  }
  const rows = Object.hasOwn(source, 'allow') ? source.allow : [];
  if (!Array.isArray(rows)) {
    add('config-invalid-value', '/allow', 'allow must be an array of {file, reason} records.');
    return result;
  }
  rows.forEach((row, index) => {
    const pointer = `/allow/${index}`;
    if (!record(row)) {
      add('config-invalid-value', pointer, 'Each allowlist row must be a {file, reason} record.');
      return;
    }
    for (const key of Object.keys(row)) {
      if (!['file', 'reason'].includes(key))
        add('config-unknown-key', `${pointer}/${pointerPart(key)}`, `Unknown key ${key}.`);
    }
    const fileOK = exactFile(row.file);
    const reasonOK = nonempty(row.reason);
    if (!fileOK)
      add('allowlist-file-invalid', `${pointer}/file`, 'Name one exact repository-relative file with forward slashes.');
    if (!reasonOK)
      add('allowlist-reason-missing', `${pointer}/reason`, 'An exception needs a reason a reviewer can assess.');
    if (fileOK && reasonOK) result.allow.push({ file: row.file, reason: row.reason.trim() });
  });
  return result;
}

/**
 * Exempt findings whose code is in `allowCodes` at a row's exact file, echoing
 * each row used. Rows unused after a complete traversal of an applicable lint
 * fail as stale; a skipped or incomplete run says why no staleness was judged.
 * Infrastructure findings are never eligible unless `allowCodes` names them.
 */
export function applyAllowlist(outcome, { allow, allowCodes, configPath, complete }) {
  const eligible = new Set(allowCodes);
  const used = new Set();
  const findings = [];
  const notes = [...outcome.notes];
  for (const finding of outcome.findings) {
    const index = eligible.has(finding.code) ? allow.findIndex((row) => row.file === finding.path) : -1;
    if (index < 0) {
      findings.push(finding);
      continue;
    }
    if (!used.has(index)) {
      used.add(index);
      notes.push(`${finding.path} exempted by ${configPath} /allow/${index} (${allow[index].reason})`);
    }
  }
  if (outcome.skipped) {
    if (allow.length) notes.push(`allowlist staleness not judged: the lint was skipped (${configPath})`);
  } else if (!complete) {
    if (allow.length) notes.push(`allowlist staleness not judged: the traversal was incomplete (${configPath})`);
  } else {
    allow.forEach((row, index) => {
      if (used.has(index)) return;
      findings.push({
        code: ALLOWLIST_STALE,
        path: configPath,
        line: 1,
        pointer: `/allow/${index}`,
        message: `exception for ${row.file} matches no current finding; remove it with the code it covered`,
      });
    });
  }
  return { ...outcome, findings, notes };
}
