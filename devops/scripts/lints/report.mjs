// Rendering of lint outcomes in the repository's finding protocol.
import { singleLine } from '../../../tools/lib/display-safety.mjs';
import { nonempty } from './config.mjs';

/**
 * Write `outcome` through `log` and return the exit status it implies. Every
 * field of a displayed line, the lint's name, a note, a finding's path,
 * pointer, code and message, the summary and a skip's rationale, shows through
 * `singleLine`, so repository text can neither split a line nor reach the
 * terminal as a control sequence.
 */
export function reportOutcome(outcome, { log = (line) => console.error(line) } = {}) {
  let failed = false;
  const protocolError = (message) => {
    log(`devops/scripts/lints/report.mjs:1: [report-protocol-error] ${message}`);
    failed = true;
  };
  if (!outcome || !nonempty(outcome.lint) || !Array.isArray(outcome.findings)) {
    protocolError('An outcome must name its lint and provide a findings array; its findings could not be reported.');
    return 1;
  }
  const name = singleLine(outcome.lint);
  if (!Array.isArray(outcome.notes)) protocolError(`${name}: notes must be an array.`);
  else {
    for (const note of outcome.notes) {
      if (!nonempty(note)) protocolError(`${name}: each scope note must be nonempty text.`);
      else log(`${name}: note: ${singleLine(note)}`);
    }
  }
  if (typeof outcome.summary !== 'string') protocolError(`${name}: summary must be text.`);
  if (outcome.skipped !== null && !nonempty(outcome.skipped)) {
    protocolError(`${name}: a skip must give a nonempty rationale or be null.`);
  }
  for (const [index, finding] of outcome.findings.entries()) {
    if (
      !finding ||
      !nonempty(finding.code) ||
      !nonempty(finding.path) ||
      !Number.isInteger(finding.line) ||
      finding.line < 1 ||
      !nonempty(finding.message) ||
      (finding.pointer !== undefined &&
        (typeof finding.pointer !== 'string' || (finding.pointer !== '' && !finding.pointer.startsWith('/'))))
    ) {
      protocolError(
        `${name}: finding ${index + 1} needs a code, path, positive integer line, message and optional JSON pointer; the malformed finding could not be reported.`,
      );
      continue;
    }
    const pointer = finding.pointer ? `#${singleLine(finding.pointer)}` : '';
    log(
      `${singleLine(finding.path)}:${finding.line}${pointer}: [${singleLine(finding.code)}] ${singleLine(finding.message)}`,
    );
    failed = true;
  }
  if (nonempty(outcome.skipped)) log(`${name}: skipped; ${singleLine(outcome.skipped)}`);
  else {
    const summary = typeof outcome.summary === 'string' && outcome.summary ? `${singleLine(outcome.summary)}; ` : '';
    log(`${name}: ${summary}${outcome.findings.length ? `${outcome.findings.length} finding(s)` : 'no findings'}`);
  }
  return failed ? 1 : 0;
}
