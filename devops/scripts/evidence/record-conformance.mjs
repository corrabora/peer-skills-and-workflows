// Whether a capture record is a well-formed, self-consistent version 1 record:
// its envelope, the selection it declares, one outcome per selected check in
// order, a result that follows from those outcomes and the candidate's
// stability, a selection digest that re-derives from its own selection and
// recorded runtime, and a safe artifact list. Agreement with an expected
// candidate and with the files beside the record is checked elsewhere.
import { RECORD_FILE } from './artifacts.mjs';
import { selectionDigest } from './selection.mjs';

export const RECORD_SCHEMA = 'verification-evidence';
export const RECORD_VERSION = 1;

// Every version 1 field; an unknown or absent field means another format.
const FIELDS = [
  'schema',
  'version',
  'checkout',
  'sequence',
  'head',
  'indexTree',
  'result',
  'treeStable',
  'baseline',
  'selection',
  'selectionDigest',
  'runtime',
  'after',
  'outcomes',
  'artifacts',
];
const RESULTS = new Set(['pass', 'fail', 'invalid']);
const OUTCOMES = new Set(['passed', 'failed', 'blocked', 'skipped']);
const DIGEST = /^sha256:[0-9a-f]{64}$/u;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isStrings = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');
// "Nonempty" means holding a character other than whitespace, for a signal,
// an error and a rationale alike.
const nonemptyString = (value) => typeof value === 'string' && value.trim() !== '';
const finding = (code, pointer, message) => ({ code, path: RECORD_FILE, pointer, message });

function envelopeFindings(record) {
  if (!isObject(record))
    return [finding('record-shape', '', 'the record is not a JSON object; nothing else was examined')];
  const findings = [];
  if (record.schema !== RECORD_SCHEMA)
    findings.push(
      finding('record-format', '/schema', `schema is ${JSON.stringify(record.schema)}, not ${RECORD_SCHEMA}`),
    );
  if (record.version !== RECORD_VERSION)
    findings.push(
      finding('record-version', '/version', `version ${JSON.stringify(record.version)} is not ${RECORD_VERSION}`),
    );
  if (findings.length)
    findings.push(finding('record-format', '', 'an unsupported format; its fields were not examined'));
  return findings;
}

function fieldFindings(record) {
  const findings = [];
  for (const name of Object.keys(record))
    if (!FIELDS.includes(name)) findings.push(finding('record-field', `/${name}`, `unknown field ${name}`));
  for (const name of FIELDS)
    if (!Object.hasOwn(record, name)) findings.push(finding('record-field', `/${name}`, `missing field ${name}`));
  const types = [
    ['checkout', typeof record.checkout === 'string'],
    ['sequence', Number.isSafeInteger(record.sequence) && record.sequence >= 1],
    ['head', typeof record.head === 'string'],
    ['indexTree', typeof record.indexTree === 'string'],
    ['result', RESULTS.has(record.result)],
    ['treeStable', typeof record.treeStable === 'boolean'],
    ['selectionDigest', typeof record.selectionDigest === 'string' && DIGEST.test(record.selectionDigest)],
    ['runtime', isObject(record.runtime) && typeof record.runtime.execPath === 'string'],
    ['after', isObject(record.after)],
  ];
  for (const [name, valid] of types)
    if (Object.hasOwn(record, name) && !valid) findings.push(finding('record-field', `/${name}`, `invalid ${name}`));
  return findings;
}

/** The selected checks' names, or null when the selection is not a valid literal selection. */
function selectedNames(selection) {
  const valid =
    Array.isArray(selection) &&
    selection.every(
      (check) =>
        isObject(check) &&
        typeof check.name === 'string' &&
        typeof check.command === 'string' &&
        isStrings(check.args) &&
        (check.cwd === null || typeof check.cwd === 'string') &&
        isStrings(check.requires) &&
        typeof check.advisory === 'boolean',
    );
  if (!valid) return null;
  const names = selection.map(({ name }) => name);
  return new Set(names).size === names.length ? names : null;
}

function selectionFindings(record, names) {
  if (!names) return [finding('selection-shape', '/selection', 'the selection is not a list of uniquely named checks')];
  const findings = [];
  if (isObject(record.runtime) && typeof record.checkout === 'string') {
    const derived = selectionDigest(record.selection, record.checkout, record.runtime);
    if (derived !== record.selectionDigest)
      findings.push(
        finding(
          'selection-digest',
          '/selectionDigest',
          `the selection re-derives to ${derived}, not the recorded digest`,
        ),
      );
  }
  const baseline = record.baseline;
  if (!isStrings(baseline) || new Set(baseline).size !== baseline.length || baseline.some((n) => !names.includes(n)))
    findings.push(finding('baseline-invalid', '/baseline', 'the baseline must name distinct selected checks'));
  return findings;
}

/** A member of an outcome as a finding names it: its JSON value, or "absent". */
const shown = (outcome, name) => `${name} ${Object.hasOwn(outcome, name) ? JSON.stringify(outcome[name]) : 'absent'}`;

/**
 * The members of a passed outcome that differ from the exact spellings the
 * writer emits, integer `status` 0, `signal` `null` and no `error` member.
 */
function mismatchesOfPassed(outcome) {
  return [
    ...(outcome.status === 0 ? [] : [shown(outcome, 'status')]),
    ...(outcome.signal === null ? [] : [shown(outcome, 'signal')]),
    ...(Object.hasOwn(outcome, 'error') ? [shown(outcome, 'error')] : []),
  ];
}

/** The members of a skipped or blocked outcome that are not present as `null`. */
function mismatchesOfNotRun(outcome) {
  return [
    ...(outcome.status === null ? [] : [shown(outcome, 'status')]),
    ...(outcome.signal === null ? [] : [shown(outcome, 'signal')]),
  ];
}

/**
 * Every way an outcome contradicts itself or its selected check, each
 * decided independently, in a fixed order. An unknown outcome kind leaves
 * only the checks that do not depend on the kind: the advisory flag and the
 * duration.
 */
function outcomeContradictions(outcome, check) {
  const problems = [];
  if (!OUTCOMES.has(outcome.outcome)) problems.push(`unknown outcome ${JSON.stringify(outcome.outcome)}`);
  if (outcome.advisory !== check.advisory) problems.push('advisory differs from the selected check');
  const passedMismatches = outcome.outcome === 'passed' ? mismatchesOfPassed(outcome) : [];
  if (passedMismatches.length)
    problems.push(
      `a passed check must have status 0, signal null and no error member; found ${passedMismatches.join(', ')}`,
    );
  // A failure is explained only by what the runner records for one: an
  // integer exit status other than 0, a signal name or an error message.
  if (
    outcome.outcome === 'failed' &&
    !(Number.isInteger(outcome.status) && outcome.status !== 0) &&
    !nonemptyString(outcome.signal) &&
    !nonemptyString(outcome.error)
  )
    problems.push('a failed check needs a nonzero status, a signal or an error');
  if (!Number.isFinite(outcome.durationMs) || outcome.durationMs < 0)
    problems.push('durationMs must be a finite number of milliseconds, zero or more');
  if (outcome.outcome === 'blocked' || outcome.outcome === 'skipped') {
    const notRunMismatches = mismatchesOfNotRun(outcome);
    if (notRunMismatches.length)
      problems.push(
        `a ${outcome.outcome} check must have status null and signal null; found ${notRunMismatches.join(', ')}`,
      );
    // The runner records a skip only with the absent signals it names, and a
    // block only with its failed prerequisite; an unexplained one is a failure.
    if (!nonemptyString(outcome.rationale)) problems.push(`a ${outcome.outcome} check must state its rationale`);
  }
  return problems;
}

function outcomeFindings(record, names) {
  if (!Array.isArray(record.outcomes) || !record.outcomes.every(isObject))
    return { findings: [finding('outcome-shape', '/outcomes', 'outcomes must be a list of objects')], failing: null };
  if (!names) return { findings: [], failing: null };
  const findings = [];
  const seen = [];
  let failing = false;
  record.outcomes.forEach((outcome, index) => {
    const pointer = `/outcomes/${index}`;
    if (!names.includes(outcome.name)) {
      findings.push(finding('outcome-unselected', pointer, `${JSON.stringify(outcome.name)} was not selected`));
      return;
    }
    if (seen.includes(outcome.name)) {
      findings.push(finding('outcome-duplicate', pointer, `${outcome.name} has more than one outcome`));
      return;
    }
    seen.push(outcome.name);
    for (const problem of outcomeContradictions(outcome, record.selection[names.indexOf(outcome.name)]))
      findings.push(finding('outcome-invalid', pointer, `${outcome.name}: ${problem}`));
    if (!outcome.advisory && (outcome.outcome === 'failed' || outcome.outcome === 'blocked')) failing = true;
  });
  for (const name of names)
    if (!seen.includes(name)) findings.push(finding('outcome-missing', '/outcomes', `${name} has no outcome`));
  const expectedOrder = names.filter((name) => seen.includes(name));
  if (seen.some((name, index) => name !== expectedOrder[index]))
    findings.push(finding('outcome-order', '/outcomes', 'outcomes are not in selection order'));
  return { findings, failing };
}

function resultFindings(record, failing) {
  const findings = [];
  if (record.treeStable === true) {
    const after = record.after;
    if (!isObject(after) || after.head !== record.head || after.tree !== record.indexTree)
      findings.push(
        finding('after-mismatch', '/after', 'a stable candidate must be observed unchanged after the checks'),
      );
  }
  if (record.result === 'pass' && record.treeStable !== true) {
    findings.push(
      finding('tree-unstable', '/treeStable', 'a passing capture needs a candidate stable across the checks'),
    );
  } else if (failing !== null && RESULTS.has(record.result) && typeof record.treeStable === 'boolean') {
    const derived = record.treeStable ? (failing ? 'fail' : 'pass') : 'invalid';
    if (derived !== record.result)
      findings.push(finding('result-mismatch', '/result', `the outcomes give ${derived}, not ${record.result}`));
  }
  return findings;
}

function artifactEntryFindings(record) {
  if (!Array.isArray(record.artifacts)) return [finding('artifact-shape', '/artifacts', 'artifacts must be a list')];
  const findings = [];
  const seen = new Set();
  record.artifacts.forEach((entry, index) => {
    const pointer = `/artifacts/${index}`;
    if (
      !isObject(entry) ||
      typeof entry.path !== 'string' ||
      typeof entry.sha256 !== 'string' ||
      !DIGEST.test(entry.sha256)
    ) {
      findings.push(finding('artifact-shape', pointer, 'an artifact needs a path and a sha256:<hex> digest'));
      return;
    }
    const segments = entry.path.split('/');
    if (
      entry.path === RECORD_FILE ||
      entry.path.includes('\\') ||
      /^[A-Za-z]:/u.test(entry.path) ||
      segments.some((segment) => segment === '' || segment === '.' || segment === '..')
    )
      findings.push(
        finding('artifact-path', pointer, `${JSON.stringify(entry.path)} is not a safe record-relative path`),
      );
    if (seen.has(entry.path)) findings.push(finding('artifact-duplicate', pointer, `${entry.path} is listed twice`));
    seen.add(entry.path);
  });
  return findings;
}

/**
 * Every independent conformance defect of `record`, as { findings, examined }.
 * An unsupported envelope stops the examination (`examined: false`), since its
 * fields have unknown meaning.
 */
export function recordFindings(record) {
  const envelope = envelopeFindings(record);
  if (envelope.length) return { findings: envelope, examined: false };
  const names = selectedNames(record.selection);
  const outcomes = outcomeFindings(record, names);
  const findings = [
    ...fieldFindings(record),
    ...selectionFindings(record, names),
    ...outcomes.findings,
    ...resultFindings(record, outcomes.failing),
    ...artifactEntryFindings(record),
  ];
  return { findings, examined: true };
}
