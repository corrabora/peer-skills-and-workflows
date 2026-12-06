#!/usr/bin/env node
// Build the deterministic release archive of plugins/peer, update archive-backed
// marketplace catalogs, or verify fail-closed release digest parity.
//
//   node tools/package-plugin.mjs --out <file> [--sums <file>] [--json]
//   node tools/package-plugin.mjs --update-catalogs [--json]
//   node tools/package-plugin.mjs --check-release [--tag <vX.Y.Z>]

import { parseArgs } from 'node:util';
import { sourceRoot, terminal as out, usage } from './lib/cli.mjs';
import { checkReleaseParity, updateArchiveCatalogs, writePluginArchive } from './lib/plugin-archive.mjs';

const USAGE =
  'node tools/package-plugin.mjs (--out <file> [--sums <file>] [--json] | --update-catalogs [--json] | --check-release [--tag <vX.Y.Z>])';

let values;
try {
  ({ values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      out: { type: 'string' },
      sums: { type: 'string' },
      tag: { type: 'string' },
      'update-catalogs': { type: 'boolean' },
      'check-release': { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
    strict: true,
  }));
} catch (error) {
  out.error(`error   ${error.message}`);
  usage(USAGE);
}

if (values.help) usage(USAGE);
const modes = [Boolean(values.out), Boolean(values['update-catalogs']), Boolean(values['check-release'])].filter(
  Boolean,
).length;
if (modes !== 1) usage(USAGE);
if (values.sums && !values.out) usage(USAGE);
if (values.tag && !values['check-release']) usage(USAGE);
if (values.json && values['check-release']) usage(USAGE);

try {
  if (values['check-release']) {
    if (!checkReleaseParity({ sourceRoot, expectedTag: values.tag ?? null, out })) process.exitCode = 1;
  } else if (values['update-catalogs']) {
    const result = updateArchiveCatalogs({ sourceRoot, out });
    if (values.json) out.info(JSON.stringify(result, null, 2));
    else out.info(`updated catalogs for v${result.version} (${result.sha256})`);
  } else {
    const result = writePluginArchive({ sourceRoot, outFile: values.out, sumsFile: values.sums ?? null });
    if (values.json) out.info(JSON.stringify(result, null, 2));
    else
      out.info(`packaged ${result.outFile} (${result.size} bytes, ${result.entries} entries, sha256 ${result.sha256})`);
  }
} catch (error) {
  out.error(`error   ${error.message}`);
  process.exitCode = 1;
}
