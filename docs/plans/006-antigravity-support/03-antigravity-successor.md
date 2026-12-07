# Increment 3: Antigravity succession

**Ready for implementation.** This increment builds on the native plugin,
archive and linked installer delivered by [Increment 2](02-native-plugin-marketplace-and-installer.md).
It completes the succession outcome in the [Antigravity support plan](00-antigravity-support.md).
The native acceptance target is the Antigravity CLI (`agy`) on macOS, with
Orca managing the handoff. Document support for the installation modes and runtime
conditions that pass native verification.

## Objective

An operator can enable `successor` in a supported Antigravity root session,
observe its turn and compaction limits, and transfer the task to a fresh
Antigravity session when a limit is reached. The new owner receives the
original instructions, including corrections and stop boundaries that
predate compaction. Session-scoped reminders work from either the native
plugin or the linked workflow installation.

## Contract

### Root observation and instruction capture

- Extend the existing [session observer](../../../tools/lib/succession.mjs)
  and [instruction capture](../../../tools/lib/successor-instructions.mjs)
  with `antigravity` adapters. Establish the exact root conversation and
  its transcript before observing or capturing it. Resume retains that
  conversation's counts. A fresh successor gets its own counts and source
  boundary. Keep native subagents and other conversations out of both.
- Count one event per observed root turn and per completed compaction.
  Replaying the same records, tool-loop steps, steering within a turn and
  the act of requesting compaction supply no extra counts. Preserve the
  current policy and lower-bound reporting. An unavailable or ambiguous
  observation reports the limitation and leaves established counts intact.
- Capture original root input in observed order, including steering,
  corrections and amendments within the task boundary. Read
  `transcript.jsonl` and use the matching record in
  `transcript_full.jsonl` when the primary record marks text truncated.
  Use native record identity to link the sources. Report missing,
  conflicting or unavailable fields and ambiguous history through the
  existing source-limitation and reconciliation procedures. A summary,
  tool result or injected reminder supplies no original operator input.
- Keep retained evidence scoped to the task. Preserve the source identity
  and integrity of every input that contributes text, including the
  full-text companion file. Detect changes to previously captured evidence,
  including changes confined to that file. Retry an incomplete concurrent
  write against a settled snapshot. A failed or inconsistent observation
  leaves the last committed capture intact. Keep existing Claude and Codex
  chains, records and pointers readable.

### Native and linked reminders

- Use `SessionStart`, `PreInvocation` and `Stop` through the Antigravity
  hook adapter. The expected native interface uses camelCase input keyed
  by `conversationId` and `hookEventName`, `injectSteps` for context and
  `decision: "continue"` for a Stop continuation. Confirm these shapes
  and the runtime meaning of `transcriptPath`, `invocationNum` and
  `continuationActive` against the selected CLI version.
- Resolve only the hook's registered conversation. Unregistered, disabled
  and completed chains produce no reminders. Deliver at most one
  `PreInvocation` reminder per root turn across repeated model steps.
  Allow at most one automatic Stop continuation for the same due or
  unobservable stop, honoring the native continuation marker. Preserve the
  explicit observation check when the hook can run before the transcript
  is current. Counts come from the transcript. Hooks report state and
  leave task work, transfer and UI operations to the owning agent.
- Generate the native hook definition as `plugins/peer/hooks.json`
  through the [payload generator](../../../tools/lib/plugin-payload.mjs).
  Keep `plugins/peer/plugin.json` and `plugins/peer/hooks/hooks.json`
  absent. Verify that Claude and Codex resolve only their own hook
  definitions from the same payload.
- Manage linked hooks at `~/.gemini/config/hooks.json` through
  [installer support](../../../tools/lib/install-support.mjs), using
  Antigravity's named-hook configuration. Preserve unrelated entries and
  existing matching definitions. Repeated link and check operations
  preserve ownership and avoid duplicates. Unlink removes only entries
  the installer owns. Report conflicts and preserve existing settings
  and shared links under the installer contract. Document native and linked
  overlap and how to verify which source delivered a reminder.

### Transfer and delivery

- Reuse the current [succession protocol](../../../skills/successor/SKILL.md#transfer-ownership)
  and [coordinator transfer rules](../../../skills/successor/references/coordinator.md).
  Verify the fresh conversation and effective launch settings. Preserve
  yield, confirmation and committed retirement, and verify the visible
  STARTING, RETIRED and CURRENT titles at their applicable stages. An
  existing coordinator Run stays the same Run and changes consumer only
  after yield. Retain current source amendment and recovery behavior.
- Regenerate the shared payload and follow the
  [release procedure](../../installation.md#cutting-a-release-maintainers)
  for the changed archive, versioned manifests and catalog pins.
  Keep Codex Git-backed. Document how to verify actual hook delivery,
  supported runtime conditions and explicit observation when delivery
  remains unverified.

## Acceptance and verification intent

| Scenario                                | Expected observation and proof                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Root identity, resume and thresholds    | Adapter tests distinguish root turns, steering and tool steps from native subagent activity and count completed compaction exactly once on replay. Capture a real `/compact` and native subagent case in a disposable CLI session to validate event meaning and identity.                                                                                                                           |
| Original text and incomplete sources    | A long instruction restored from the full transcript, followed by a correction across compaction, survives capture and transfer in order. Deterministic cases exercise missing or mismatched full text, a changed captured prefix in either file, ambiguous ancestry, and a partial concurrent write followed by a retry. Each failure preserves the last valid evidence or records the limitation. |
| Actual reminders and re-entry           | Exercise all three hooks in isolated native plugin and linked CLI setups. Observe one prompt reminder through a multi-step tool loop and one continuation at a due Stop. Verify resume, a continuation re-entry and an unregistered session. Exercise duplicate and overlapping hook deliveries in deterministic tests.                                                                             |
| Install ownership and package isolation | Exercise link, repeat, check and unlink with an existing unrelated hook, an existing matching hook and an ownership conflict. Verify same-engine overlap handling and shared-scope behavior. Validate the generated payload and candidate archive with native `agy plugin validate --strict`. Verify the changed package against Claude and Codex's hook-loading contracts.                         |
| Live Orca handoff                       | Cross a configured limit in a disposable task. Verify a fresh Antigravity successor, original instruction digest and scope, matching settings, committed retirement and the displayed titles. Exercise existing-Run identity and mailbox continuity if the candidate changes the coordinator path. Use deterministic failure cases for stale or unaccepted transfers.                               |

Use [repository verification](../../../README.md#verify) and the existing
[successor scenarios](../../../tests/skills/scenarios/successor.md) as
the baseline. For material skill changes, apply
[AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4) to the affected
engines and cover the changed path and a neighboring boundary. Fixture
results establish deterministic behavior. Native transcript, hook and
transfer claims require evidence from the actual CLI and Orca. Reuse prior
proof where its premises still hold.

## Implementation uncertainties

Start by collecting sanitized fixtures from a disposable macOS CLI profile.
Confirm how the selected CLI version signals completed compaction, marks
root and child conversations, joins the transcript files and associates
hook calls with a root turn. Confirm that both installs deliver the
expected hook response and that Orca can launch and identify a fresh
successor with the requested settings. These are implementation
investigations. A missing signal for a required claim blocks landing
until the claim can be proved or the operator approves a scope change.
App, IDE and Linux native succession remain unverified. Windows native
verification is outside Plan 006.

## Exit criteria

1. The observer, capture and hook integration work as one increment with
   the existing transfer and installer contracts. The maintained
   [successor mechanics](../../../skills/successor/references/mechanics.md)
   and [installation guide](../../installation.md) describe the delivered
   setup, failure behavior and verified limits.
2. Map each acceptance scenario to named checks and retain proof for the
   exact candidate. Complete native acceptance and the applicable
   offline, package, release and commit checks.
3. Review and land the implementation, tests, maintained contracts and
   phase documentation in one coherent commit. Assess the accumulated
   [whole-plan acceptance outcomes](00-antigravity-support.md#whole-plan-acceptance)
   and update the overview with the supported results before marking
   Plan 006 complete.

Proposed landing subject `feat(antigravity): support context succession`.
