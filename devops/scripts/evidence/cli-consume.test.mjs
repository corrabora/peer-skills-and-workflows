import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { commandFixture } from './test-support.mjs';

const json = (result) => {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
};

test('select and validate commands consume a capture against the canonical expected selection', (t) => {
  const fixture = commandFixture(t);
  const captured = fixture.run(['capture']);
  assert.equal(captured.status, 0, captured.stderr);
  const { directory } = JSON.parse(captured.stdout);
  const record = JSON.parse(fs.readFileSync(path.join(directory, 'record.json'), 'utf8'));
  const candidate = ['--head', record.head, '--tree', record.indexTree];

  // The command derives the required selection from the canonical registry; no digest is supplied.
  const selected = fixture.run(['select', ...candidate]);
  assert.equal(selected.status, 0, selected.stderr);
  const selection = json(selected);
  assert.equal(fs.realpathSync.native(selection?.directory ?? ''), fs.realpathSync.native(directory));
  const recordBytes = fs.readFileSync(path.join(directory, 'record.json'));
  assert.equal(selection.receipt.record, `sha256:${createHash('sha256').update(recordBytes).digest('hex')}`);
  assert.equal(selection.receipt.selectionDigest, record.selectionDigest);
  const securitySelected = fixture.run(['select', ...candidate, '--security']);
  assert.equal(securitySelected.status, 1, 'a baseline capture is not the security-inclusive proof');
  assert.match(securitySelected.stderr, /evidence-not-found/u);

  const retained = path.join(fixture.outer, 'retained copy');
  fs.cpSync(directory, retained, { recursive: true });
  const validated = fixture.run(['validate', retained, ...candidate]);
  assert.equal(validated.status, 0, validated.stderr);
  assert.deepEqual(json(validated), { ok: true, findings: [], freshness: 'not-assessed' });
  const securityValidated = fixture.run(['validate', retained, ...candidate, '--security']);
  assert.equal(securityValidated.status, 1);
  assert.ok(
    json(securityValidated)?.findings.some(({ code }) => code === 'selection-mismatch'),
    securityValidated.stdout,
  );
});

test('validate CLI pins selected record bytes and rejects a malformed record digest as usage', (t) => {
  const fixture = commandFixture(t);
  const captured = fixture.run(['capture']);
  assert.equal(captured.status, 0, captured.stderr);
  const { directory } = JSON.parse(captured.stdout);
  const record = JSON.parse(fs.readFileSync(path.join(directory, 'record.json'), 'utf8'));
  const candidate = ['--head', record.head, '--tree', record.indexTree];
  const selected = fixture.run(['select', ...candidate]);
  assert.equal(selected.status, 0, selected.stderr);
  const { receipt } = JSON.parse(selected.stdout);
  const retained = path.join(fixture.outer, 'retained bound copy');
  fs.cpSync(directory, retained, { recursive: true });
  const args = ['validate', retained, ...candidate, `--record=${receipt.record}`];
  const valid = fixture.run(args);
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(json(valid)?.ok, true);

  // Formatting alone preserves every claim and artifact, but changes the selected bytes.
  fs.writeFileSync(path.join(retained, 'record.json'), `${JSON.stringify(record, null, 4)}\n`);
  const edited = fixture.run(args);
  assert.equal(edited.status, 1, edited.stderr);
  assert.ok(
    json(edited)?.findings.some(({ code }) => code === 'record-mismatch'),
    edited.stdout,
  );
  const unpinned = fixture.run(['validate', retained, ...candidate]);
  assert.equal(unpinned.status, 0, 'the edit remains structurally valid; the receipt is what distinguishes it');
  assert.equal(json(unpinned)?.freshness, 'not-assessed');

  const malformed = fixture.run([
    'validate',
    path.join(fixture.outer, 'absent copy'),
    ...candidate,
    '--record',
    'not-a-digest',
  ]);
  assert.equal(malformed.status, 2, 'digest syntax is checked before any record is opened');
  assert.match(malformed.stderr, /usage: node devops\/scripts\/evidence\.mjs/u);
  assert.ok(malformed.stderr.includes('--record'), malformed.stderr);
});

test('select names the examined directory and every validation finding before refusing a corrupted latest record', (t) => {
  const fixture = commandFixture(t);
  const captured = fixture.run(['capture']);
  assert.equal(captured.status, 0, captured.stderr);
  const { directory } = JSON.parse(captured.stdout);
  const record = JSON.parse(fs.readFileSync(path.join(directory, 'record.json'), 'utf8'));
  const candidate = ['--head', record.head, '--tree', record.indexTree];
  fs.writeFileSync(path.join(directory, 'summary.md'), 'corrupted after publication\n');
  fs.unlinkSync(path.join(directory, 'logs', 'first.stdout.log'));

  const refused = fixture.run(['select', ...candidate]);
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(refused.stdout, '', 'a refusal prints no selection');
  const lines = refused.stderr.trimEnd().split('\n');
  assert.equal(lines[0], `evidence: select examined ${directory}`);
  const findings = lines.slice(1, -1);
  assert.ok(
    findings.some((line) => line.startsWith('evidence: summary.md: [artifact-mismatch] ')),
    refused.stderr,
  );
  assert.ok(
    findings.some((line) => line.startsWith('evidence: logs/first.stdout.log: [artifact-missing] ')),
    refused.stderr,
  );
  assert.match(lines.at(-1), /^evidence: select refused \[latest-invalid\]: .*capture again$/u);
  assert.equal(
    fs.readFileSync(path.join(directory, 'summary.md'), 'utf8'),
    'corrupted after publication\n',
    'selection repairs nothing',
  );
});
