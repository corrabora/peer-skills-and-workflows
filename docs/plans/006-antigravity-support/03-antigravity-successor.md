# Increment 3: Antigravity succession

The landing commit will add root-session observation, original instruction
capture, native and linked lifecycle reminders, and Orca task succession to the
[Increment 2 package and installer](02-native-plugin-marketplace-and-installer.md).
Native acceptance on macOS is allocated by scenario and CLI version, as the
[native scenario allocation](#disposable-native-scenarios) records. Each
observation counts only at the version, route and conditions it exercised.
`agy 1.5.26` Agent Client Protocol (ACP) runs supply verified steering
classification and its fail-closed controls. On both isolated 1.5.26 ACP
routes, native plugin and linked, a fresh unregistered SessionStart stayed
quiet. After registration, resuming the same root delivered the attributed
reminder from the first PreInvocation before the model responded. The isolated
resumes on both versions emitted no SessionStart, so the resume reminder uses
PreInvocation. Before 1.5.26 was verified, initialization refused to register
a chain on it. Results observed on `agy 1.5.25` remain attributed to that
version. A disposable ordinary Orca handoff on 1.5.25 verified matching launch
settings, frozen instruction continuity, participant-owned transfer and the
committed owner with the visible lifecycle titles. The external chain layout
prompted for permission during the exercise. Interactive `agy 1.5.26` resume
and steering remain unobserved. An ordinary `agy 1.5.26` Orca handoff also
remains unobserved. Exact final strict validation of the landing payload and
archive remains independently required, as does a final-tree recheck that the
earlier native receipts still apply to the exercised paths.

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
  current policy and lower-bound reporting. On verified macOS `agy 1.5.25`
  and `1.5.26` histories, read-only SQLite step metadata supplies the steering
  discriminator after matching the conversation, step, timestamp and producing
  version. Producer-log timestamps carry no timezone offset and are read in the
  observer's current local zone; a zone mismatch with the producer or a DST
  fall-back ambiguity can prevent an exact match and leave new turn counts
  unverified while established counts are retained. Under the chain lock,
  observations maintain `<chain root>/antigravity-producer-logs.json` as a
  reusable v1 cache of eligible `log/cli-*.log` scans (storing producer
  versions per file and raw wall-time send tuples only for conversations the
  chain has observed, rescanning once when a new conversation is observed),
  never evidence of its own: unchanged
  files are reused without opening them, appended files refresh incrementally
  after checking head and tail boundary digests, replaced or removed logs are
  rescanned or pruned before matching, a corrupt, unknown-version or
  mismatched-directory index is discarded and rebuilt by a full scan, and a
  symlinked or non-regular index path or uncertain live-log coverage fails
  closed as unverified without overwriting the index; the direct
  `tools/succession.mjs observe` command remains stateless without an index.
  Preserve original text from JSONL alone. Any other producer version
  stays unverified until its histories are checked against this contract.
- Registration and reminders depend on the established root and a valid JSONL
  source, not on turn classification, so a CLI update does not disable them.
  Establishing the root requires working `node:sqlite` and readable registry
  data that corroborates it. Deterministic fixtures with an unverified
  producer show this resilience; live delivery on an actual updated CLI with
  unverified private telemetry is unobserved. Because the index is a cache of
  raw logs rather than per-input proof, observation checks all non-compact
  explicit inputs in the observed root history together: a single unmatched
  earlier input leaves new turn observations unverified until that history can
  be corroborated. When the producing version, step
  match or steering metadata cannot be validated, report turn observation as
  unverified, keep the last established verified turn count or state that none
  is established, and continue counting compactions. An outage adds no turns,
  but an established verified count can still meet the turn limit and make
  succession due. An unverified Stop continuation supplies no new due evidence
  or transfer authority. The compaction limit and a requested handoff still
  apply. A wrong root, failed identity or invalid or contradictory source
  evidence still refuses.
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
- `SessionStart` restores context when a conversation starts. A resumed
  registered root receives its reminder from the first `PreInvocation` of
  its next prompt, before the model proceeds. A reminder while the reopened
  conversation is idle is not required. `Stop` keeps its separate one-shot
  continuation.
- Resolve only the hook's registered conversation. Unregistered, disabled
  and completed chains produce no reminders. Suppress repeated model steps
  and overlapping deliveries for the same first invocation. A corroborated
  fresh invocation before prompt flush or an uncovered due checkpoint can
  deliver an explicit observation reminder before the count advances.
  While turn observation is unverified, each corroborated fresh first
  invocation delivers that reminder, including a resumed root's first
  `PreInvocation`. Persist a corroborated first-invocation boundary under the
  chain lock. Allow one automatic continuation for an eligible due or
  unverified Stop at that boundary, honoring the native continuation marker.
  An unverified continuation supplies no new due evidence or transfer
  authority. Use the
  conservative established-turn gate when there is no corroborated later
  boundary. Counts come from the transcript. Hooks report state and leave
  task work, transfer and UI operations to the owning agent.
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

## Acceptance checks

Run the [repository verification suite](../../../README.md#verify) on the
staged candidate. Use the [successor scenarios](../../../tests/skills/scenarios/successor.md)
and [AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4) for materially
changed skill behavior. Because that controlled single-role fixture exercises
Claude and Codex, Antigravity successor coverage is tracked through the
[deterministic checks](#deterministic-checks) and
[disposable native scenarios](#disposable-native-scenarios) below, subject to
the recorded version and route exclusions. Retain the executed checks and applicable source
identities with the review evidence. Reuse earlier proof where its runtime
conditions and tested code still apply.

### Deterministic checks

| Acceptance claim | Named maintained checks |
| --- | --- |
| Root identity, resume and thresholds | In [succession.test.mjs](../../../tools/test/succession.test.mjs), run `Antigravity locateLog finds the root transcript and excludes a native child conversation`, `an Antigravity root turn is counted once across repeated model and tool steps`, `Antigravity counts a completed checkpoint once across replay`, `Antigravity does not count the explicit compact request as another root turn`, and `Antigravity counts the fresh input after native mid-turn steering`. Run the `Antigravity preserves counts and retains JSONL text` cases and the named producer-send reuse and chunked-log ambiguity cases to verify unverified turn status with established counts and JSONL text preserved, plus the named registry-loss refusal case, `Antigravity root identity distinguishes missing built-in node:sqlite from an unreadable conversation registry`, and `Antigravity reports local-zone mismatch as a possible cause when a producer-log wall time differs from the observer zone`. Run `Antigravity keeps an established due turn count across lost steering verification without adding unverified turns` for an established count already at the turn limit when verification is lost. In [antigravity-producer-logs.test.mjs](../../../tools/test/antigravity-producer-logs.test.mjs), run `Antigravity producer-log index skips rereading unchanged unrelated logs across observations`, `Antigravity producer-log index keeps exact matching across competing sends, version ambiguity, replacement and deletion`, `Antigravity producer-log index rebuilds corrupt, unknown-version or mismatched cache and refuses a symlinked index without overwriting it`, `Antigravity producer-log index detects an in-place same-inode rewrite that grows the file via head and tail digests`, `Antigravity producer-log index caches an unterminated final line without rereading unchanged bytes and refreshes on append`, `successor observeState persists and reuses antigravity-producer-logs.json under the chain root`, `Antigravity producer-log index keeps only observed conversations and rescans when another conversation is observed`, `Antigravity producer-log index fails closed without writing when a log is replaced during observation`, `Antigravity producer-log index fails closed without writing when a log is unlinked during observation`, `Antigravity producer-log index fails closed without writing when a log shrinks during observation at the size check or boundary digest`, `Antigravity producer-log index fails closed without writing when a log fails to open`, and `Antigravity producer-log index fails closed without writing when an opened log is not a regular file`. In [successor.test.mjs](../../../tools/test/successor.test.mjs), run `antigravity CLI keeps an established turn count across loss and recovery of steering verification`, `antigravity keeps established-count due reminders, CLI exit 3, one Stop continuation, and quiet replay when verification is lost at threshold` and `antigravity with an unverified producer still refuses failed identity, invalid source and wrong roots, and keeps unregistered roots quiet`. |
| Original text and incomplete sources | In [successor-instructions.test.mjs](../../../tools/test/successor-instructions.test.mjs), run `antigravity: truncated user input is restored from transcript_full.jsonl and preserves order across compaction` and the named missing companion, mismatched full record, contradictory root identity and full transcript rewrite cases. Run `antigravity: first scoped capture retries a partial companion needed only for an excluded input`, `antigravity: exhausted companion retries preserve the committed pointer and packet bytes`, and the identity-only and shared companion absence cases. |
| Reminders and re-entry | In [successor.test.mjs](../../../tools/test/successor.test.mjs), run `antigravity hooks restore context, deduplicate PreInvocation per turn, and guard Stop continuation across executionNum and continuationActive`, `antigravity PreInvocation delivers explicit observation reminders before prompt flush and after a newly due checkpoint while suppressing overlap`, `antigravity registers a fresh root and delivers its first PreInvocation reminder when the producer version is unverified`, `antigravity unverified Stop continues once before PreInvocation and once after a corroborated resumed PreInvocation without establishing due status`, `antigravity decodeHookEvent enforces identifier, root-before-event, and Stop fullyIdle guards`, and the named settlement-before-lock and legacy v1 delivery tests. |
| Install ownership and package isolation | Run `antigravity linked installer manages named hooks in ~/.gemini/config/hooks.json while preserving unrelated entries and reporting conflicts` in [install-support.test.mjs](../../../tools/test/install-support.test.mjs), plus the Antigravity shared-scope unlink refusal in [install-engines.test.mjs](../../../tools/test/install-engines.test.mjs). Run `the payload generator emits the native Antigravity lifecycle hooks at the plugin root` in [plugin-payload.test.mjs](../../../tools/test/plugin-payload.test.mjs) and `root catalogs and payload follow the hybrid release-archive and Git-backed contract` in [plugin-package.test.mjs](../../../tools/test/plugin-package.test.mjs). Run `node tools/package-plugin.mjs --check-release` for local archive and catalog parity. |
| Orca handoff | In [successor.test.mjs](../../../tools/test/successor.test.mjs), run `transfer requires yield, fresh identity, confirmation and RETIRED title; one owner resumes with new counts` for the unaccepted-transfer control. Run `partial successor observation publishes no retirement and the same transfer can retry` for the interrupted retirement boundary. |

### Disposable native scenarios

Native proof is allocated by scenario and version. Each observation is
credited only at the version, route and conditions it exercised:

| Scenario | Native evidence allocation |
| --- | --- |
| 1. Root counts and source | macOS `agy 1.5.26` ACP runs supply verified steering classification and its fail-closed controls. Retained `agy 1.5.25` observations supply root and child identification, the tool loop, interactive compaction and full-text restoration across compaction and transfer. |
| 2. Registered reminders | Both isolated 1.5.26 ACP routes supply a quiet fresh unregistered SessionStart, the attributed first registered PreInvocation before the model response, an observed due Stop and quiet re-entry. Retained 1.5.25 multi-step evidence is preserved. Degraded delivery, the changed early continuation transition, eligible duplicate Stop and pre-flush results stay at the deterministic tier. |
| 3. Package and installation | 1.5.26 strict validation of the proof payload and archive, both isolated route receipts and final local archive parity count at their actual identities. 1.5.25 concurrent native route discovery and attribution and its one observed linked-route continuation are credited. Overlap suppression and ownership rest on deterministic tests. Earlier Claude and Codex loader results stay at their observed versions. Exact final strict validation remains independently required. |
| 4. Ordinary Orca handoff | The 1.5.25 participant-owned exercise, with external chain storage and its permission prompts, and the deterministic unaccepted-transfer control are credited. An ordinary 1.5.26 Orca handoff remains unobserved. |

Interactive 1.5.26 resume and steering remain unobserved. A resumed root's
reminder is required from the first prompted PreInvocation; an idle resume
needs none. Before landing, recheck on the final tree that each earlier
receipt still applies to the paths, versions and routes it exercised.

Record the CLI, Orca, Node and package versions,
the candidate tree and the exact hook source or payload. Keep the proof in
disposable sessions with synthetic instructions. If a required native
observation cannot be obtained, retain the failed attempt and its recovery
result. Resolve the gap before landing or obtain an explicit scope decision.

1. **Root counts and source.** Start a fresh root conversation, use a tool loop
   and a native child conversation, send a mid-turn correction, then enter
   `/compact` interactively. Correlate the root and child registry identity,
   a matching producer send and SQLite step, and the completed checkpoint in
   JSONL. Observe before and after replay. The child, repeated model steps
   and steering add no root turns. The completed checkpoint adds one
   compaction. Capture a long request with truncated primary content and its
   later correction across compaction. Check exact restored text and source
   order, then verify the frozen digest and scope during transfer.
2. **Registered reminders, in each installation mode.** Use separate setups
   with the native `plugins/peer/hooks.json` route and the linked
   `~/.gemini/config/hooks.json` route. Start a fresh unregistered
   conversation and confirm its `SessionStart` returns no chain reminder.
   Register that root, resume it with a prompt, and retain the first
   `PreInvocation` event, originating hook command, chain ID, event order and
   actual injected reminder, showing it precedes the model's response. An
   idle resume needs no reminder. Attribute `Stop` separately.
   Use a multi-step turn and cross a configured limit. Verify suppression of
   repeated model-step reminders and exactly one due Stop continuation with
   a model response and eligible re-entry control. Check that an explicit
   observation uses transcript counts after any pre-flush reminder.
3. **Package and installation.** Run `agy plugin validate --strict` against
   the generated payload and locally built archive. Check the loaded hook
   definitions and exact commands in native and linked modes, including
   both active sources in an overlap control. Confirm the linked installer
   preserves unrelated settings and the protected shared scope. Verify the
   package's Claude and Codex manifests and observed loader routes with the
   two clients' own installed-package checks. The native proof records which
   setup delivered each reminder.
4. **Ordinary Orca handoff.** Launch the predecessor in a disposable task
   through Orca's normal Antigravity agent launch and cross a configured
   limit. The predecessor scopes and freezes the input, launches a fresh
   successor through the same route, checks its effective settings, and
   yields. The successor verifies its fresh root identity, the original
   text, later correction, digest and stop boundary, authors confirmation,
   and accepts. The predecessor retires. Verify STARTING, RETIRED and CURRENT titles at
   their applicable stages and the committed owner after retirement.
   Preserve the unaccepted-transfer deterministic control alongside the
   live receipt. If the candidate changes coordinator transfer behavior,
   also exercise existing Run identity and mailbox continuity.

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
