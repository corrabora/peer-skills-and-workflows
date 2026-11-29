import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateCommitMessage } from '../lib/commit-message.mjs';
import { findMachineLocalReferences } from '../lib/content-references.mjs';

const paths = new Set(['docs/guide.md']);
const codes = (message) => validateCommitMessage(message, paths).errors.map(({ code }) => code);

for (const [message, expected] of [
  ['', ['commit-empty']],
  ['Update stuff', ['subject-format']],
  ['feature: add claim taxonomy', ['subject-type']],
  ['feat: added claim taxonomy', ['subject-imperative']],
  ['feat: add claim taxonomy\n\nThis paragraph explains the change.', ['body-detail']],
  ['feat: add claim taxonomy\n\nBREAKING CHANGE:', ['breaking-callout-format']],
  ['feat!: add claim taxonomy', ['breaking-callout-missing']],
  // external-ref: the machine-local literal is the defect this case classifies
  ['docs: explain /Users/someone/repo.md', ['dev-machine-path']],
  // external-ref: the account tilde is the defect this case classifies
  ['docs: explain ~someone/notes', ['tilde-account']],
  ['docs: update other/repo.md', ['unresolved-path']],
  ['docs: update ../docs/guide.md', ['cross-repo-path']],
]) {
  test(`commit validation classifies ${JSON.stringify(message)} with a stable code`, () => {
    assert.deepEqual(codes(message), expected);
  });
}

test('commit validation reports every independent defect in one pass, each with its code', () => {
  const message = ['feat!: added claim taxonomy', '', 'This paragraph explains the change.', '- moved files'].join(
    '\n',
  );
  assert.deepEqual(codes(message).sort(), [
    'body-detail',
    'body-detail',
    'breaking-callout-missing',
    'subject-imperative',
  ]);
});

test('commit validation applies the shared machine-local rule definition', () => {
  for (const [text, expected] of [
    // external-ref: an elided home path, reported as the shared rule reports it
    ['/Users/...', ['dev-machine-path']],
    // external-ref: a home path the shared rules classify
    ['/home/ada/x', ['dev-machine-path']],
    // external-ref: a Windows profile the shared rules classify
    ['C:\\Users\\ada', ['windows-user-profile']],
  ]) {
    const shared = findMachineLocalReferences(text).map(({ code }) => code);
    assert.deepEqual(shared, expected, text);
    assert.deepEqual(codes(`docs: explain ${text} reference`), shared, text);
  }
});
