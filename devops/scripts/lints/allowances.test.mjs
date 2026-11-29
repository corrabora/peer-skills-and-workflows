import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ALLOWANCE_HEADER_LINES,
  ALLOWANCE_REASON_MISSING,
  applyAllowlist,
  applyFileAllowance,
  fileAllowance,
  readAllowlist,
} from './allowances.mjs';

const configPath = 'devops/scripts/holding-pen-lint-allowlist.json';
const allowCodes = ['holding-pen-concerns', 'holding-pen-container'];
const entry = (file) => ({ file, reason: 'mirrors an external schema with no syntactic cohesion trace' });
const finding = (path, code = 'holding-pen-concerns') => ({ code, path, line: 1, message: 'a defect' });
const candidate = (findings = [], skipped = null) => ({
  lint: 'holding-pen-lint',
  findings,
  notes: [],
  skipped,
  summary: 'examined scope',
});
const apply = (outcome, allow, options = {}) =>
  applyAllowlist(outcome, { allow, allowCodes, configPath, complete: true, ...options });

test('an absent allowlist means no exceptions', () => {
  assert.deepEqual(readAllowlist(null, configPath), { allow: [], findings: [], complete: true });
});

test('an omitted allow member means no exceptions, while an explicit null is an invalid value', () => {
  assert.deepEqual(readAllowlist('{}', configPath), { allow: [], findings: [], complete: true });
  const result = readAllowlist('{"allow":null}', configPath);
  assert.deepEqual(result.allow, []);
  assert.deepEqual(
    result.findings.map(({ code, path, line, pointer }) => ({ code, path, line, pointer })),
    [{ code: 'config-invalid-value', path: configPath, line: 1, pointer: '/allow' }],
  );
});

test('an unparseable allowlist reports its prerequisite stop and cannot look like an empty valid file', () => {
  const result = readAllowlist('{', configPath);
  assert.equal(result.complete, false);
  assert.deepEqual(
    result.findings.map(({ code, path, pointer }) => ({ code, path, pointer })),
    [{ code: 'allowlist-parse-error', path: configPath, pointer: '' }],
  );
  assert.match(result.findings[0].message, /not validated|stopped|could not/u);
});

test('allowlist validation reports all independent field defects with stable addresses', () => {
  const result = readAllowlist(
    JSON.stringify({
      allow: [
        { file: 'tools/a.mjs', reason: '' },
        { file: '../outside.mjs', reason: 'not local' },
        { file: 'tools/b.mjs', reason: 'a reason', extra: true },
      ],
      unknown: true,
    }),
    configPath,
  );
  assert.equal(result.complete, true);
  assert.deepEqual(
    result.findings
      .map(({ code, path, pointer }) => ({ code, path, pointer }))
      .sort((a, b) => a.pointer.localeCompare(b.pointer)),
    [
      { code: 'allowlist-reason-missing', path: configPath, pointer: '/allow/0/reason' },
      { code: 'allowlist-file-invalid', path: configPath, pointer: '/allow/1/file' },
      { code: 'config-unknown-key', path: configPath, pointer: '/allow/2/extra' },
      { code: 'config-unknown-key', path: configPath, pointer: '/unknown' },
    ],
  );
});

test('a valid allowlist retains exact repository files and normalized reasons', () => {
  const result = readAllowlist(
    JSON.stringify({ allow: [{ file: 'tools/wire.mjs', reason: '  mirrors an external schema  ' }] }),
    configPath,
  );
  assert.deepEqual(result, {
    allow: [{ file: 'tools/wire.mjs', reason: 'mirrors an external schema' }],
    findings: [],
    complete: true,
  });
});

test('an exception suppresses eligible findings at its exact file and echoes the reason', () => {
  const outcome = apply(candidate([finding('tools/wire.mjs'), finding('tools/other.mjs')]), [entry('tools/wire.mjs')]);
  assert.deepEqual(outcome.findings, [finding('tools/other.mjs')]);
  assert.ok(outcome.notes.some((note) => note.includes('tools/wire.mjs') && note.includes('external schema')));
});

test('all unconsumed exception rows fail as stale after the actual traversal', () => {
  const outcome = apply(candidate(), [entry('tools/old.mjs'), entry('tools/removed.mjs')]);
  assert.deepEqual(
    outcome.findings.map(({ code, path, pointer, line }) => ({ code, path, pointer, line })),
    [
      { code: 'allowlist-stale', path: configPath, pointer: '/allow/0', line: 1 },
      { code: 'allowlist-stale', path: configPath, pointer: '/allow/1', line: 1 },
    ],
  );
});

test('an exception cannot suppress a parser failure or another infrastructure defect', () => {
  const parse = finding('tools/wire.mjs', 'javascript-parse-error');
  const read = finding('tools/other.mjs', 'file-read-error');
  const outcome = apply(candidate([parse, read]), [entry('tools/wire.mjs'), entry('tools/other.mjs')], {
    complete: false,
  });
  assert.deepEqual(outcome.findings, [parse, read]);
  assert.ok(outcome.notes.some((note) => /staleness.*not|incomplete/u.test(note)));
});

test('a skipped lint cannot conclude that any exception row is stale', () => {
  const outcome = apply(candidate([], 'no authored JavaScript outside test trees'), [entry('tools/old.mjs')]);
  assert.deepEqual(outcome.findings, []);
  assert.ok(outcome.notes.some((note) => /staleness.*not|skipped/u.test(note)));
});

test('an incomplete traversal does not pre-authorize future findings by declaring unused rows consumed', () => {
  const allow = [entry('tools/old.mjs')];
  assert.deepEqual(apply(candidate(), allow, { complete: false }).findings, []);
  assert.deepEqual(
    apply(candidate(), allow).findings.map(({ code }) => code),
    ['allowlist-stale'],
  );
});

test('the permissive whole-file matcher reads exactly the shared header window', () => {
  const marker = '# holding-pen-lint:allow reason';
  const inside = `${'\n'.repeat(ALLOWANCE_HEADER_LINES - 1)}${marker}`;
  assert.deepEqual(fileAllowance(inside, 'holding-pen-lint'), { line: ALLOWANCE_HEADER_LINES, reason: 'reason' });
  const outside = `${'\n'.repeat(ALLOWANCE_HEADER_LINES)}${marker}`;
  assert.equal(fileAllowance(outside, 'holding-pen-lint'), null);
});

test('the allowance code keeps its published spelling', () => {
  assert.equal(ALLOWANCE_REASON_MISSING, 'allowance-reason-missing');
});

// Every collector that honors a whole-file allowance takes the same step: a
// reason exempts the file and is echoed, a missing reason is a finding while
// the file is still examined, and no allowance leaves it to be examined.
test('the whole-file allowance step exempts a file with a reason, reports one without, and leaves an unmarked file to be examined', () => {
  const outcome = () => ({ notes: [], findings: [] });
  const exempt = outcome();
  assert.equal(applyFileAllowance({ line: 2, reason: 'fixture vocabulary' }, 'a.mjs', exempt), true);
  assert.deepEqual(exempt, { notes: ['a.mjs exempted (fixture vocabulary)'], findings: [] });
  const missing = outcome();
  assert.equal(applyFileAllowance({ line: 3, reason: '' }, 'b.mjs', missing), false);
  assert.deepEqual(missing, {
    notes: [],
    findings: [
      {
        code: ALLOWANCE_REASON_MISSING,
        path: 'b.mjs',
        line: 3,
        message: 'A whole-file allowance needs a nonempty reason; the source is still examined.',
      },
    ],
  });
  const none = outcome();
  assert.equal(applyFileAllowance(null, 'c.mjs', none), false);
  assert.deepEqual(none, { notes: [], findings: [] });
});
