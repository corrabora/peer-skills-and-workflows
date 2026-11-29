# Repository automation

**Status: adopted.** The
[repository README](../../README.md#quality-for-this-repository) and
[local quality selection](README.md#repository-automation) select these
requirements. Adoption establishes obligations; it does not establish that
current automation complies with them.

These clauses apply the inherited software-engineering and core qualities to
this repository's Node verification tools, npm commands, Git hooks and CI.
They govern this package, not repositories installing its workflows. Each
named parent continues to apply in full.

## AW-RA1

**[SD6](../../.quality/profiles/software-engineering/mechanics.structural-design.md#sd6);
explicit automation composition.** Tested Node modules own verification
policy and orchestration. npm commands, hooks and CI invoke those modules and
supply their explicit inputs rather than maintaining separate implementations
of the policy. Shell syntax is limited to the launcher environment; shared
behavior uses Node APIs and the platform's standard tools and paths.

The [check-suite registry and runner](../guidance/check-suites.md) own check
registration, prerequisites, execution and verdicts. Evidence capture consumes
that registry and runner. Adding a check must not require maintaining a second
check list in the capture tool, hook or CI configuration.

**Assessment.** Trace an ordinary verification invocation and a captured run
to their registration and execution owners. Vary a registered check and
exercise its failure through those entrypoints. Different launchers may have
different explicit purposes, but a shared verification claim has the same
underlying policy.

## AW-RA2

**[VT7](../../.quality/profiles/software-engineering/mechanics.verification-testability.md#vt7);
identified and usable evidence.** A review or handoff relying on verification
of an exact staged candidate captures that candidate's HEAD, staged tree,
selected checks and actual outcomes. Ordinary working-tree checks remain
useful during iteration; they do not establish that staged-candidate claim.

Before delegating work that relies on the capture, the coordinator selects
current usable evidence for the required candidate and check scope, then
retains the complete record and its selection receipt for the consuming
review's lifetime. A reviewer validates the retained copy against the
expected HEAD, tree, required check scope and receipt's record digest. A
structurally valid copy alone establishes neither current selection nor
behavioral sufficiency. [Evidence records](../guidance/evidence-records.md)
describes the commands and record format that meet this.

Failed, invalid, aborted or pending attempts remain visible. Selection must
not silently fall back to an earlier passing attempt when a newer relevant
attempt prevents a current pass claim. Recovery preserves the attempt's
identity and diagnostic support; it does not rewrite history into success.
An unavailable required input leaves the dependent claim unverified.

**Assessment.** Capture a passing fixture, then fail or interrupt its next
attempt. Inspect selection and the retained history. Change the candidate or
required scope, and alter a retained copy; the consuming checks must refuse
the mismatched claim. Exercise recovery without discarding the earlier
attempt's failure evidence.

## AW-RA3

**[VT7](../../.quality/profiles/software-engineering/mechanics.verification-testability.md#vt7),
[VT8](../../.quality/profiles/software-engineering/mechanics.verification-testability.md#vt8);
proof follows the change.** Select proof from the actual candidate change,
its affected dependencies and the behavioral claims being made. The baseline
suite is a required mechanical boundary, not proof of every semantic claim.
An added extension or new successful scenario does not establish preservation
of existing behavior.

Retained expensive proof may support a later assessment only when its source
identity, conditions and continued applicability to the changed subject are
explicit. A changed dependency or premise requires renewed evidence. Reuse
does not waive a required fresh gate: the commit gate still runs its full
suite without a cached-pass shortcut. Network, security and paid behavioral
proof remain explicit selections under their existing authorization and
scope requirements.

[Plan verification guidance](../../PLAN-GUIDANCE.md) owns phase proof
selection. [AW-SK-EV4](skill-evidence.md#aw-sk-ev4) owns the behavioral proof
required for material skill changes. Automation records support those
assessments; a passing record does not replace them.

**Assessment.** Follow a claimed behavior to its evidence and each changed
dependency to its affected claims. For reused proof, inspect the stated
applicability argument. For new behavior, inspect the preservation evidence
as well as the new scenario.

## AW-RA4

**[VT4](../../.quality/profiles/software-engineering/mechanics.verification-testability.md#vt4),
[MG1](../../.quality/profiles/core-qualities/quality.manageability.md#mg1);
controllable and lossless operation.** Each automation entrypoint states its
purpose, inputs, effects, result contract and limits at its maintained owner.
Controlled fixtures make consequential failure, interruption and concurrency
conditions observable and repeatable. Real boundary execution establishes
claims that controlled substitutes cannot establish, including native OS
support; simulated paths alone do not prove it.

Results distinguish success, refusal and invalid invocation. Diagnostics
identify the affected subject and a usable next action. Required failures,
unavailable inputs, scoped skips and advisory failures remain visible rather
than becoming an unexplained green result. Follow the
[validator reporting contract](../guidance/validator-reporting.md) where it
applies and the [check-suite rules](../guidance/check-suites.md) for check
verdicts and skip rationale.

Once capture accepts an attempt, its completion, failure or incomplete state
remains identifiable. Concurrent capture and recovery have explicit ownership;
operators can inspect pending work and recover it without silently stealing
an active owner's lock or deleting the history needed by a consumer.

**Assessment.** Exercise malformed input, a failed child process, unavailable
metadata and an interrupted capture in disposable fixtures. Inspect the
exit status, retained state and recovery instructions. Report the platforms
and boundaries actually exercised and leave unavailable native proof
unverified.
