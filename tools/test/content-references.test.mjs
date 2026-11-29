import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as references from '../lib/content-references.mjs';

const { findMachineLocalReferences } = references;

for (const { label, text, expected } of [
  // external-ref: a home path is the subject of this case
  { label: 'a home directory path', text: 'see /Users/someone/projects/a.md', expected: ['dev-machine-path'] },
  // external-ref: a Linux home path is the subject of this case
  { label: 'a Linux home path in quotes', text: "const root = '/home/ada/work';", expected: ['dev-machine-path'] },
  // external-ref: a per-user temporary directory is the subject of this case
  { label: 'a per-user temporary directory', text: '(/private/var/folders/xy/T/run)', expected: ['dev-machine-path'] },
  // external-ref: an elided home path is the subject of this case
  { label: 'an elided home path is still a home path', text: 'under /Users/...', expected: ['dev-machine-path'] },
  // external-ref: an elided path that names an account is the subject of this case
  { label: 'an elided path naming an account', text: 'under /Users/ada/...', expected: ['dev-machine-path'] },
  {
    label: 'an elided Linux path naming an account and a directory',
    // external-ref: an elided Linux path that names an account is the subject of this case
    text: 'under /home/ada/projects/...',
    expected: ['dev-machine-path'],
  },
  // external-ref: a URL path segment is the subject of this case
  { label: 'a public URL is masked', text: 'https://example.test/Users/someone/thing', expected: [] },
  { label: 'system paths name the platform', text: 'read /etc/hosts and /dev/null', expected: [] },
  // external-ref: a Windows profile is the subject of this case
  { label: 'a Windows user profile', text: 'C:\\Users\\ada\\repo', expected: ['windows-user-profile'] },
  // external-ref: an account tilde is the subject of this case
  { label: 'a tilde naming an account', text: 'copy ~ada/notes', expected: ['tilde-account'] },
  { label: 'a bare tilde is the current user', text: 'copy ~/notes', expected: [] },
  // external-ref: a flattened home slug is the subject of this case
  { label: 'a flattened home slug', text: 'dir -users-ada-project-', expected: ['flattened-home-slug'] },
  { label: 'a hyphenated word is not a slug', text: 'power-users-guide', expected: [] },
  {
    label: 'independent references on one line are all reported',
    // external-ref: two machine-local literals are the subject of this case
    text: '/Users/a/x and ~bob/y',
    expected: ['dev-machine-path', 'tilde-account'],
  },
]) {
  test(`machine-local references: ${label}`, () => {
    const findings = findMachineLocalReferences(text);
    assert.deepEqual(
      findings.map(({ code }) => code),
      expected,
    );
    for (const finding of findings) {
      assert.equal(finding.line, 1);
      assert.ok(text.includes(finding.excerpt), finding.excerpt);
      assert.ok(finding.message.length > 0);
    }
  });
}

test('machine-local findings carry the line of each reference', () => {
  // external-ref: multi-line fixture with a home path on line 3
  const findings = findMachineLocalReferences('first\nsecond\npath /home/ada/x\n');
  assert.deepEqual(
    findings.map(({ code, line, excerpt }) => ({ code, line, excerpt })),
    // external-ref: the expected excerpt is the fixture's home path
    [{ code: 'dev-machine-path', line: 3, excerpt: '/home/ada/x' }],
  );
});

test('path token matching starts independently of earlier iterators', () => {
  const firstPath = 'tools/lib/content-references.mjs';
  const secondPath = 'tools/test/content-references.test.mjs';
  const text = `${firstPath} ${secondPath}`;
  const first = references.pathTokens(text);
  const initial = first.next().value?.[1];
  const paths = (matches) => Array.from(matches, ([, file]) => file);
  assert.deepEqual(
    [initial, paths(references.pathTokens(text)), paths(first), paths(references.pathTokens(text))],
    [firstPath, [firstPath, secondPath], [secondPath], [firstPath, secondPath]],
  );
});
