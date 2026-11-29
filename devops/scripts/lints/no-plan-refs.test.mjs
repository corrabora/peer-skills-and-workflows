// no-plan-refs-lint:allow fixtures must contain the plan vocabulary and annotations being checked
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectPlanRefs, noPlanRefFindings } from './no-plan-refs.mjs';

const plan = (line = 1) => ({ code: 'plan-reference', line });
const phase = (line = 1) => ({ code: 'phase-reference', line });

for (const { label, text, options, expected } of [
  { label: 'numbered plans', text: '// introduced by Plan 005', expected: [plan()] },
  { label: 'hyphenated plan families', text: '// spot-plan-07 introduced this', expected: [plan()] },
  { label: 'numbered debt records', text: '// Tech-Debt 002', expected: [plan()] },
  { label: 'compact plan initialisms', text: '// FP08', expected: [plan()] },
  { label: 'spaced plan initialisms', text: '// SP 24', expected: [plan()] },
  { label: 'standards numbers are not two-digit plan initialisms', text: '// NIST SP800', expected: [] },
  { label: 'located phase references', text: '// first pass\n// Phase 3 begins', expected: [phase(2)] },
  { label: 'wrapped references start on the earlier line', text: '// Plan\n005', expected: [plan()] },
  {
    label: 'numbered plan-tree paths',
    text: '// docs/plans/005-feature/01-delivery.md',
    expected: [plan()],
  },
  {
    label: 'domain phases require a rationale',
    text: '// domain-phase: protocol handshake stage\n// Phase 2',
    expected: [],
  },
  {
    label: 'domain annotations do not authorize plan references',
    text: '// domain-phase: protocol handshake stage\n// Plan 005',
    expected: [plan(2)],
  },
  { label: 'bare domain markers do not excuse phases', text: '// domain-phase:   \n// Phase 2', expected: [phase(2)] },
  {
    label: 'deliberate plan literals may be annotated on the preceding line',
    text: '// plan-ref: this fixture must reproduce a plan identifier\n// Plan 005',
    expected: [],
  },
  {
    label: 'deliberate plan literals may be annotated on their own line',
    text: '// Plan 005; plan-ref: this fixture reproduces an identifier',
    expected: [],
  },
  { label: 'bare plan markers grant nothing', text: '// plan-ref:   \n// Plan 005', expected: [plan(2)] },
  {
    label: 'reasoned whole-file allowances cover rule fixtures',
    text: '// no-plan-refs-lint:allow examples define the checked vocabulary\n// Plan 005\n// Phase 3',
    expected: [],
  },
  {
    label: 'whole-file markers after the first forty lines grant nothing',
    text: `${'\n'.repeat(40)}// no-plan-refs-lint:allow too late\n// Plan 005`,
    expected: [plan(42)],
  },
  {
    label: 'consumer vocabulary can add plan-family words',
    text: '// initiative 12',
    options: { planWords: ['initiative'] },
    expected: [plan()],
  },
  {
    label: 'consumer vocabulary can add numbered plan roots',
    text: '// proposals/012-feature/01-delivery.md',
    options: { planRoots: ['proposals'] },
    expected: [plan()],
  },
  {
    label: 'independent references are reported together',
    text: '// Plan 005\n// Phase 2\n// docs/plans/006-feature/01-delivery.md',
    expected: [plan(1), phase(2), plan(3)],
  },
  {
    label: 'independent references on one line are both visible',
    text: '// Plan 005 and Phase 2',
    expected: [plan(1), phase(1)],
  },
]) {
  test(`plan-reference detection: ${label}`, () => {
    const file = 'tools/example.mjs';
    const findings = noPlanRefFindings(text, file, options);
    assert.deepEqual(
      findings.map(({ code, line }) => ({ code, line })),
      expected,
    );
    for (const finding of findings) {
      assert.equal(finding.path, file);
      assert.ok(typeof finding.message === 'string' && finding.message.length > 0);
    }
  });
}

test('the collector reads code-tier files, including tests, and leaves provenance homes and prose unread', () => {
  const sources = {
    'tools/feature.mjs': '// introduced by Plan 005',
    'tools/test/feature.test.mjs': '// covers Phase 2',
    '.github/workflows/gate.yml': '# runs the phase-3 gate',
    '.githooks/commit-msg': '// SP 24 hook',
    'package.json': '{"name": "plan-free"}',
    'docs/plans/005-feature/PLAN.md': 'Plan 005',
    'docs/tools/generator.mjs': '// Plan 005 provenance lives in docs',
    'README.md': 'Plan 005 prose',
    'skills/peer/SKILL.md': 'Phase 2 prose',
    'tools/IMPLEMENTATION-LOG.md': 'Plan 005',
  };
  const read = [];
  const outcome = collectPlanRefs({
    files: Object.keys(sources),
    read: (file) => {
      read.push(file);
      return sources[file];
    },
  });
  assert.equal(outcome.lint, 'no-plan-refs-lint');
  assert.equal(outcome.skipped, null);
  assert.deepEqual(read.sort(), [
    '.githooks/commit-msg',
    '.github/workflows/gate.yml',
    'package.json',
    'tools/feature.mjs',
    'tools/test/feature.test.mjs',
  ]);
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })).sort((a, b) => a.path.localeCompare(b.path)),
    [
      { code: 'plan-reference', path: '.githooks/commit-msg' },
      { code: 'phase-reference', path: '.github/workflows/gate.yml' },
      { code: 'plan-reference', path: 'tools/feature.mjs' },
      { code: 'phase-reference', path: 'tools/test/feature.test.mjs' },
    ],
  );
  assert.ok(outcome.notes.some((note) => note.includes('docs/') && /provenance/u.test(note)));
  assert.match(outcome.summary, /5 code-tier file/u);
});

test('the collector echoes reasoned file allowances and rejects reasonless ones without exempting', () => {
  const outcome = collectPlanRefs({
    files: ['tools/fixture.mjs', 'tools/bare.mjs'],
    read: (file) =>
      file === 'tools/fixture.mjs'
        ? '// no-plan-refs-lint:allow fixtures carry the vocabulary this rule detects\n// Plan 005'
        : '// no-plan-refs-lint:allow\n// Plan 005',
  });
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })).sort((a, b) => a.code.localeCompare(b.code)),
    [
      { code: 'allowance-reason-missing', path: 'tools/bare.mjs' },
      { code: 'plan-reference', path: 'tools/bare.mjs' },
    ],
  );
  assert.ok(outcome.notes.some((note) => note.includes('tools/fixture.mjs') && note.includes('vocabulary')));
});

test('the collector passes repository plan vocabulary through and continues past unreadable files', () => {
  const outcome = collectPlanRefs({
    files: ['tools/locked.mjs', 'tools/proposal.mjs'],
    planWords: ['initiative'],
    read: (file) => {
      if (file === 'tools/locked.mjs') throw new Error('permission denied');
      return '// initiative 12';
    },
  });
  assert.deepEqual(
    outcome.findings.map(({ code, path }) => ({ code, path })),
    [
      { code: 'file-read-error', path: 'tools/locked.mjs' },
      { code: 'plan-reference', path: 'tools/proposal.mjs' },
    ],
  );
});

test('the collector reports an auditable skip when no code-tier file lies outside provenance homes', () => {
  const outcome = collectPlanRefs({ files: ['docs/plans/005-x/PLAN.md', 'README.md'], read: () => assert.fail() });
  assert.deepEqual(outcome.findings, []);
  assert.match(outcome.skipped ?? '', /code-tier/u);
});
