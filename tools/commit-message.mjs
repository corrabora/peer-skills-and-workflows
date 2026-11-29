#!/usr/bin/env node
// Standalone message lint. Reads only; never rewrites a message.
import fs from 'node:fs';
import { validateCommitMessage } from './lib/commit-message.mjs';
import { singleLine } from './lib/display-safety.mjs';
import { git } from './lib/git.mjs';
import { terminal as out, usage } from './lib/cli.mjs';

const [messagePath, ...extra] = process.argv.slice(2);
if (!messagePath || extra.length || messagePath.startsWith('-')) usage('node tools/commit-message.mjs <message-file>');

// Each diagnostic names the input and a stable code. Line numbers count the
// message as Git cleans it, so they are labelled as cleaned lines.
const report = (code, detail) =>
  out.error(`commit-message: ${singleLine(messagePath)}: [${code}] ${singleLine(detail)}`);

let message;
try {
  message = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(messagePath));
} catch (error) {
  const reason = error instanceof TypeError ? 'it is not valid UTF-8' : error.message;
  report('message-read-error', `cannot read the message (${reason}); its content was not validated`);
  process.exit(1);
}

let cleaned;
let candidatePaths;
try {
  const root = git(['rev-parse', '--show-toplevel']).trim();
  candidatePaths = new Set(
    git(['ls-files', '--cached', '--full-name', '-z'], { cwd: root }).split('\0').filter(Boolean),
  );
  // Ask Git for its configured comment prefix, including core.commentString.
  const marker = git(['stripspace', '--comment-lines'], { input: 'marker\n' }).trimEnd().slice(0, -'marker'.length);
  const scissors = `${marker}------------------------ >8 ------------------------`;
  const content = message.split(/\r?\n/u);
  const cut = content.findIndex((line) => line.trimEnd() === scissors);
  cleaned = git(['stripspace', '--strip-comments'], {
    input: (cut < 0 ? content : content.slice(0, cut)).join('\n'),
  });
} catch (error) {
  report(
    'git-context-error',
    `Git context is unavailable (${error.message}); the message was not cleaned and its content was not validated`,
  );
  process.exit(1);
}

const result = validateCommitMessage(cleaned, candidatePaths);
for (const error of result.errors) report(error.code, `cleaned line ${error.line}: ${error.message}`);
if (!result.ok) out.error('See docs/guidance/conventional-commits.md.');
process.exitCode = result.ok ? 0 : 1;
