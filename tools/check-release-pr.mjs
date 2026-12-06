#!/usr/bin/env node
// Pull-request release-parity merge gate: verifies `git diff` exit status
// (skipping only on a successful empty diff of watched release paths), rejects
// changed archive digests reusing an existing base-pin URL, performs a
// read-only hosted GitHub Release asset identity lookup via `gh api` (requires
// `gh` authentication such as `GH_TOKEN` with `contents: read`; confirmed HTTP
// 404 absence continues to parity while any digest mismatch, missing or
// unverifiable published asset, or indeterminate lookup fails closed), and
// enforces exact rebuilt-archive parity against the checked-in catalogs.
//
//   node tools/check-release-pr.mjs --base <sha> [--head <ref>] [--repo <owner/name>]

import { parseArgs } from 'node:util';
import { sourceRoot, terminal as out, usage } from './lib/cli.mjs';
import { ARCHIVE_REPOSITORY } from './lib/plugin-archive-format.mjs';
import { checkReleasePr } from './lib/release-workflows.mjs';

const USAGE = 'node tools/check-release-pr.mjs --base <sha> [--head <ref>] [--repo <owner/name>]';

let values;
try {
  ({ values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      base: { type: 'string' },
      head: { type: 'string' },
      repo: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
    strict: true,
  }));
} catch (error) {
  out.error(`error   ${error.message}`);
  usage(USAGE);
}

if (values.help || !values.base) usage(USAGE);

const ok = checkReleasePr({
  sourceRoot,
  baseSha: values.base,
  headRef: values.head ?? 'HEAD',
  repository: values.repo ?? ARCHIVE_REPOSITORY,
  out,
});
process.exitCode = ok ? 0 : 1;
