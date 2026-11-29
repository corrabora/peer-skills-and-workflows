# Plan: user defaults for workflow participants

Status: the operator accepted the architectural proposal on 2026-11-13 and
requested this plan and a detailed first phase; on 2026-11-29 the operator
amended `peer-companions` to accept open host engine keys and ask rather than
guess for unmapped non-legacy engines. Implementation has not started;
this planning task supplies no implementation, commit or publication release.
The first phase is specified in [01-native-user-configuration-foundation.md](01-native-user-configuration-foundation.md). Later phases are scoped
below and need refinement before execution.

## Objective and rationale

Let a user configure peer companions and plan-coordinator participants once for
each machine or launch profile. Every new task or run then uses those preferences
above the package's defaults, while more specific intentional overrides remain
available. Updating the installed plugin must preserve the preferences.

The current [plan resolver](../../../tools/resolve.mjs) reads bundled defaults
and checkout-local repository, plan and phase settings. The
[peer protocol](../../../skills/peer-review/SKILL.md) instead selects the opposite
engine, its configured model and the host's effort. Neither gives both paths a
shared user configuration. Add that layer and reuse one resolution library;
retain separate plan and peer contexts where their inputs differ.

Save resolved settings and the user input with each run or peer session. A saved
run must continue predictably after the global file changes. Copying preferences
into a repository's local `config.yaml` would raise their precedence and leave
stale copies in every checkout; a pinned snapshot provides replay without that
drift.

## Accepted direction

### Native configuration and launch profiles

Use one optional UTF-8 YAML file at the native location:

| Execution OS | Default user configuration file |
| --- | --- |
| Linux and other non-macOS Unix | `$XDG_CONFIG_HOME/peer-skills-and-workflows/config.yaml`, or `~/.config/peer-skills-and-workflows/config.yaml` |
| macOS | `~/Library/Application Support/PeerSkillsAndWorkflows/config.yaml` |
| Windows | `%APPDATA%\PeerSkillsAndWorkflows\config.yaml` |

These choices follow the [XDG Base Directory specification](https://specifications.freedesktop.org/basedir/),
[Apple's Application Support guidance](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPFileSystem/Articles/WhereToPutFiles.html)
and the [Windows Known Folder definitions](https://learn.microsoft.com/en-us/windows/win32/shell/knownfolderid).
RoamingAppData is the selected Windows preference location; machine-local state
continues to use LocalAppData. On macOS the file shares the application's base
directory with the existing state subdirectories; those subdirectories do not
move. WSL follows the Linux execution environment.

Selection, highest priority first: `--user-config <absolute-file>`, a non-empty
`PEER_SKILLS_AND_WORKFLOWS_CONFIG`, then the native location. Select exactly one
file. Multiple launch profiles can select separate files once in their launcher
environment. Named setups inside YAML, automatic synchronization and inference
from private Orca or engine account state are outside this plan. Automatic
following of an existing GUI profile needs a stable exposed integration and is
not promised by this selection mechanism.

### Settings and precedence

The user file requires `version: 1` and accepts the existing `profiles`, `roles`
and `review-seats` sections, plus `peer-companions`. A worker profile is a complete
`agent`, `model`, `effort` tuple. It is distinct from a quality profile or a launch
profile. `peer-companions` maps host engine identifiers (such as `codex`, `claude`,
`antigravity`, `copilot` or `opencode`) to worker profile names using the existing
identifier grammar; same-engine companions are permitted. Open host keys match
`profiles.<name>.agent` so new engines can use user defaults without schema churn.

For plan roles and review seats, merge lowest priority first:

**Bundled defaults → user → repository → plan → phase → explicit operator.**

Preserve whole-profile replacement and individual assignment merging from
[config.mjs](../../../tools/lib/config.mjs). Repository and plan files remain
unversioned and reject user-only keys. The user file has no `phases` section.

As a planning refinement, user-file references must resolve against bundled and
user profiles without a repository. Peer companions use that same catalog plus
explicit peer overrides in every context, including paired responsible parties.
A same-named repository profile can change a plan role but cannot change a
companion in any context. This keeps peer selection consistent with and
without a checkout. The user-only mapping has no repository or plan override
section; explicit participant instructions remain highest priority.

Apply companion settings to peer review, decision making, implementation and
paired responsible parties. When `peer-companions` has no entry for the host
engine, `codex` and `claude` preserve the existing opposite-engine dynamic rule;
any other unmapped host engine (such as `antigravity`) asks the operator rather
than guessing a companion. Explicit engine, model and effort choices override
their respective fields. Changing engine requires resolving a compatible model
and validating effort, without silently substituting a requested setting; a
missing or mismatched setting goes to the operator.

Settings select participants already requested by the task. Existing rules own
whether pairing occurs, role counts, review rotation, accounts, permissions and
execution authority.

### Resolution and continuation

The coordinator or peer host resolves settings in its governing context and
passes them to workers. Workers do not replace those settings from their own
environment. Shared pure code owns selection, parsing and merge semantics;
runtime availability and requested-versus-observed launch checks remain with
the launch owner under [ORCA.md](../../../workflow/ORCA.md#launch-settings).

Each configuration revision retains effective assignments, consulted paths and
presence, content digests, the parsed user input and its selection source.
Requested and observed launch receipts remain separate evidence. Resume, retry
and replacement reuse saved settings; phase changes resolve against the pinned
user input. Compare the live file with that input and report changes without
activating them. An explicit refresh creates an immutable revision for future
launches. Existing tasks and receipts retain their original revision.

An absent optional native file preserves legacy behavior. An explicitly selected
missing file, unreadable or malformed input, unsupported schema, undefined
profile, undeterminable required location or unavailable requested tuple fails
specifically before dispatch. Inspection tools do not certify runtime model
availability. Runs never overwrite persistent user settings or checkout-local
configuration.

## Phase map

| Phase | Independent outcome | Dependency and status |
| --- | --- | --- |
| [1: configuration foundation](01-native-user-configuration-foundation.md) | Native discovery, strict validation and a read-only bundled-plus-user preview, with real three-OS process tests and packaged tooling | Specified; not implemented. Existing live consumers remain unchanged. |
| 2: coordinator integration | All coordinator participants, including paired RP companions, use user defaults with pinned replay, drift reporting and explicit refresh | Depends on phase 1; refine snapshot publication, replay and compatibility before starting. |
| 3: standalone peer integration | Review, decision and implementation hosts use the shared selection and per-session continuation contract without requiring a repository | Depends on phase 2's selection and pinning mechanisms; refine entry-point and behavioral proof cases before starting. |

Each phase delivers its code, tests, affected maintained contracts, documentation
and generated plugin payload together. Native proof belongs to the phase that
introduces the behavior. A later phase cannot supply an earlier phase's missing
correctness.

Phase 2 includes the companion selection function and coordinator-to-RP handoff.
Deferring that companion until phase 3 could cause a resumed phase-2 run to start
interpreting an already pinned `peer-companions` section differently after an
update. Record resolution semantics with the snapshot and preserve existing
tuples when continuing older runs. Standalone peers keep their current behavior
until phase 3. Refine how older records without user-input snapshots continue
without silently discovering new global preferences.

Phase 3 changes the shared peer protocol and its callers, reuses the phase-2
selection function, and covers explicit overrides, dynamic fallback and missing
prerequisites. Decision and implementation skills continue to load the common
protocol rather than maintaining separate configuration rules.

## Whole-plan acceptance

1. One selected user file governs new coordinator runs and every supported peer
   context. The effective engine, model and effort and their sources are visible.
2. Specific plan overrides and explicit participant instructions retain their
   documented priority. No-file behavior and existing repository schemas remain
   compatible.
3. Saved sessions survive edited, removed or newly created global configuration
   without changing participant settings silently. Refresh and replacement
   preserve configuration revisions and original launch evidence.
4. Native Linux, macOS and Windows process results demonstrate locations, path
   handling, precedence, failures and continuation for the exact delivered
   candidates. Injected-platform unit tests alone do not establish this outcome.
5. Representative executions on the plan's baseline engines (`claude` and
   `codex`) establish the changed coordinator handoff and peer behavior,
   including relevant boundaries, under
   [AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4). Live Antigravity
   execution proof is owned by
   [006-antigravity-support](../006-antigravity-support/00-antigravity-support.md)
   so neither plan blocks the other's baseline delivery. Deterministic tool
   tests and agent execution evidence are reported separately.
6. Linked and generated plugin installations expose the same tooling and
   contracts. Configuration survives package replacement, and all affected
   checks in `node tools/verify.mjs` pass.

## Governing sources and evidence limits

This plan was developed against `4bc94185652594b97edc47a92393ea1937aadc4c`.
Current behavior is owned by [ORCA.md](../../../workflow/ORCA.md),
[PROCESS.md](../../../workflow/PROCESS.md#planning-and-phases),
[RECORDS.md](../../../workflow/RECORDS.md), the tools and
[installation guide](../../installation.md). Amend those owners with the phase
that changes behavior. The historical planner-workflow proposal is not an
implemented planning gate.

Implementation uses the repository's [selected quality profiles](../../../.quality/config.json)
and applicable [local skill clauses](../../qualities/README.md). No native
cross-platform result or implemented feature is claimed by these planning
documents.
