# Succession mechanics

From this skill's real directory, the package helper is
`../../tools/successor.mjs`. Run it with Node.js 22 or later. Read its
`--help` before commands. Commands print JSON except `read-sources`, which
renders the retained message bodies as text. Except for hook delivery,
exit 0 means success/not due, 3 means an active chain is due, 1 means failure
and 2 means invalid CLI syntax. Any other result is a blocker to report.

The examples use `<helper>` for that absolute path. Substitute observed values;
do not treat angle-bracket fields as literal arguments. `--session` may be
omitted when the engine exposes its current identity in the environment.

## Discovery and storage

```text
node <helper> find --engine <claude|codex|antigravity> [--session <observed id>]
node <helper> init --engine <engine> --workspace <canonical checkout or folder> --task <short task title>
node <helper> status --root <chain root>
```

`find` returns the existing chain or `null`. Initialization locates the current
root session log through the shared `tools/succession.mjs` observer. If the
engine supplies no identity, use that tool's `marker`, then in a later call
`locate --engine <engine> --marker <printed marker>`. Supply the resulting
`--session` and `--log` to initialization. Never choose a log by recency alone.

For Antigravity CLI, use engine `antigravity` and supply the established
conversation ID on subsequent commands. The observer reads the primary
`transcript.jsonl` below the conversation's `brain` directory and corroborates
the ID, parent and nesting depth with the CLI's `conversation_summaries.db`.
Use the root conversation ID. The same CLI directory can hold separate native
subagent transcripts. An unreadable registry or ambiguous path needs
reconciliation before starting a chain.

Antigravity registration and observation require working `node:sqlite`,
readable corroborating root registry data in `conversation_summaries.db`, and a
valid root JSONL transcript; if any of those checks fail, the helper refuses to
register or observe. After root identity and source checks succeed,
steering-metadata, step-match, or producer-version problems degrade turn
classification only, leaving registration, reminder delivery, compaction
counting, and JSONL capture active. Turn classification is verified for macOS
`agy 1.5.25` and `1.5.26`. The observer matches the JSONL input's conversation,
step index and timestamp to the read-only `conversations/<conversation-id>.db`
step. A unique sending record in `log/cli-*.log` establishes the producing
version for that same conversation and input second. Those producer-log
timestamps carry no timezone offset and are read in the observer's current local
zone, so a zone mismatch with the producer or a DST fall-back ambiguity can
prevent an exact match and leave new turn counts unverified while established
counts are retained. Chain observations maintain
`<chain root>/antigravity-producer-logs.json` under the chain lock as a v1 JSON
cache of eligible `log/cli-*.log` scans (storing producer versions per file and
raw wall-time send tuples only for conversations the chain has observed,
rescanning once when a new conversation is observed), never evidence of its own: unchanged files are
reused without opening them, appended files scan incrementally after verifying
head and tail boundary digests, replaced or removed files are rescanned or
pruned before matching, a corrupt, unknown-version or mismatched-directory cache
is discarded and rebuilt by a full scan, and a symlinked or non-regular index
path or uncertain live-log coverage reports turns unverified without overwriting
the index. Deleting the cache is safe; the direct `tools/succession.mjs observe`
command stays stateless without an index. SQLite metadata field 33
equal to `1` marks mid-turn steering. That input contributes its original text
from JSONL without adding a turn. Because the cache stores raw log scans rather
than per-input proof, each observation checks all non-compact explicit inputs in
the observed root history together: a single unmatched earlier input leaves new
turn observations unverified until that history can be corroborated. When the producing version, matching step, or
SQLite steering metadata cannot be verified, the chain still registers and
observes. The counts report then carries `turns.verified: false` and the reason
in `turns.unverified`; an observation outage adds no turns, keeping the turn
count at the last established verified value (or zero when none is established).
Compactions and JSONL text are still recorded. Report the unverified turn
count: an established verified turn count can still meet the turn threshold and
make succession due, while an unverified `Stop` continuation supplies no new
due evidence or transfer authority, and the compaction threshold and a
requested handoff still apply. Any other producer version, including a later
CLI update, remains unverified until its histories are checked against this
contract. Use Node.js 22.13 or later with the built-in `node:sqlite` module
available. Older Node 22 builds may require `--experimental-sqlite` or lack the
module.

Storage selection is deterministic:

- An owned Run: pass `--run-root <absolute existing run records>`. State lives
  under `control/successor/`; counts reuse `control/coordinator-counts.json`.
  Preserve the Run's existing policy by supplying its resolved thresholds.
- An ordinary task: default `--storage auto` uses
  `.peer-skills-and-workflows/successions/<chain-id>/` when `.peer-skills-and-workflows/` already
  exists, is a plain directory and is wholly untracked and ignored. A conflict
  is reported; nothing is untracked or silently redirected.
- When local storage is absent, or with `--storage external`, records live at
  `<machine base>/successions/<chain-id>/`. `machineBase` in
  `tools/lib/paths.mjs` owns the platform mapping. On macOS this is under
  `~/Library/Application Support/PeerSkillsAndWorkflows`. It is retained state beside
  `scratch/`, never inside scratch.

The helper also writes a small session-to-root pointer under
`<machine base>/successions/sessions/`. Hooks use it to find the one chain for
their exact engine/session, without reading unrelated workspaces. This index
contains no continuation content. An inaccessible application-storage location
is a setup failure to report, not a reason to put durable state in a temp dir.
`register` repairs a missing pointer for the recorded owner or confirmed
successor. It does not reset counts or claim another owner's chain.

`state.json` and the session pointers are version 1 formats owned and validated
by `tools/lib/successor.mjs`; counts keep the existing observer's v1 format.
Do not edit these JSON records by hand. Unknown versions and corrupt state
require restoration/reconciliation; the helper refuses to replace them with
empty state. A `.lock` means another mutation may be running. It records only
a PID; establish the creating host and process separately before recovering
an abandoned lock. If those facts are unknown, report the blocker; never delete
the lock just because a command timed out. These locks serialize file updates; they
do not fence an agent from editing task files.

## Check, change and finish

```text
node <helper> observe --root <root> --engine <engine>
node <helper> policy --root <root> --engine <engine> --turns 25
node <helper> disable --root <root> --engine <engine>
node <helper> complete --root <root> --engine <engine>
```

Both thresholds accept positive safe integers; use `--compactions` for the
other limit. Repeated initialization preserves policy. Counts come from root
session logs, deduplicate events and retain historical sessions. A truncated
already-established log can remain a lower bound; an unrecognizable log is an
error. A partial concurrent log write is refused: re-observe after it settles,
and report persistent failure. Disabled/completed chains keep their records.

## Original instruction evidence

After initialization, inspect the recorded owner's root log to establish where
this task begins. Use line 1 only when the entire session belongs to this task.
The scope rationale records that judgment; the helper does not infer task scope.

```text
node <helper> capture --root <root> --engine <engine> --from-line <first task line> --scope <why this range belongs to the task>
node <helper> capture --root <root> --engine <engine>
node <helper> source-index --root <root>
node <helper> read-sources --root <root>
node <helper> read-sources --root <root> --generation <n> --entry-id <indexed id>
node <helper> read-sources --root <root> --generation <n> --limitation-id <indexed id>
node <helper> reconcile-source --root <root> --engine <engine> --generation <n> --limitation-id <indexed id> --resolution-file <record>
```

The first capture in each generation requires its boundary and rationale.
Later captures extend that range without replacing earlier messages. A boundary
set too late can be moved earlier with `--from-line` and a new `--scope` rationale;
it cannot move later and discard evidence. Each widening retains the former
boundary, rationale and source digest. Inspect the excluded-entry count before
accepting the boundary; it is a cue to check scope, not proof of an omission.
Original text is retained separately from interpretation in
immutable `instructions/<sha256>.json` records. `state.json` names the current
record; a failed publication cannot replace that pointer with partial evidence.
Source records are v1, owned by `tools/lib/successor-instructions.mjs`.

The adapters retain Codex user `response_item` text, Claude user messages and
queued-command steering, and Antigravity's explicit user request body. They
exclude structurally identified tool results, meta messages and compaction
summaries. Determine authority and addressees from the original task context.
Channel labels identify where a message appeared, and hashes verify byte
identity.

Antigravity retains original requests and steering in their observed order. When
the primary record marks its content truncated, the helper joins the record to
`transcript_full.jsonl` by native step identity and checks its matching fields.
The capture retains both contributing file prefixes. A changed prefix or an
inconsistent snapshot leaves the last committed capture intact. The helper
retries a partial final record against fresh bytes and reports unresolved text
through source limitations. Reconcile those limitations before
preparing a transfer.

Claude entries retain their parent and captured instruction ancestry. Branches
or unresolved ancestry are limitations, not a reconstructed active conversation.
At a Claude compaction boundary, the adapter follows its recorded logical
parent. For manual compaction it also preserves the original `/compact` prompt
when the summary's prompt identity and the sole user child of that logical
parent agree. Summary prose supplies no instructions. Missing or conflicting
links remain limitations. Refreshing a capture retains earlier limitations and
their reconciliations even when this adapter can now trace the edge.
Codex `thread_rolled_back` markers likewise require reconciliation; their dropped
turns cannot be interpreted as ordinary later amendments. The adapter preserves
ambiguous text as evidence instead of guessing which permission remains active.
An active development capture made before the Claude ancestry fields were added
can be refreshed from its unchanged root log. The new record names the earlier
source digest in `lineageEnrichedFrom`; original text and old blobs are preserved.
Retired generations stay as originally recorded and are not retroactively
certified by this enrichment.

The index names each generation, scope, source line, event identity, byte size
and limitations; it omits message text. `read-sources` returns message bodies
literally alongside their provenance and limitations. Read that output before
summarizing instructions; if a tool truncates it, retrieve the missing entries
through indexed selections. `sources` retains the JSON interface for structured
processing; its message bodies are arrays named `texts`. Reading IDs, sizes or
hashes alone does not inspect retained instructions. Read large records in indexed selections without silently
discarding text; all captured text remains available. Retired generations are
carried unchanged and need no further access to retired logs. Current log
prefix changes, missing root identity, truncation, malformed records and
unsupported input remain explicit errors or limitations. Non-text input is not
archived by this text adapter; a capture containing it cannot establish complete
instruction evidence. Each indexed limitation needs a separate reconciliation
before preparation. This version does not repair
missing earlier-generation sources automatically.

While the chain is active, write a resolution record for `reconcile-source`.
Name the indexed limitation, accessible supporting evidence, what remains
unknown, and the next permitted action. Record recovered instruction content
with its original source, or explain with evidence why the input supplies no
task instruction. Retain supporting artifacts at the chain root when their
original location is disposable. If a critical gap remains unresolved, say so
and restrict the successor to obtaining clarification; recording a reconciliation
does not lift that restriction. Do not mark a limitation resolved merely to
make the command succeed.

The helper appends the resolution text, its digest, recording owner and time as
an `agent-assessment`. It preserves the raw limitation and all prior assessments;
the successor reads both and reconciles later assessments in order. The helper
checks references and byte identity, not whether the explanation is correct or
an operator actually authorized its proposed action. This command neither
changes ownership nor recovers an already frozen transfer.

`prepare` refreshes the current capture and freezes its bytes beside the handoff
as `instructions.json`, and records the handoff text's digest too. Both are
checked at yield, accept and retire. The launch brief passes the source path and digest. The
successor reads it first and records the digest and the source entries governing
its next action in `confirmation.md`; `accept` verifies byte identity and the
digest acknowledgment, not the truth of the agent's interpretation. `yield` and
`retire` also check for new predecessor input after the freeze. Such input
requires reconciliation of the existing transfer, not a new nonce or silent
reuse of a stale confirmation.
Use [amend a frozen transfer](#amend-a-frozen-transfer) for post-freeze input;
`capture` and `reconcile-source` remain active-only operations.

## Hook reminders

The three hooks reach an engine from one installation source. Before checking
or adding hooks, establish the source for the engine running this session from
the path it loaded this skill from and that engine's installation records.
The [installation guide](../../../docs/installation.md) owns both modes,
their settings locations and repair. Plugin manifest files do not establish
that the plugin is installed or enabled: a development checkout contains them
too.

- **Plugin:** the engine loaded this skill as `peer:successor` from its `peer`
  plugin installation and reports `peer@peer` installed and enabled: in Claude
  Code, through `claude plugin list --json`; in Codex, through
  `[plugins."peer@peer"]` in its `config.toml`; in Antigravity, through
  `agy plugin list --json`. Antigravity reads the installed plugin's root
  `hooks.json` and runs its relative helper command from that plugin's directory.
  Skip the linked installation checks. Do not run
  `tools/install.mjs link` or merge a `hook-config` fragment: either adds a
  second copy of each hook. Where the engine exposes the hooks it discovered,
  confirm that the engine's lifecycle commands come from that plugin installation.
- **Linked:** the engine loaded this skill through a link in its personal skill
  directory that resolves to a checkout. That checkout's
  `node tools/install.mjs link workflow` installs the hooks in each engine's
  user settings, `check workflow` checks their definitions and
  `unlink workflow` removes only installer-owned entries. For Antigravity the
  named group is `peer-successor` in `~/.gemini/config/hooks.json`. Use
  `--engine antigravity` to check that route separately when the other engines
  use different installs. Resolve package reference and current-engine checks
  before testing delivery.
- **Neither:** use the manual fragment below.

If both the plugin and a linked `workflow` set supply hooks to the same engine,
report the [overlap](../../../docs/installation.md#overlap) and change neither
installation. If the source cannot be established, report what is missing and
continue explicit checks. Installation does not establish human trust or live
delivery.

```text
node <helper> hook-config --engine <engine>
```

This prints a configuration fragment, changing no settings. Claude and Codex
use `SessionStart`, `UserPromptSubmit` and `Stop`. Antigravity uses
`SessionStart`, `PreInvocation` and `Stop`. Each handler reads a JSON event
from stdin. Use the fragment only when neither installation supplies the hooks. Inspect
the host's discovered hooks first, since multiple configuration layers can run
the same command. Merge the entries into the host's supported hook
configuration, preserving every unrelated hook and avoiding duplicate commands.
Use the current engine documentation and effective settings to locate that file:
[Codex hooks](https://learn.chatgpt.com/docs/hooks),
[Claude Code hooks](https://code.claude.com/docs/en/hooks), and
[Antigravity hooks](https://antigravity.google/docs/hooks/).
Every source's hooks are session-scoped by the pointer lookup: unregistered,
disabled and completed sessions return no instructions.

For a linked Git worktree, verify the discovered hook's source path as well as
the active config layer. Codex can read ordinary settings from the worktree
while resolving project hooks from the main checkout; a loaded worktree config
does not prove its adjacent hooks were discovered. Check the installed runtime
before choosing a destination. A main-checkout hook can affect other worktrees,
so do not redirect installation there without authority covering that scope.

Only configure hooks within the operator's setup authority. Codex requires
the human to trust each new or changed non-managed hook definition, including
the plugin's, through `/hooks`; never bypass that trust. Claude may require
reloading the session's settings or starting a new session after installing
the plugin. Prepare the exact fragment before requesting a manual setup action.
Verify a real event reaches the helper and returns the chain reminder before
claiming delivery works. An isolated synthetic hook test establishes protocol
behavior, not that the live host loaded the configuration.

Claude and Codex use `SessionStart` and `UserPromptSubmit` to restore context.
Their `Stop` uses `stop_hook_active` to prevent repeated continuation.
Antigravity `SessionStart` fires when a conversation starts. Do not rely on
it after a resume, where tested CLI versions did not fire it: a registered
root's reminder after resume arrives from the first `PreInvocation` of the
next prompt, before the model proceeds. A resumed conversation left idle
receives no reminder.
Antigravity `PreInvocation` suppresses repeated model steps and overlapping
deliveries for the same first-invocation boundary, while delivering the explicit
observation reminder on a corroborated fresh first invocation before its prompt
flushes, while turn observation is unverified, or after a newly observed due
checkpoint without a covered reminder.
Antigravity `Stop` checks `continuationActive`, `executionNum` and `fullyIdle`.
It requests at most one continuation per corroborated boundary at a due or
unverified stop, falling back conservatively to the last continued turn when
no later boundary is corroborated. A continuation for an unverified observation
supplies no new due evidence or transfer authority.
In Antigravity CLI, inspect `/hooks` and check the command path against the
loaded installation. For a delivery check, leave one source enabled in a
disposable profile, resume the registered root conversation with a prompt,
and verify the actual reminder and its chain ID in that prompt's first
`PreInvocation` response. A matching group name alone can
still load two handlers. Verify delivery again after changing sources.
No hooks launch agents or mutate the task. Persisted counts remain sourced
from the session log, so a hook replay never increments them. The host may fire
a prompt or compaction hook before recording that event. A not-due reminder
therefore requests an explicit `observe` check before task work; it is not
permission to continue based on the earlier count. No elapsed-time wait or
hook event alone proves that the log has caught up. If a required observation
remains unavailable, report it under the explicit-check rules above. Hooks and
explicit checks share the lock; a concurrent-write error is reported, not zeroed.

The generated command quotes executable and helper paths for POSIX shells or
Windows command shells. It refuses unsafe Windows metacharacters instead of
emitting an ambiguous command. Check the runtime's actual shell when installing
on Windows; an adapter test on another OS does not establish that integration.

## Transfer commands

Capture the task's source instructions and write `continuation.md` first, then:

```text
node <helper> prepare --root <root> --engine <predecessor engine>
node <helper> yield --root <root> --engine <predecessor engine> --nonce <nonce>
node <helper> accept --root <root> --engine <successor engine> --nonce <nonce>
node <helper> retire --root <root> --engine <predecessor engine> --nonce <nonce> --retired-title <verified RETIRED title>
```

`prepare` freezes the continuation record under `handoffs/<nonce>/handoff.md`
inside the chain root and returns exact UI titles. It does not launch anything.
Between `yield` and `accept`, the successor verifies continuity and writes
`confirmation.md` beside that handoff. Confirmation includes actual Orca
handles, settings and visible titles, plus Run ownership checks for a coordinator.
The helper checks phase, nonce, distinct fresh session identity and presence of
confirmation; the agents must verify the facts in that confirmation.

The predecessor verifies its exact `RETIRED` title before `retire`; the helper
requires that title as an explicit attestation. Retirement observes the new
session before atomically committing its owner/generation and `lastRetirement`
metadata in `state.json`. That committed metadata contains the nonce, generation,
both identities, title and timestamp. `retirement.json` is a derived receipt,
written afterward; its existence alone never proves transfer.

After an error, inspect `status`. If the matching retirement is committed, the
same predecessor may repeat `retire` with that nonce and exact title to recreate
the receipt; this does not change ownership or restore task authority. If state
still shows the confirmed transfer, resolve the reported failure and retry the
same transfer. Counts reporting follows the committed owner even if a new-session
observation persisted before a failed state commit. Never manually fabricate a
commit from an older receipt. A disappeared predecessor still requires ownership
reconciliation; this receipt retry does not authorize a successor to retire it.

The successor checks the committed owner, generation and nonce through `status`
before applying and verifying its `CURRENT` title. Older records without
`lastRetirement` cannot establish this new completion check; report the gap for
reconciliation. Neither a recorded title nor a confirmation file independently
proves actual UI or runtime state. Preserve those observations with the handoff.

## Amend a frozen transfer

The live recorded predecessor may amend `prepared`, `yielded` or `confirmed`
transfers. Read `status` and retain the same nonce and participants. Revision 0
is the original freeze; absent revision fields in older records mean 0.
`transfer.revision` identifies current evidence, and `acknowledgedRevision`
identifies the successor's latest acknowledgment. A confirmed amendment stays
confirmed and cannot reopen cancellation or successor selection.

Write a new amendment JSON file outside the frozen artifacts:

```json
{
  "version": 1,
  "action": "amend-transfer",
  "chain": "existing-chain-id",
  "nonce": "existing-transfer-nonce",
  "generation": 1,
  "expectedRevision": 0,
  "assessment": "Attributed assessment of the new input and its effect on continuity.",
  "nextAction": "The next action permitted by the retained instructions.",
  "limitationAssessments": []
}
```

Use the predecessor's current generation and the revision from state. For each
new source limitation, add `{limitationId, text}` to `limitationAssessments`.
A new limitation is not in any committed index yet. Submit the amendment first;
its rejection names each unassessed limitation's generation, source line, ID and
reason. Inspect that original input before writing its assessment.
The text names supporting evidence, remaining uncertainty and the permitted
action; a critical unresolved input keeps the task waiting. The helper retains
these as predecessor assessments bound to the nonce and new revision, without
removing the raw limitations. Input with only a limitation, such as an image
without text, still requires assessment. It is not discarded as an empty message.

```text
node <helper> amend-transfer --root <root> --engine <predecessor engine> --nonce <nonce> --expected-revision <current revision> --record-file <absolute amendment JSON>
node <helper> reconfirm --root <root> --engine <designated successor engine> --nonce <nonce> --revision <current revision> --expected-acknowledged-revision <previous acknowledgment>
```

The amendment captures the complete append-only source extension. Read the
returned source and its new entry and limitation IDs; if capture rejects a
prefix change or malformed log, preserve the evidence and report that blocker.
Never repair it by deleting captured instructions. New revision files are
`handoffs/<nonce>/revisions/<n>/instructions.json` and `record.json`, backed by
immutable source blobs. The original handoff, instruction freeze and earlier
revision files remain unchanged.

In `prepared`, proceed to yield after the amendment. In `yielded`, the successor
reads the revised evidence and writes the initial `confirmation.md` beside the
handoff before `accept`. In `confirmed`, the pinned successor writes
`revisions/<n>/confirmation.md` and runs `reconfirm`. Name the current source
digest and every new entry and limitation ID since the previous acknowledgment.
For each, record an attributed disposition—routine delivery, instruction or
unresolved-waiting—and the next permitted action. Inspect the underlying evidence;
the helper checks digest/ID presence and retained byte identity, not the truth
of the disposition or the authority of a user-channel message.

An exact committed amendment retry uses the same record bytes and expected
revision; an exact reconfirm retry uses the same revision and expected prior
acknowledgment. These return committed state without another transition, even
if later log input exists. Later input still requires a new amendment before
retirement. Keep confirmation bytes unchanged after acknowledgment.

Publication stages artifacts before atomically publishing state. If interrupted,
inspect `status`, then retry the same operation. Uncommitted staging artifacts
and an unreferenced published revision are retained; a retry moves the latter
aside before publishing a new capture. Such artifacts grant no authority.
Do not delete them or edit state to manufacture a commit. Changed records cannot
reuse a committed operation. `retire` and `finish-transfer` require current-source
integrity, current acknowledgment and unchanged retained confirmations.

`status` includes `transfer.next` with the next actor and command by phase:
predecessor/yield, successor/accept, successor/reconfirm for a pending confirmed
revision, or predecessor/retire once acknowledged. Cancelled transfers name
predecessor/resume-cancelled. This is phase guidance, not a source-integrity,
liveness or Run-ownership check; each operation retains its preconditions.

The regression fixtures exercise both source adapters and helper CLI with the
reported counted mailbox wake and installed notice templates. They do not
establish live Orca or Claude delivery behavior. The reported failure used
`20a1ffed`; the decision review found the inspected successor files unchanged at
`47921d6`. That comparison does not identify an introducing commit or prove
all intervening runtime versions affected. For a live verification, use a
separately authorized test Run with pending worker result and question deliveries,
retain runtime versions and message IDs, exercise amendments around each transfer
phase, and verify one successor, the same Run and one ownership commit. Report
that evidence separately from fixture results.
