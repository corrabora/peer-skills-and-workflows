#!/usr/bin/env node
// Commands for the repository checks that exist as functions rather than
// commands, so the registry can reach each through one argument set.
import { checkReferences } from '../../tools/lib/install.mjs';
import { lint } from '../../tools/lib/lint.mjs';
import { checkPluginPackage } from '../../tools/lib/plugin-package.mjs';
import { checkPayloadLintCoverage } from '../../tools/lib/plugin-payload.mjs';
import { checkVendor } from '../../tools/lib/vendor.mjs';
import { sourceRoot, terminal } from '../../tools/lib/cli.mjs';
import { invokedDirectly } from './entry-point.mjs';
import { checkToolchain } from './toolchain.mjs';

/** Lint authored JavaScript; any warning fails like an error. */
async function javascriptLint({ root, out }) {
  const { ok, errors, warnings, files, report } = await lint({ root });
  process.stdout.write(report);
  out.info(`lint: ${files} files, ${errors} errors, ${warnings} warnings; warnings fail`);
  return ok;
}

/** The checks by registered name; the table is read-only, like the registry that names it. */
export const CHECKS = Object.freeze({
  toolchain: checkToolchain,
  'javascript-lint': javascriptLint,
  'vendored-dependencies': ({ root, out }) => checkVendor({ sourceRoot: root, out }),
  'plugin-package': ({ root, out }) => checkPluginPackage({ sourceRoot: root, out }),
  'payload-lint-coverage': ({ root, out }) => checkPayloadLintCoverage({ sourceRoot: root, out }),
  'package-references': ({ root, out }) => checkReferences({ sourceRoot: root, out }),
});

/** Run the named check over `root`; returns 0 when it passes, 1 when it fails, 2 for a usage error. */
export async function runCheck(argv, { root = sourceRoot, out = terminal } = {}) {
  if (argv.length !== 1 || !Object.hasOwn(CHECKS, argv[0])) {
    out.error(`usage: node devops/scripts/check.mjs <${Object.keys(CHECKS).join('|')}>`);
    return 2;
  }
  try {
    return (await CHECKS[argv[0]]({ root, out })) ? 0 : 1;
  } catch (error) {
    out.error(`${argv[0]}: ${error.message}`);
    return 1;
  }
}

if (invokedDirectly(import.meta.url)) process.exitCode = await runCheck(process.argv.slice(2));
