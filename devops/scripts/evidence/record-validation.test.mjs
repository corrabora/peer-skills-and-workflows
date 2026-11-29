import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { captureEvidence } from './capture.mjs';
import { validateEvidence } from './validate.mjs';
import { repository } from './test-support.mjs';

const faults = [
  ['non-object', 'record-shape', () => null],
  ['format', 'record-format', (r) => ({ ...r, schema: 'unknown' })],
  ['version', 'record-version', (r) => ({ ...r, version: 999 })],
  ['unknown-field', 'record-field', (r) => ({ ...r, unrecognized: true })],
  ['outcome-shape', 'outcome-shape', (r) => ({ ...r, outcomes: null })],
  [
    'negative-duration',
    'outcome-invalid',
    (r) => ({ ...r, outcomes: [{ ...r.outcomes[0], durationMs: -1 }, r.outcomes[1]] }),
  ],
  [
    'non-numeric-duration',
    'outcome-invalid',
    (r) => ({ ...r, outcomes: [{ ...r.outcomes[0], durationMs: 'unknown' }, r.outcomes[1]] }),
  ],
  [
    'missing-duration',
    'outcome-invalid',
    (r) => {
      delete r.outcomes[0].durationMs;
      return r;
    },
  ],
  ...['skipped', 'blocked'].map((outcome) => [
    `${outcome}-without-rationale`,
    'outcome-invalid',
    (r) => {
      r.outcomes[0] = { ...r.outcomes[0], outcome, status: null, signal: null, durationMs: 0 };
      if (outcome === 'blocked') r.result = 'fail';
      return r;
    },
  ]),
  // A check that did not run has `status` and `signal` both present as
  // `null`; an exit status or a signal contradicts it, even with a stated
  // rationale, and so does an absent member. The finding names each member
  // that differs.
  ...[
    ['skipped', 'with-exit-status', { status: 0, signal: null }, 'status 0'],
    ['blocked', 'with-only-a-signal', { status: null, signal: 'SIGTERM' }, 'signal "SIGTERM"'],
    ['skipped', 'with-absent-status', { signal: null }, 'status absent'],
    ['blocked', 'with-absent-signal', { status: null }, 'signal absent'],
  ].map(([outcome, what, ending, found]) => [
    `${outcome}-${what}`,
    'outcome-invalid',
    (r) => {
      const ended = { ...r.outcomes[0], outcome, durationMs: 0, rationale: 'stated rationale' };
      delete ended.status;
      delete ended.signal;
      r.outcomes[0] = { ...ended, ...ending };
      if (outcome === 'blocked') r.result = 'fail';
      return r;
    },
    new RegExp(`: a ${outcome} check must have status null and signal null; found ${found}$`, 'u'),
  ]),
  // A rationale is nonempty text: one with only whitespace states nothing.
  ...['skipped', 'blocked'].map((outcome) => [
    `${outcome}-with-blank-rationale`,
    'outcome-invalid',
    (r) => {
      r.outcomes[0] = { ...r.outcomes[0], outcome, status: null, signal: null, durationMs: 0, rationale: ' \t' };
      if (outcome === 'blocked') r.result = 'fail';
      return r;
    },
    new RegExp(`: a ${outcome} check must state its rationale$`, 'u'),
  ]),
  ['missing-outcome', 'outcome-missing', (r) => ({ ...r, outcomes: r.outcomes.slice(1) })],
  ['duplicate-outcome', 'outcome-duplicate', (r) => ({ ...r, outcomes: [...r.outcomes, r.outcomes[0]] })],
  [
    'unselected-outcome',
    'outcome-unselected',
    (r) => ({ ...r, outcomes: [...r.outcomes, { ...r.outcomes[0], name: 'unselected' }] }),
  ],
  ['outcome-order', 'outcome-order', (r) => ({ ...r, outcomes: r.outcomes.toReversed() })],
  [
    'contradictory-outcome',
    'outcome-invalid',
    (r) => ({ ...r, outcomes: [{ ...r.outcomes[0], status: 1 }, r.outcomes[1]] }),
    /: a passed check must have status 0, signal null and no error member; found status 1$/u,
  ],
  // A passed check has the exact spellings the writer emits: integer status 0,
  // `signal` `null` and no `error` member. An absent `signal` or an `error`
  // of `null` is refused, and the finding names the field that differs.
  [
    'passed-with-absent-signal',
    'outcome-invalid',
    (r) => {
      delete r.outcomes[0].signal;
      return r;
    },
    /: a passed check must have status 0, signal null and no error member; found signal absent$/u,
  ],
  [
    'passed-with-null-error',
    'outcome-invalid',
    (r) => ({ ...r, outcomes: [{ ...r.outcomes[0], error: null }, r.outcomes[1]] }),
    /: a passed check must have status 0, signal null and no error member; found error null$/u,
  ],
  // A failed check has an integer status other than 0, a string signal with a
  // non-whitespace character or a string error with one; any other claim of
  // failure says nothing about how the check ended, whether the field is
  // absent, `false`, empty, blank or `null`.
  ...[
    ['no-status-signal-or-error', { status: null, signal: null }],
    ['non-integer-status', { status: 1.5, signal: null }],
    ['absent-signal', { status: null }],
    ['false-signal', { status: null, signal: false }],
    ['empty-signal', { status: null, signal: '' }],
    ['whitespace-signal', { status: null, signal: ' \t' }],
    ['null-error', { status: null, signal: null, error: null }],
    ['false-error', { status: null, signal: null, error: false }],
    ['empty-error', { status: null, signal: null, error: '' }],
    ['whitespace-error', { status: null, signal: null, error: ' \n' }],
  ].map(([what, explanation]) => [
    `failed-with-${what}`,
    'outcome-invalid',
    (r) => {
      const failed = { ...r.outcomes[0], outcome: 'failed' };
      delete failed.signal;
      delete failed.error;
      return { ...r, result: 'fail', outcomes: [{ ...failed, ...explanation }, r.outcomes[1]] };
    },
  ]),
  [
    'failed-required-check',
    'result-mismatch',
    (r) => ({ ...r, outcomes: [{ ...r.outcomes[0], outcome: 'failed', status: 1 }, r.outcomes[1]] }),
  ],
  ['unstable-pass', 'tree-unstable', (r) => ({ ...r, treeStable: false })],
  ['after-mismatch', 'after-mismatch', (r) => ({ ...r, after: { ...r.after, tree: '0'.repeat(r.indexTree.length) } })],
  ['selection-shape', 'selection-shape', (r) => ({ ...r, selection: null })],
  ['artifact-list-shape', 'artifact-shape', (r) => ({ ...r, artifacts: null })],
  ['artifact-entry-shape', 'artifact-shape', (r) => ({ ...r, artifacts: [...r.artifacts, { path: 'extra.log' }] })],
  ['selection-digest', 'selection-digest', (r) => ({ ...r, selectionDigest: `sha256:${'0'.repeat(64)}` })],
  ['baseline', 'baseline-invalid', (r) => ({ ...r, baseline: ['not-selected'] })],
  ['duplicate-artifact', 'artifact-duplicate', (r) => ({ ...r, artifacts: [...r.artifacts, r.artifacts[0]] })],
  [
    'unsafe-artifact-path',
    'artifact-path',
    (r) => ({ ...r, artifacts: [...r.artifacts, { path: '../outside', sha256: `sha256:${'0'.repeat(64)}` }] }),
  ],
];

test('record validation rejects malformed and contradictory proof claims with stable diagnostics', async (t) => {
  const fixture = repository(t);
  fixture.write('tracked.txt', 'committed\n');
  fixture.git(['add', '-A']);
  fixture.git(['commit', '-q', '-m', 'initial']);
  const { directory, record } = captureEvidence({
    root: fixture.root,
    registry: ['first', 'second'].map((name) => ({
      name,
      command: process.execPath,
      args: ['-e', `console.log(${JSON.stringify(name)})`],
      cwd: fixture.root,
    })),
    out: path.join(fixture.outer, 'captures'),
    env: fixture.env,
  });
  const expected = { head: record.head, tree: record.indexTree };
  assert.equal(validateEvidence(directory, expected).ok, true, 'fixture starts as valid proof');
  for (const [name, code, change, message] of faults) {
    await t.test(name, () => {
      const copy = path.join(fixture.outer, name);
      fs.cpSync(directory, copy, { recursive: true });
      fs.writeFileSync(path.join(copy, 'record.json'), JSON.stringify(change(structuredClone(record))));
      let result;
      assert.doesNotThrow(() => {
        result = validateEvidence(copy, expected);
      }, 'a malformed record reports findings instead of crashing');
      assert.equal(result.ok, false, `${name} cannot be accepted as proof`);
      assert.ok(
        result.findings.some(
          (finding) => finding.code === code && (message === undefined || message.test(finding.message)),
        ),
        JSON.stringify(result.findings),
      );
      assert.ok(result.findings.every((finding) => typeof finding.path === 'string' && finding.path.length > 0));
    });
  }
  await t.test('independent defects in one passed outcome', () => {
    const copy = path.join(fixture.outer, 'combined-outcome');
    fs.cpSync(directory, copy, { recursive: true });
    const [first, second] = record.outcomes;
    fs.writeFileSync(
      path.join(copy, 'record.json'),
      JSON.stringify({
        ...record,
        outcomes: [{ ...first, advisory: !first.advisory, status: 17, durationMs: -1 }, second],
      }),
    );
    const result = validateEvidence(copy, expected);
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.findings.map(({ code, pointer, message }) => [code, pointer, message]),
      [
        ['outcome-invalid', '/outcomes/0', 'first: advisory differs from the selected check'],
        [
          'outcome-invalid',
          '/outcomes/0',
          'first: a passed check must have status 0, signal null and no error member; found status 17',
        ],
        ['outcome-invalid', '/outcomes/0', 'first: durationMs must be a finite number of milliseconds, zero or more'],
      ],
    );
  });
  await t.test('independent-defects-together', () => {
    const copy = path.join(fixture.outer, 'combined');
    fs.cpSync(directory, copy, { recursive: true });
    fs.writeFileSync(
      path.join(copy, 'record.json'),
      JSON.stringify({
        ...record,
        unrecognized: true,
        outcomes: record.outcomes.slice(1),
        treeStable: false,
        selectionDigest: `sha256:${'0'.repeat(64)}`,
      }),
    );
    const result = validateEvidence(copy, expected);
    for (const code of ['record-field', 'outcome-missing', 'tree-unstable', 'selection-digest'])
      assert.ok(
        result.findings.some((finding) => finding.code === code),
        JSON.stringify(result.findings),
      );
    assert.equal(result.ok, false);
  });
});
