# Code placement for ES modules and packages

**Status: adopted.** The
[repository README](../../README.md#quality-for-this-repository) and
[local quality selection](README.md#code-placement) select these repository
requirements. Adoption establishes the obligations; it does not establish that
current code complies with them.

These clauses refine
[Source Organization](../../.quality/profiles/software-engineering/mechanics.source-organization.md)
and
[Semantic Naming](../../.quality/profiles/software-engineering/mechanics.semantic-naming.md),
which this repository inherits through [.quality/config.json](../../.quality/config.json).
Each clause names the parent clause it strengthens; the parent still applies in
full. The clauses cover every authored JavaScript or TypeScript module here,
including private implementation, command scripts, repository automation and
test support, whether or not the module exports anything.

A **module** is one source file. A **package** is a distribution or
dependency boundary declared by a `package.json`; a directory alone is not a
package.

## AW-CP-P1

**SO2; authored modules.** Each authored module owns one primary type with its
supporting implementation, or one tightly bound concern as defined by
[AW-CP-P3](#aw-cp-p3). Private functions and top-level statements belong to
that concern too: a module with few or no exports, a command script and a
repository-automation script are held to the same rule. This is a local
strengthening; SO2 itself does not prescribe one primary type per module.
Neither module length nor export count establishes cohesion.

## AW-CP-P2

**SO3; index modules.** A module named `index.js`, `index.mjs`, `index.cjs` or
`index.ts` only declares its directory's surface: imports, re-exports,
directives and module documentation. Definitions, initialization and command
dispatch belong in topical sibling modules. A file named as a package's `main`,
`exports` or `bin` target is a supported entry point, not an index module by
that naming, and may be a topical module. No directory is required to have an
index module.

## AW-CP-P3

**SO2; tightly bound concerns.** Definitions may share a module when they share
an invariant, lifecycle or representation, such as a parser and its error, a
configuration shape and its validation, or a request and its response. A shared
name prefix, a general utility role or a common dispatcher does not by itself
bind them.

## AW-CP-P4

**SO1, SO2; source ownership.** Place authored code by the concern it owns:

- `tools/*.mjs` owns command entry points: argument handling, process I/O,
  composition and delegation. Topical implementation behind those commands
  belongs in `tools/lib/`, including implementation used by only one command.
- `devops/scripts/` owns repository development and verification commands.
  Keep their supporting implementation in topical modules there, such as
  `devops/scripts/lints/`.
- `tests/skills/run.mjs` owns the behavioral test command's entry point;
  `tests/skills/lib/` owns its implementation. Test-support modules under
  `tools/test-support/` and `tests/skills/test-support/` own the collaborators
  or fixture construction they provide, under the same cohesion rule.
- Hooks and configuration stay with the integration they configure, including
  `hooks/`, `.githooks/commit-msg` and `eslint.config.mjs`. Their location or
  executable form grants no exemption from semantic ownership and cohesion.

Fixture data may deliberately combine varied inputs around the scenario or
contract it represents. That shared purpose must be identifiable; fixture
generators and test-support implementation remain subject to the module rule.

The generated `plugins/peer/` tree derives from maintained authoring sources;
change those sources and regenerate the copy. `tools/vendor/` belongs to the
vendored dependency graph and its lockfile and manifest; update it through the
vendoring tooling. Neither tree is a destination for new authored behavior.
These locations establish source ownership. Package dependency direction and
layer constraints require separate architecture guidance.

## AW-CP-P5

**SO5; unit test placement.** Place a unit test beside the module it proves,
or in an established test directory such as `tools/test/` where its name or an
explicit reference identifies that module. Do not collect unit tests in a
directory unrelated to the code they prove. This clause does not place tests
that prove behavior across modules or of a whole command.

## AW-CP-P6

**SO6; splitting modules.** When a module is split, merged or moved, preserve
its supported surfaces: entry points a package declares through `main`,
`exports` or `bin`, documented module import paths, documented command paths
such as `node tools/verify.mjs`, `package.json` scripts, and command-line
behavior. Update internal importers in the same change. Old internal import
paths need not survive through a flat re-exporting module.

## AW-CP-V1

**SN3, SN5, SN6; project vocabulary.** Use the terms defined by the workflow
contracts, such as [PROCESS.md](../../workflow/PROCESS.md) and
[BINDING.md](../../workflow/BINDING.md), and by the skill that owns a concept:
skill, binding, run, task, phase, candidate, review, acceptance and evidence.
Define a consequential new term in its owning contract or skill before code
depends on it.

## AW-CP-V2

**SN7; shared policy values.** Keep a limit, default or policy value shared
across modules in a named constant owned by its semantic concern, not in a
general constants module. Other literals follow SN7's role-based naming; there
is no requirement to extract every literal.

## Mechanical detection

The [house lints](../guidance/house-lints.md) detect part of these obligations;
review judges the rest. A passing lint establishes only the properties it
checks, not compliance with a clause. `module-root-lint` reports definitions in
index modules under AW-CP-P2. `holding-pen-lint` signals disconnected concerns
and category-named containers under SO4 and AW-CP-P1, but it counts only
exported bindings, so it cannot see a module or script whose concerns are
private.
