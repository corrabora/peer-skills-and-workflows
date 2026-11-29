# Check suite

The repository has one aggregate check suite, and every caller runs it. The
registry in [devops/scripts/lint.mjs](../../devops/scripts/lint.mjs) is its
only registration point, and [devops/scripts/runner.mjs](../../devops/scripts/runner.mjs)
runs it. This adapts the
[shared check-suite rules](https://github.com/corrabora/shared-lints/blob/main/docs/guidance/check-suites.md)
to this repository's Node and Git tooling.

## Running it

```sh
node devops/scripts/lint.mjs                          # every check
node devops/scripts/lint.mjs --only=<name>            # selected checks
node devops/scripts/lint.mjs --skip=<name>            # all but these
```

`node tools/verify.mjs` and `npm run verify` run the whole suite, and so does
`npm test`. CI and the commit hook reach it through `tools/verify.mjs`; the
hook first validates the commit message, as the
[commit guidance](conventional-commits.md#local-enforcement) describes.
`node tools/lint.mjs` and `npm run lint` run exactly the `javascript-lint`
entry. No caller spells a check's arguments itself, so a check runs with one
argument set wherever it is invoked.

Every check runs from the checkout root, without Node's test-runner context, and the
suite fails at the end when any required check failed. One run therefore
reports every independent failure. The last line counts the checks that ran
and were skipped and names those that failed. `--only` and `--skip` scope a
run for diagnosis; a scoped pass is not evidence that the whole suite passes.
An unknown argument or check name is an error before any check runs, so a
typo cannot report a green suite that ran nothing; the runner then exits 1.
That exit follows the shared runner's exit semantics, which give a usage
error the same status as a failed check; the `usage:` line printed after the
error is what marks the run as an invalid selection.

## Local verification captures

The checkout-root `.verification-logs/` directory is the default store for
local verification captures and is ignored by Git. Checks must exclude its
generated contents from source inventories and test discovery.
`node devops/scripts/evidence.mjs capture` records one whole-suite run of this
registry for the staged candidate there, or in another store chosen with
`--out`. [Evidence records](evidence-records.md) describes capture, selection,
validation and their limits.

This repository permits workflow verification captures in that directory.
Other temporary output, probes and caches still use the workflow's assigned
scratch. Before review relies on a capture, retain a complete copy in the
run's evidence records; reports cite that copy, so removing local logs does
not break review evidence. Recording a result does not replace the fresh
commit gate.

## The registered checks

| Check | Runs |
| --- | --- |
| `toolchain` | proves every root development dependency resolves |
| `javascript-lint` | ESLint and Prettier over authored JavaScript; any warning fails |
| `skill-metadata` | `tools/validate.mjs` |
| `writing-references` | `tools/generate-writing-references.mjs --check` |
| `vendored-dependencies` | the offline vendor check against its lockfile and manifest |
| `plugin-package` | native catalog, manifest, hook and skill-membership checks |
| `payload-lint-coverage` | every shipped JavaScript source is a lint target |
| `plugin-payload` | `tools/generate-plugin.mjs --check` |
| `package-references` | maintained links and named package paths resolve |
| the five [house lints](house-lints.md) | `devops/scripts/lints/cli.mjs <lint>` |
| `tests` | `node --test` |

Checks that exist only as functions are reached through
`devops/scripts/check.mjs <name>`, which calls the existing function. The
`toolchain` capability check is its own module, `devops/scripts/toolchain.mjs`;
`check.mjs` only composes the table of names and dispatches. Adding a check is
one registry entry; the facades, hook and CI need no edit.

The registry module owns its entries. The exported array, each entry and its
`args` and `requires` lists are frozen, so nothing an importer does can change
what a later caller runs or records. A caller that needs more composes its own
array, as evidence capture does with the security addition; the runner accepts
any array of entries, frozen or not.

## Prerequisites and skips

`javascript-lint`, `module-root-lint`, `holding-pen-lint`,
`no-external-refs-lint`, `no-transcript-refs-lint` and `tests` need the
authoring toolchain and declare `requires: ['toolchain']`. When `toolchain`
fails, it prints the install command, those six report that they did not run
because their prerequisite did not pass, and every other check still runs. No
check requires another check's clean verdict, so a formatting finding hides
nothing. A selected prerequisite blocks its dependents when its outcome in
this run is failed, which includes an applicability decision that failed, or
blocked, so blocking passes down a chain of prerequisites. A prerequisite that
is skipped or not selected does not block by itself: deselecting it proves
nothing, and a selected check still fails loudly when its own resources are
missing.

A check that does not apply says which signals were absent; a skip with no
rationale fails the suite. A check whose verdict depends on machine state can
be registered with `advisory: true`, which reports its failure without
failing the suite. None is registered here; the dependency security review
needs the network and stays outside the suite, as its
[README section](../../README.md#dependency-security) explains.

## What a new check owes

Tests for each strong applicability signal it uses, its skip rationale,
weak-signal behavior and exception handling where those exist, and its
registration. The registry tests in `devops/scripts/lint.test.mjs` assert the
entries, their argument sets and prerequisites, and that the suite runs from
another working directory.
