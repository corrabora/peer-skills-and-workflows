#!/usr/bin/env node
// Command for one house lint over this checkout.
import { fileURLToPath } from 'node:url';
import { invokedDirectly } from '../entry-point.mjs';
import { collectLint, LINT_NAMES } from './collect.mjs';
import { repositoryInput } from './repository.mjs';
import { reportOutcome } from './report.mjs';

const checkout = fileURLToPath(new URL('../../../', import.meta.url));

/** Run the lint named in `argv` over `root`; returns the exit status. */
export function runLintCommand(argv, { root = checkout, env = process.env, log = (line) => console.error(line) } = {}) {
  if (argv.length !== 1 || !LINT_NAMES.includes(argv[0])) {
    log('usage: node devops/scripts/lints/cli.mjs <lint>');
    log(`available lints: ${LINT_NAMES.join(', ')}`);
    return 2;
  }
  const [lint] = argv;
  let stage = 'repository input';
  try {
    const input = repositoryInput(root, { env });
    if (input.findings.length) {
      return reportOutcome(
        {
          lint,
          findings: input.findings,
          notes: input.notes,
          skipped: null,
          summary: 'repository input incomplete; source not examined',
        },
        { log },
      );
    }
    stage = 'lint execution';
    return reportOutcome(collectLint(lint, input), { log });
  } catch (error) {
    return reportOutcome(
      {
        lint,
        findings: [
          {
            code: stage === 'repository input' ? 'repository-input-error' : 'lint-execution-error',
            path: '.',
            line: 1,
            message: error.message,
          },
        ],
        notes: [`${stage} did not complete; remaining dependent analysis was not run`],
        skipped: null,
        summary: 'analysis incomplete',
      },
      { log },
    );
  }
}

if (invokedDirectly(import.meta.url)) process.exitCode = runLintCommand(process.argv.slice(2));
