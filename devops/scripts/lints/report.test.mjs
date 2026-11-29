// no-plan-refs-lint:allow report fixtures reproduce plan-reference diagnostics verbatim
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportOutcome } from './report.mjs';

const base = {
  lint: 'no-plan-refs-lint',
  findings: [],
  notes: [],
  skipped: null,
  summary: '12 code-tier file(s) scanned',
};
function render(outcome) {
  const lines = [];
  const status = reportOutcome(outcome, { log: (line) => lines.push(line) });
  return { status, lines };
}

test('a clean run reports its summary and succeeds', () => {
  const { status, lines } = render(base);
  assert.equal(status, 0);
  assert.deepEqual(lines, ['no-plan-refs-lint: 12 code-tier file(s) scanned; no findings']);
});

test('every finding is one addressable line with path, line and code, and the run fails', () => {
  const { status, lines } = render({
    ...base,
    findings: [
      { code: 'plan-reference', path: 'tools/a.mjs', line: 3, message: '`Plan 005` names a plan' },
      {
        code: 'exclusion-stale',
        path: 'devops/scripts/no-plan-refs-lint.json',
        line: 1,
        pointer: '/exclude/0',
        message: 'stale',
      },
    ],
  });
  assert.equal(status, 1);
  assert.deepEqual(lines, [
    'tools/a.mjs:3: [plan-reference] `Plan 005` names a plan',
    'devops/scripts/no-plan-refs-lint.json:1#/exclude/0: [exclusion-stale] stale',
    'no-plan-refs-lint: 12 code-tier file(s) scanned; 2 finding(s)',
  ]);
});

test('notes are visible on every run and precede the findings and summary', () => {
  const { status, lines } = render({ ...base, notes: ['docs/ not searched: it is a home for plan provenance'] });
  assert.equal(status, 0);
  assert.deepEqual(lines, [
    'no-plan-refs-lint: note: docs/ not searched: it is a home for plan provenance',
    'no-plan-refs-lint: 12 code-tier file(s) scanned; no findings',
  ]);
});

test('a skip states its rationale and does not fail', () => {
  const { status, lines } = render({ ...base, summary: '', skipped: 'no transcript tree is declared' });
  assert.equal(status, 0);
  assert.deepEqual(lines, ['no-plan-refs-lint: skipped; no transcript tree is declared']);
});

// The protocol is one finding or note per line, so a line break in any
// reported text is shown as its escape rather than starting a new line.
test('a line break in a finding message, path or pointer, or in a note, is logged escaped on its one line', () => {
  const { status, lines } = render({
    ...base,
    notes: ['first\r\nsecond'],
    findings: [
      { code: 'plan-reference', path: 'tools/a\r\nb.mjs', line: 3, pointer: '/a\r\nb', message: 'one\r\ntwo' },
    ],
  });
  assert.equal(status, 1);
  assert.deepEqual(lines, [
    'no-plan-refs-lint: note: first\\r\\nsecond',
    'tools/a\\r\\nb.mjs:3#/a\\r\\nb: [plan-reference] one\\r\\ntwo',
    'no-plan-refs-lint: 12 code-tier file(s) scanned; 1 finding(s)',
  ]);
  assert.ok(
    lines.every((line) => !/[\r\n]/u.test(line)),
    'no logged entry holds a raw line break',
  );
});

// Lint output follows the display rule of every diagnostic that shows stored
// text: a control character or a line or paragraph separator from repository
// content is shown as its escape, so it can neither split a line nor reach
// the terminal as a control sequence.
test('an escape, a tab and a line separator in a note or a finding message are logged escaped', () => {
  const { status, lines } = render({
    ...base,
    notes: ['a\u001b[31mb\tc\u2028d'],
    findings: [{ code: 'plan-reference', path: 'tools/a.mjs', line: 3, message: 'one\u001b[0m\ttwo\u2028three' }],
  });
  assert.equal(status, 1);
  assert.deepEqual(lines, [
    'no-plan-refs-lint: note: a\\u001b[31mb\\tc\\u2028d',
    'tools/a.mjs:3: [plan-reference] one\\u001b[0m\\ttwo\\u2028three',
    'no-plan-refs-lint: 12 code-tier file(s) scanned; 1 finding(s)',
  ]);
});

// Every displayed field shows unsafe content as its escape, whichever field
// carries it. A skip replaces the summary line, so its rationale has a render
// of its own.
test('an escape, a tab and a line separator in any displayed field are logged escaped', () => {
  const unsafe = 'a\u001bb\tc\u2028d';
  const shown = 'a\\u001bb\\tc\\u2028d';
  const finding = { code: 'plan-reference', path: 'tools/a.mjs', line: 3, message: 'm' };
  const summary = 'no-plan-refs-lint: 12 code-tier file(s) scanned; 1 finding(s)';
  for (const { field, outcome, status, lines } of [
    {
      field: "the lint's name",
      outcome: { lint: `lint ${unsafe}` },
      status: 0,
      lines: [`lint ${shown}: 12 code-tier file(s) scanned; no findings`],
    },
    {
      field: 'a note',
      outcome: { notes: [unsafe] },
      status: 0,
      lines: [`no-plan-refs-lint: note: ${shown}`, 'no-plan-refs-lint: 12 code-tier file(s) scanned; no findings'],
    },
    {
      field: "a finding's path",
      outcome: { findings: [{ ...finding, path: unsafe }] },
      status: 1,
      lines: [`${shown}:3: [plan-reference] m`, summary],
    },
    {
      field: "a finding's pointer",
      outcome: { findings: [{ ...finding, pointer: `/${unsafe}` }] },
      status: 1,
      lines: [`tools/a.mjs:3#/${shown}: [plan-reference] m`, summary],
    },
    {
      field: "a finding's code",
      outcome: { findings: [{ ...finding, code: unsafe }] },
      status: 1,
      lines: [`tools/a.mjs:3: [${shown}] m`, summary],
    },
    {
      field: "a finding's message",
      outcome: { findings: [{ ...finding, message: unsafe }] },
      status: 1,
      lines: [`tools/a.mjs:3: [plan-reference] ${shown}`, summary],
    },
    {
      field: 'the summary',
      outcome: { summary: unsafe },
      status: 0,
      lines: [`no-plan-refs-lint: ${shown}; no findings`],
    },
    {
      field: "a skip's rationale",
      outcome: { skipped: unsafe },
      status: 0,
      lines: [`no-plan-refs-lint: skipped; ${shown}`],
    },
  ]) {
    const rendered = render({ ...base, ...outcome });
    assert.deepEqual(rendered, { status, lines }, field);
  }
});

test('a finding that breaks the protocol is itself reported and fails the run', () => {
  const { status, lines } = render({
    ...base,
    findings: [
      { path: 'tools/a.mjs', line: 0, message: 'no code' },
      { code: 'plan-reference', message: 'no path' },
    ],
  });
  assert.equal(status, 1);
  assert.equal(lines.filter((line) => line.includes('[report-protocol-error]')).length, 2);
});

test('an outcome without a lint name or findings list is a protocol error, not a clean pass', () => {
  for (const outcome of [{}, { lint: 'x', findings: 'none' }, null]) {
    const { status, lines } = render(outcome);
    assert.equal(status, 1, JSON.stringify(outcome));
    assert.ok(
      lines.some((line) => line.includes('[report-protocol-error]')),
      lines.join('\n'),
    );
  }
});
