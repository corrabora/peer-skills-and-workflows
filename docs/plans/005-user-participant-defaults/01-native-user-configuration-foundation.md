# Phase 1: native user configuration foundation

Status: specified; not implemented. The operator accepted the direction and
authorized planning. Product implementation and publication remain separate
actions. This phase depends on the [overview's accepted direction](PLAN.md#accepted-direction);
no earlier implementation phase is required.

## Outcome and boundary

A user can locate, validate and inspect a configuration file on Linux, macOS and
Windows, seeing the bundled-plus-user participant settings and their sources.
The tool is read-only and reports that its preview is not applied by any live
workflow yet. This makes setup independently useful while establishing the
inputs that phase 2 will pin.

Keep the existing production `tools/resolve.mjs`, coordinator launch procedure
and peer selection behavior unchanged. Phase 2 enables coordinator consumption
together with snapshot replay; phase 3 enables standalone peers. No Orca query,
account access, model catalog probe, dispatch, configuration writer or snapshot
persistence is part of this phase.

## Source owners and deliverables

Read the current path, YAML and merge owners before changing them:
[paths.mjs](../../../tools/lib/paths.mjs),
[yaml.mjs](../../../tools/lib/yaml.mjs) and
[config.mjs](../../../tools/lib/config.mjs). Extend or compose these owners;
retain existing callers' schema and behavior. Use the existing vendored YAML
dependency and Node.js support range, without introducing a runtime dependency.

Deliver a user-file loader, shared pure location/validation/merge functions and a
thin `user-config.mjs` entry point under `tools/`. Private module boundaries may follow
the implementation's needs. The output semantics below are the interface needed
by later phases; they do not prescribe a persistence format.

## Location contract

Select the CLI `--user-config` value when supplied, otherwise a non-empty
`PEER_SKILLS_AND_WORKFLOWS_CONFIG`, otherwise the overview's native location.
Return the selected path, whether selection came from the option, environment
or native default, and whether the file is required to exist.

- A supplied empty CLI value is an error. An empty environment value is unset.
  Do not trim paths or expand shell variables or `~` inside supplied values.
- Explicit paths must be absolute for the execution OS. On Windows they must
  be fully qualified drive-rooted or UNC paths; reject `C:relative` and
  `\root-relative`, even though Node considers the latter absolute. Apply the
  same requirement to native `%APPDATA%`. Do not reconstruct a Windows profile
  path from a user name.
- On Linux, use an absolute, non-empty `XDG_CONFIG_HOME`; ignore a relative value
  and fall back to an absolute home directory plus `.config`. On macOS use the
  absolute home directory plus `Library/Application Support`. Missing required
  native roots fail specifically.
- Compute native roots only when native selection is needed. A valid explicit
  override works even when an unrelated home or `APPDATA` value is unavailable.
- Use the execution platform's path semantics, including WSL as Linux. Support
  spaces, non-ASCII names and normal readable symlinked configuration files.
  Optional canonical-path diagnostics must not replace the selected-path source.

Location discovery creates no directory and does not inspect the selected file.
It remains usable when that file is missing, unreadable or malformed.

## File and reference contract

Read the selected file's bytes once. Compute SHA-256 and decode/parse from those
same bytes, so the digest identifies the input actually inspected. Reuse the
existing UTF-8, BOM and strict YAML behavior and its diagnostics. Empty content
is not a valid versioned user file.

The top level is a mapping with required numeric `version` equal to `1` and only
these optional sections:

| Section | Meaning and validation |
| --- | --- |
| `profiles` | Existing complete worker profiles: non-empty `agent`, `model`, `effort` strings, existing name grammar, no unknown fields |
| `roles` | Existing role names assigned individually to profile names |
| `review-seats` | Existing `R1`–`R4` assignments |
| `peer-companions` | Open host engine keys using the existing profile-name identifier grammar (for example `codex`, `claude`, `antigravity`, `opencode`), each naming a worker profile |

Reject text `version: "1"`, unsupported versions, unknown sections, `phases`
and malformed `peer-companions` host keys (empty, spaces or invalid characters).
Reuse existing optional-section handling for the three existing sections and
apply the same mapping convention to `peer-companions`. The section and any
host key may be omitted. Do not add version or peer keys to repository, plan or
phase schemas.

Merge bundled defaults and the user layer before resolving references. Every
user role, seat and companion reference must exist in that merged catalog.
The file must validate without a repository supplying a missing profile. A
later profile definition replaces an earlier profile whole; assignments merge
individually. Also prove the user layer's position below a synthetic repository
layer through the shared merge tests.

Validate all configured references and tuple shapes, including unused mappings.
Do not check whether an engine, model or effort is available on the machine.
That check belongs to the launch owner for participants actually requested.

An illustrative valid file is:

```yaml
version: 1
profiles:
  opus-high:
    agent: claude
    model: claude-opus-5-5
    effort: high
peer-companions:
  codex: opus-high
roles:
  responsible-party: opus-high
review-seats:
  R1: opus-high
```

The other assignments carry through from bundled defaults. This example
demonstrates syntax, not runtime availability of the model.

## Command and preview contract

This phase introduces these commands; they are not available at the plan's base
revision:

```text
node tools/user-config.mjs location [--user-config <absolute-file>]
node tools/user-config.mjs inspect [--user-config <absolute-file>]
```

`location` emits the location result without opening or statting the file.
`inspect` validates the file and emits one JSON document containing:

- Selection path and source, required/present status, user-file version and
  SHA-256 when present, and the normalized user layer. Native absence is
  represented explicitly rather than as an invented file or digest.
- The consulted bundled and user sources, with presence and content identities,
  and merged role/seat assignments with the existing `assignedBy` and
  `profileFrom` distinction.
- For every configured `peer-companions` host key, its mapped profile and
  complete tuple; for unmapped `codex` or `claude`, an explicit marker that
  legacy dynamic selection applies; and an explicit indication that any other
  unmapped host engine requires a mapping or explicit operator choice rather
  than guessed defaults. Do not invent the runtime-configured model or host
  effort when no mapping exists.
- A clear indication that this is a bundled-plus-user preview, not settings
  applied by a live workflow or evidence of model availability.

The loader's normalized input, location result and same-read digest must be
available through the shared API, so phase 2 can pin them without parsing CLI
display text or reading the user file again. Exact JSON field spelling and
private helper names can be chosen during implementation and then documented
and tested together. This command accepts no repository, plan, phase or operator
override arguments; the existing plan resolver owns that future context.

Successful operations exit `0` with JSON on stdout. `inspect` succeeds when the
native optional file is absent, previewing bundled defaults and legacy peer
selection. Configuration, dependency and I/O failures exit `1`, with a specific
stderr diagnostic and empty stdout. A supplied CLI path that is empty, relative
or not fully qualified also exits `1`, as does an invalid environment value or
native root. Argument syntax errors exit `2`: a missing or unknown operation,
an unknown option, or an option missing its value. Document help behavior in the
command's usage text. No failure returns partial success JSON.

Only native `ENOENT` is optional absence. Explicit-file absence, unreadable
files, directories, invalid UTF-8/YAML, invalid shape/version and undefined
references are errors. Preserve useful file paths and parser positions in
diagnostics. Neither success nor failure writes user settings, package files,
checkout state or scratch; output belongs to stdout/stderr.

## Implementation sequence and acceptance evidence

Implement and verify these behaviors in small increments within this phase.
Keep failing development checks internal; deliver one coherent green phase.

| Claim | Required evidence |
| --- | --- |
| Native paths and explicit selection are correct | Injected-platform tests cover all three OSes, CLI over environment over native, empty values, invalid roots, relative XDG, drive-relative/root-relative Windows paths, UNC and override bypass of unavailable native roots. |
| Loading is strict and reproducible | Fixture tests cover UTF-8/BOM/YAML boundaries, unsupported or missing version, unknown keys, bad tuple shapes, invalid `peer-companions` host key syntax (empty, spaces, punctuation) and undefined references; digest matches the bytes parsed. Reuse existing parser tests rather than rebuilding its full suite. |
| Merge and preview explain actual inputs | Tests distinguish whole-profile replacement from field merge, individual assignment priority, user below repository, `assignedBy` versus `profileFrom`, mapped companion (including non-legacy host engines such as `antigravity` or `opencode`) versus legacy dynamic fallback for unmapped `codex`/`claude` versus explicit operator choice for other unmapped hosts, and valid unused mappings without runtime probes. |
| CLI preserves inputs and reports failures | Real subprocess tests cover both operations, statuses and output channels, absent native and explicit missing files, directory/unreadable input, spaces/non-ASCII paths and readable symlinks where supported. Use a deterministic I/O-error test when host permissions cannot produce an unreadable fixture. Before/after inventories verify no files are created or changed in the config directory, fixture checkout or package. |
| Existing workflows do not consume the file early | With a valid user file selected through both native fixture discovery and the override environment, the existing `resolve.mjs` output and behavior remain unchanged. Existing config/path/installer/peer-record tests remain green. |
| Packaged users receive the same tool | Regenerate `plugins/peer` through the maintained generator; exercise inspection from a relocated generated payload without `.git` or root development dependencies. The fixture uses its own config and bundled defaults. |
| Behavior runs natively on each OS | A targeted CI matrix runs config, path and user-config subprocess tests on Linux, macOS and Windows for the same candidate. With the package override unset in the child environment, it checks the runner's native location through `location` without reading a real personal file. Derive the expected path directly from the runner's home, `APPDATA` or `XDG_CONFIG_HOME`, without calling the location function under test. |

Tests use fixture environment copies and temporary roots; they do not parse a
contributor's real user settings. Path unit tests use injected host contexts.
Native process tests additionally exercise the actual platform, filesystem and
environment conventions. These two kinds of evidence are complementary.

Add the portability job alongside the existing Linux gate in
[gate.yml](../../../.github/workflows/gate.yml), retaining the gate's pinned
actions and Node version. Run the targeted files explicitly with `node --test`;
do not make unrelated full-suite Windows support part of this phase. Extend
[CI contract tests](../../../tools/test/ci-workflows.test.mjs) to check the
three-OS matrix and selected tests. Preserve the existing full Linux gate and
its security-workflow assertions. Add manual dispatch support, without assuming
a new dispatch declaration is runnable before it exists on the default branch.

Native results for the exact candidate are a completion dependency. Obtaining
them may require an authorized candidate PR/CI run or equivalent native hosts.
A branch push alone does not trigger the current workflow. Publication authority
is separate from implementation and is requested only when the concrete
candidate needs it; it does not block starting this phase. Missing native proof
keeps the phase incomplete, rather than becoming an inferred pass.

## Documentation and delivery criteria

Update [installation.md](../../installation.md) with native locations, the v1
schema, both commands, override selection and one-time launcher configuration
for multiple profiles. State that phase 1 only inspects the file; automatic
consumption arrives with the later integrations. Do not promise GUI environment
inheritance that has not been demonstrated.

Amend [ORCA.md's configuration description](../../../workflow/ORCA.md#configuration)
to distinguish the new versioned user-file format from unversioned existing
layers and to identify its inspection-only status. Keep the production layer
list and launch instructions truthful until phase 2 changes them. Regenerate
the affected plugin payload with the maintained source files.

The phase is complete when the acceptance evidence above is retained, the exact
candidate passes `node tools/verify.mjs`, and code, tests, maintained documentation,
generated payload and this phase's delivery status agree. Record native run
identities and candidate identity in execution records, not in placeholders in
this plan. The current planning task performs document inspection and repository
checks only; it does not execute these implementation acceptance scenarios.
