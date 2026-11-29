import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLintConfig } from './config.mjs';

const file = (lint) => `devops/scripts/${lint}.json`;
const located = (findings) => findings.map(({ code, path, pointer }) => ({ code, path, pointer }));

test('an absent configuration file means defaults and no exclusions', () => {
  const { config, findings, complete } = readLintConfig('no-external-refs-lint', null, file('no-external-refs-lint'));
  assert.deepEqual(findings, []);
  assert.equal(complete, true);
  assert.deepEqual(config.exclude, []);
});

test('a configuration that does not parse is one located defect and says validation stopped', () => {
  const path = file('no-plan-refs-lint');
  const { findings, complete } = readLintConfig('no-plan-refs-lint', '{"exclude": [', path);
  assert.deepEqual(located(findings), [{ code: 'config-parse-error', path, pointer: '' }]);
  assert.equal(complete, false);
  assert.match(findings[0].message, /not validated|stopped|could not/u);
});

test('every independent configuration defect is reported in one pass with a stable pointer and code', () => {
  const path = file('no-transcript-refs-lint');
  const text = JSON.stringify({
    exclude: [{ glob: 'records/**' }, { glob: '', reason: 'generated' }, { glob: 'vendor/**', reason: '  ' }],
    transcripts: ['', '../elsewhere', 'ai/log'],
    unknown: true,
  });
  const { findings, complete } = readLintConfig('no-transcript-refs-lint', text, path);
  assert.equal(complete, true);
  assert.deepEqual(
    located(findings).sort((a, b) => a.pointer.localeCompare(b.pointer)),
    [
      { code: 'exclusion-reason-missing', path, pointer: '/exclude/0/reason' },
      { code: 'exclusion-glob-invalid', path, pointer: '/exclude/1/glob' },
      { code: 'exclusion-reason-missing', path, pointer: '/exclude/2/reason' },
      { code: 'transcript-root-invalid', path, pointer: '/transcripts/0' },
      { code: 'transcript-root-invalid', path, pointer: '/transcripts/1' },
      { code: 'config-unknown-key', path, pointer: '/unknown' },
    ],
  );
  for (const finding of findings) {
    assert.equal(finding.line, 1);
    assert.ok(finding.message.length > 0);
  }
});

test('each lint accepts only its own settings, with typed values', () => {
  const path = file('holding-pen-lint');
  const text = JSON.stringify({ maxConcerns: 0, containerStems: ['bag', 3], transcripts: ['ai/log'] });
  assert.deepEqual(
    located(readLintConfig('holding-pen-lint', text, path).findings).sort((a, b) => a.pointer.localeCompare(b.pointer)),
    [
      { code: 'config-invalid-value', path, pointer: '/containerStems/1' },
      { code: 'config-invalid-value', path, pointer: '/maxConcerns' },
      { code: 'config-unknown-key', path, pointer: '/transcripts' },
    ],
  );
});

test('a valid configuration yields its normalized settings', () => {
  const text = JSON.stringify({
    exclude: [{ glob: 'tools/vendor/**', reason: 'vendored third-party sources are not authored here' }],
    planWords: ['initiative'],
    planRoots: ['proposals'],
  });
  const { config, findings } = readLintConfig('no-plan-refs-lint', text, file('no-plan-refs-lint'));
  assert.deepEqual(findings, []);
  assert.deepEqual(config, {
    exclude: [{ glob: 'tools/vendor/**', reason: 'vendored third-party sources are not authored here' }],
    planWords: ['initiative'],
    planRoots: ['proposals'],
  });
});

test('an unregistered lint name is a defect rather than an unchecked configuration', () => {
  const { findings, complete } = readLintConfig('no-such-lint', '{}', 'devops/scripts/no-such-lint.json');
  assert.deepEqual(
    findings.map(({ code }) => code),
    ['config-unknown-lint'],
  );
  assert.equal(complete, false);
});
