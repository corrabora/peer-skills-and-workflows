#!/usr/bin/env node
// Complete local gate; the registry owns every check and its invocation.
import { registry, runCheckSuite } from '../devops/scripts/lint.mjs';
import { usage } from './lib/cli.mjs';

if (process.argv.length !== 2) usage('node tools/verify.mjs');

process.exitCode = runCheckSuite(registry);
