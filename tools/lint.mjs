#!/usr/bin/env node
// Compatible JavaScript-lint alias; command arguments belong to the one registry.
import { registry, runCheckSuite } from '../devops/scripts/lint.mjs';
import { usage } from './lib/cli.mjs';

if (process.argv.length !== 2) usage('node tools/lint.mjs');

process.exitCode = runCheckSuite(registry, ['--only=javascript-lint']);
