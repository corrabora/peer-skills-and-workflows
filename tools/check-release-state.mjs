#!/usr/bin/env node
// Pre-publication release state gate: proceeds only on confirmed HTTP 404
// release absence, stops on lookup errors, and verifies that any existing tag
// points to the validated build commit.
//
//   node tools/check-release-state.mjs --sha <commit-sha> [--repo <owner/name>] [--github-output <file>]

import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { sourceRoot, terminal as out, usage } from './lib/cli.mjs';
import { ARCHIVE_REPOSITORY } from './lib/plugin-archive-format.mjs';
import { checkReleaseState } from './lib/release-workflows.mjs';

const USAGE = 'node tools/check-release-state.mjs --sha <commit-sha> [--repo <owner/name>] [--github-output <file>]';

let values;
try {
  ({ values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      sha: { type: 'string' },
      repo: { type: 'string' },
      'github-output': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
    strict: true,
  }));
} catch (error) {
  out.error(`error   ${error.message}`);
  usage(USAGE);
}

if (values.help || !values.sha) usage(USAGE);

const result = checkReleaseState({
  sourceRoot,
  expectedSha: values.sha,
  repository: values.repo ?? ARCHIVE_REPOSITORY,
  out,
});

if (!result.ok) {
  process.exitCode = 1;
} else if (values['github-output']) {
  const lines = [
    `version=${result.version}`,
    `tag=${result.tag}`,
    `asset=${result.assetName}`,
    `published=${result.published ? 'true' : 'false'}`,
  ];
  fs.appendFileSync(values['github-output'], `${lines.join('\n')}\n`);
}
