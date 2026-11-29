// The human-readable summary of a capture. It restates the record for a
// reader and links the files beside it; record.json remains authoritative.
// Each linked name comes from the module that owns it, so a renamed file
// cannot leave a dead link here.
import { RECORD_FILE, SUITE_LOG, checkLog } from './artifacts.mjs';
import { FACTS_FILE } from './facts.mjs';
import { STAGED_DIFF_FILE, STATUS_AFTER_FILE, STATUS_BEFORE_FILE } from './git-observations.mjs';
import { SELECTION_FILE } from './selection.mjs';

export const SUMMARY_FILE = 'summary.md';

const cell = (value) => String(value ?? '').replaceAll('|', '\\|');
const code = (value) => (value === null || value === undefined ? 'unavailable' : `\`${value}\``);

function checkRow(outcome, executed) {
  const logs = executed.has(outcome.name)
    ? `[stdout](${checkLog(outcome.name, 'stdout')}) · [stderr](${checkLog(outcome.name, 'stderr')})`
    : 'not run';
  const detail = outcome.error ?? outcome.rationale ?? '';
  const status = outcome.signal ? `signal ${outcome.signal}` : (outcome.status ?? '—');
  return `| ${cell(outcome.name)}${outcome.advisory ? ' (advisory)' : ''} | ${cell(outcome.outcome)} | ${cell(status)} | ${Math.round(outcome.durationMs)} ms | ${logs} | ${cell(detail)} |`;
}

/** Markdown for `record` and `facts`; `executed` names the checks that have log files. */
export function renderSummary(record, facts, executed) {
  const { environment, timing, unavailable } = facts;
  const stability = record.treeStable
    ? 'unchanged after the checks (endpoints compared; intermediate edits are not observed)'
    : `changed or unreadable after the checks, so the result is invalid (${JSON.stringify(record.after)})`;
  const lines = [
    `# Verification capture ${record.sequence}`,
    '',
    `Result: **${record.result}**`,
    '',
    `- Candidate: HEAD ${code(record.head)}, index tree ${code(record.indexTree)}`,
    `- Checkout: ${code(record.checkout)}`,
    `- Candidate stability: ${stability}`,
    `- Selection: ${code(record.selectionDigest)}; baseline ${record.baseline.map(code).join(', ') || 'none'}`,
    `- Toolchain: Node ${code(environment.node)}, npm ${code(environment.npm)}, ${code(environment.git)}`,
    `- Platform: ${code(environment.platform)} ${code(environment.arch)}`,
    `- Timing: ${timing.startedAt} to ${timing.finishedAt} (${Math.round(timing.durationMs)} ms)`,
  ];
  for (const { fact, reason } of unavailable) lines.push(`- Unavailable fact: ${fact} (${reason})`);
  if (facts.installed) {
    const lock = facts.installed.npmLock;
    lines.push(
      `- Installed npm metadata: ${code(lock.path)}, ${code(lock.sha256)}${lock.unavailable ? ` (${lock.unavailable})` : ''}; this does not prove installed package contents`,
      `- Ignored input locations at the start: ${facts.ignored.map(code).join(', ') || 'none'}`,
    );
  }
  lines.push(
    '',
    '## Checks',
    '',
    '| Check | Outcome | Status | Duration | Logs | Detail |',
    '| --- | --- | --- | --- | --- | --- |',
    ...record.outcomes.map((outcome) => checkRow(outcome, executed)),
    '',
    '## Files',
    '',
    `- [${RECORD_FILE}](${RECORD_FILE}): the authoritative record and artifact digests`,
    `- [${FACTS_FILE}](${FACTS_FILE}): environment and timing facts`,
    `- [${SELECTION_FILE}](${SELECTION_FILE}): the checks registered for execution, with defaults made explicit. See the outcome rows and logs above for what ran.`,
    `- [suite log](${SUITE_LOG}): the runner output`,
    ...(facts.git
      ? [
          `- [staged diff](${STAGED_DIFF_FILE}): binary-capable patch`,
          `- [status before](${STATUS_BEFORE_FILE}): NUL-delimited porcelain status`,
          `- [status after](${STATUS_AFTER_FILE}): ${facts.git.afterStatus.available ? 'NUL-delimited porcelain status' : `unavailable (${facts.git.afterStatus.reason})`}`,
        ]
      : []),
    '',
  );
  return lines.join('\n');
}
