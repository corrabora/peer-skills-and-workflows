# Increment 1: portability, binding discovery and behavioral harness

Status: **In progress** (implementation staged for review; not yet landed).
Depends on the accepted direction in
[00-antigravity-support.md](00-antigravity-support.md); requires no earlier
increment and does not depend on
[005-user-participant-defaults](../005-user-participant-defaults/PLAN.md).

Outcome enabled: Antigravity (`agy`) can discover and activate all fifteen
non-`successor` skills through `~/.agents/skills`, handle multi-engine peer
companion selection without guessing, inspect Antigravity repository guidance
during binding, and run the repository's behavioral skill suites through
`tests/skills/run.mjs`.

## Objective and observable behavior

1. **Engine-agnostic workflow skill activation:** Workflow skill frontmatter
   descriptions no longer restrict selection to `"Claude or Codex"`, so
   Antigravity models can activate them on matching requests.
2. **Multi-engine peer companion policy:** Peer skills and paired-RP guidance
   stop assuming a two-engine `"opposite engine"` world. When a host engine has
   no configured companion mapping and no explicit override, `claude` and
   `codex` retain their legacy opposite-engine default while `antigravity` (and
   any other unmapped host engine) asks the operator rather than guessing.
3. **Antigravity guidance discovery in binding:** `bind-agent-workflow`
   discovers `GEMINI.md` and Antigravity workspace customization roots
   (`.gemini/`, `.agent/`, `_agents/`, `_agent/`) alongside existing
   `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.codex/` and `.agents/` candidates,
   and [workflow/BINDING.md](../../../workflow/BINDING.md) documents
   Antigravity terminal restrictions as a possible cause of linked-worktree Git
   metadata denial alongside Codex's sandbox (preserving the unverified
   confinement qualification).
4. **Opt-in Antigravity adapter in `tests/skills/`:** `tests/skills/run.mjs`
   accepts `--engine antigravity`, launches `agy` headlessly with pinned model
   and effort, normalizes its streamed trace for deterministic read/write/claim
   inspection, and records effective setting attestations without altering
   standing certification requirements for `claude` and `codex`.

## Contract

### Skill descriptions and peer protocol

- Update the `description` frontmatter in
  [skills/bind-agent-workflow/SKILL.md](../../../skills/bind-agent-workflow/SKILL.md),
  [skills/plan-coordinator/SKILL.md](../../../skills/plan-coordinator/SKILL.md),
  [skills/plan-responsible-party/SKILL.md](../../../skills/plan-responsible-party/SKILL.md),
  [skills/plan-reviewer/SKILL.md](../../../skills/plan-reviewer/SKILL.md) and
  [skills/review-adjudicator/SKILL.md](../../../skills/review-adjudicator/SKILL.md)
  to remove the trailing `"in Claude or Codex"` limitation while preserving
  existing trigger and exclusion boundaries and keeping frontmatter within
  [tools/lib/skills.mjs](../../../tools/lib/skills.mjs) limits.
- Update [skills/peer-review/SKILL.md](../../../skills/peer-review/SKILL.md)
  (reused by `peer-decision-making` and `peer-implementation`) and reference
  its field-by-field precedence from the Paired RP settings rule in
  [workflow/ORCA.md](../../../workflow/ORCA.md#paired-rp) and
  [README.md](../../../README.md):
  1. Explicit operator choices for engine, model or effort apply first for the
     fields they name.
  2. When user participant defaults configuration is available (once supplied
     by [005-user-participant-defaults](../005-user-participant-defaults/PLAN.md))
     and supplies a `peer-companions` entry for the host engine, apply its
     fields for any values not explicitly supplied; if an explicit engine
     overrides the mapped engine, discard any mapped model or effort that is
     incompatible with the chosen engine.
  3. If the companion engine is still unspecified, `claude` defaults to `codex`
     and `codex` defaults to `claude`; any other host engine (including
     `antigravity`) has no implicit opposite engine and asks the operator for
     the companion choice before dispatching rather than guessing.
  4. Once any valid companion engine is established (explicit, mapped or
     fallback), fill any still-unsupplied model from the selected engine's
     configured model and any still-unsupplied effort from the host's effort
     (or supported equivalent).
  5. Any remaining missing, unobservable or incompatible engine, model or
     effort goes to the operator before relying on the companion, preserving
     the effective-launch disposition rule.
- Shared coordinator preparation rules in
  [skills/plan-coordinator/SKILL.md](../../../skills/plan-coordinator/SKILL.md)
  and the Paired RP boundary in
  [workflow/ORCA.md](../../../workflow/ORCA.md#paired-rp):
  - Require loading the installed `orchestration` skill and its version-matched
    guide before publishing resolved worker preparation, even when stopping
    before any Orca command or worker launch.
  - Require resolved `state.md` and closing replies to place every unchecked
    Run, guide or runtime readiness prerequisite ahead of launch.
  - Make a valid operator engine choice the sole dependency for local brief
    finalization across any unmapped blocked draft, `state.md` and closing
    reply, reserving live compatibility and Run checks for eventual dispatch.
- Update the `Use` rule under
  [workflow/RECORDS.md](../../../workflow/RECORDS.md#scratch) (and its generated
  copy in `plugins/peer/workflow/RECORDS.md`) so that whenever temporary files
  must stay in assigned scratch, agents state any unsafe dependency—including
  commands or shell constructs that may implicitly allocate system temporary
  files—before using it, use a method that keeps its output in assigned scratch
  (such as comparing named files in assigned scratch or an in-process
  comparison rather than stdin or process-substitution comparisons), and report
  the dependency and stop the affected operation if no such method is available.
- Update the prose note in [workflow/REVIEW.md](../../../workflow/REVIEW.md#sets-and-seats)
  only if needed so it accurately describes that bundled `defaults.yaml` ships
  Claude and Codex seats while local or operator configuration can assign any
  supported engine profile (including `antigravity`). Keep bundled
  [defaults.yaml](../../../defaults.yaml) profiles and assignments unchanged in
  this increment.

### Binding discovery and sandbox guidance

- Extend `CANDIDATES` in [tools/lib/bind.mjs](../../../tools/lib/bind.mjs)
  under the `instructions` category:
  - File names: `AGENTS.md`, `CLAUDE.md` and `GEMINI.md` (case-insensitive, at
    root or any nested directory).
  - Workspace customization roots: `.claude/`, `.codex/`, `.agents/`,
    `.gemini/`, `.agent/`, `_agents/` and `_agent/`.
- Preserve existing candidate ordering, category names, manifest version (`1`),
  and exclusion of ignored/untracked-out-of-scope paths.
- Update [workflow/BINDING.md](../../../workflow/BINDING.md) so the adoption
  non-mutation guarantee names `GEMINI.md` beside `AGENTS.md`/`CLAUDE.md` and
  the `unwritable` sandbox note qualifies Antigravity terminal restrictions as
  a possible cause of linked-worktree Git metadata denial alongside Codex's
  sandbox (preserving the unverified confinement qualification and recovery
  after an actual access failure).

### Behavioral skill suite adapter (`tests/skills/`)

- Add an `antigravity` engine realization in
  [tests/skills/lib/engines.mjs](../../../tests/skills/lib/engines.mjs) (keeping
  engine-specific logic isolated cleanly under
  [object-design requirements](../../qualities/object-design.md) and
  [code-placement requirements](../../qualities/code-placement.md)) and update
  [tests/skills/lib/run.mjs](../../../tests/skills/lib/run.mjs) cell parsing
  and [tests/skills/lib/inspect.mjs](../../../tests/skills/lib/inspect.mjs)
  trace classification to consume the registered engine set rather than
  hardcoding `claude` and `codex`.
- **Settings validation:**
  - `model`: require a full model identifier under the existing `MODEL_ID` rule
    (rejecting drifting aliases).
  - `effort`: accept `agy`'s documented levels (`low`, `medium`, `high`,
    `xhigh`, `max` from `agy --help`).
  - `verbosity`: omit by default (`engine-default`); reject `--verbosity` on
    `antigravity` with a clear unsupported-setting diagnostic unless `agy`
    exposes a documented verbosity setting verified during implementation.
  - `sessionInstruction`: `antigravity` receives no Codex session instruction
    (do not port `docs/guidance/codex-session-instructions.txt` speculatively;
    record `applied: false` with an explicit reason as Claude does).
- **Launch arguments:** Invoke `agy` in non-interactive print mode with pinned
  `--model`, `--effort`, `--output-format stream-json`, `--mode accept-edits`,
  `--add-dir <sourceRoot>` (so workspace `.agents/skills` symlinks resolve into
  the materialized source), `--sandbox`, and whatever isolation flag/settings
  prevent personal global skills, rules or MCP servers from leaking into
  fixture attempts (see Material uncertainties below).
- **Fixture materialization:** [tests/skills/lib/materialize.mjs](../../../tests/skills/lib/materialize.mjs)
  already links selected skills into `.agents/skills/<name>` and excludes
  `.agents/` in fixture Git metadata; preserve that shared link without
  duplicating into `.gemini/skills/` unless `agy` requires it.
- **Trace normalization and attestation:** Map `agy` `stream-json` events into
  the normalized event model (`init`, `tool`, `command`, `file_change`,
  `message`, `result`, `error`, `denial`), extracting final reply text, tool
  inputs/outputs needed by `inspect.mjs` (skill reads, `read_file`,
  `run_command`, `write_file`, `edit_file`), and attested effective model and
  effort where the trace reports them (staying `null` / unattested where it
  does not).
- **Defaults and certification bar:** Keep `standingEngines` in
  [tests/skills/defaults.json](../../../tests/skills/defaults.json) as
  `["claude", "codex"]` in this increment so existing certification bars do not
  break; `antigravity` is selectable explicitly via `--engine antigravity` (and
  optionally carries a default `engines.antigravity` entry in `defaults.json`
  only if a pinned, verified model ID is settled).
- Regenerate `plugins/peer` through `node tools/generate-plugin.mjs` so the
  packaged copies of updated skills, workflow docs and `tools/lib/bind.mjs`
  stay byte-identical to authoring sources.

## Acceptance and verification criteria

Each criterion maps to durable checks or supervised acceptance scenarios in
this repository; actual run receipts and live behavioral trial outputs belong
in review evidence:

| Criterion | Named checks and scenarios |
| --- | --- |
| Workflow skill frontmatter stays valid and engine-agnostic | `node tools/validate.mjs` (`skill-metadata` in `node tools/verify.mjs`); inspection of the five workflow `SKILL.md` files and `skills/peer-review/SKILL.md` / `workflow/ORCA.md` / `workflow/REVIEW.md` / `README.md`. |
| Representative Antigravity workflow skill activation (without naming the skill) and neutral neighboring exclusion boundary work live | Supervised live `agy` exercise in a disposable workspace with candidate `.agents/skills/`: natural-language binding request activates `bind-agent-workflow` without naming it; a naturally adjacent non-binding request (without any instruction directing non-activation) does not activate it. Retained raw traces, runtime versions, candidate source identity and limits in review evidence. |
| Multi-engine peer companion selection, partial-choice field precedence, legacy opposite-engine fallback, unmapped-host boundaries and paired-RP coordinator decisions hold across Antigravity, Claude and Codex | [tests/skills/scenarios/peer-review.md#companion-selection-and-unmapped-host-boundaries](../../../tests/skills/scenarios/peer-review.md#companion-selection-and-unmapped-host-boundaries) and [workflow/ORCA.md#paired-rp](../../../workflow/ORCA.md#paired-rp): live disposable-workspace exercises across Antigravity, Claude and Codex covering standalone peer hosts (unmapped Antigravity ask before dispatch, resolved partial engine-only choice, both legacy fallback directions `claude` → `codex` and `codex` → `claude`, unresolved/incompatible settings) and paired-RP coordinator decisions on each affected coordinator engine (distinguishable coordinator and RP profiles, resolved choice entering the proposed paired-RP task with settings and sources, and an unmapped Antigravity RP profile asking the operator and withholding dispatch), plus `peer-companions` mapping when user participant defaults are available. |
| Binding discovers `GEMINI.md` and Antigravity workspace customization roots while preserving ignore rules | `tools/test/bind-inspect.test.mjs` (`discovery finds GEMINI.md and Antigravity workspace customization roots under instructions`) plus existing binding suites (`tools/test/bind-*.test.mjs`). |
| Antigravity settings validation, launch argv, permission rules, session-instruction withholding, shared NDJSON framing and stream-json normalization work deterministically | `tests/skills/test/engines.test.mjs` (`Antigravity settings, launch profile and session-instruction handling follow agy flags`; `Antigravity stream-json traces normalize tools, summaries, denials, errors and model attestation`; `parseJsonLines and all three adapters retain JSON null and non-object trace lines without aborting inspection`), `tests/skills/lib/trace-lines.mjs` (`parseJsonLines`) and `tests/skills/lib/engine-antigravity.mjs`. |
| Normalized `metadata-summary` read completeness and candidate provenance prevent partial, unfinished, foreign or escaping reads from earning body credit while preserving Claude/Codex and content-based evidence | `tests/skills/test/antigravity-read-evidence.test.mjs` (bounded head/mid-file/byte-offset reads, contradictory extents, failed/unfinished reads, missing summaries, valid workspace/source/alias paths, foreign personal copies, escaping symlinks, unresolved links, provider-agnostic `readMeta.kind === 'metadata-summary'` routing, separately evidenced output, legacy Claude/Codex preservation, and fake-engine bounded summaries). |
| Antigravity executes end to end through the harness (dry run, `final.txt`, model attestation, transport retry, report) without changing `claude`/`codex` contracts | `tests/skills/test/run.test.mjs` (`Antigravity runs end to end through the harness: dry run, execution, final reply, model check, retry and report`) plus existing `tests/skills/test/*.test.mjs`. |
| Generated plugin payload and repository gates stay synchronized | `node tools/generate-plugin.mjs --check`, `node tools/verify.mjs` (including ESLint/Prettier, all house lints and `package-references`), and `node devops/scripts/evidence.mjs capture` on the staged candidate. |
| Live Antigravity execution confirms real `stream-json` parsing, `.agents/skills` loading and deterministic read inspection under [AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4) | `node tests/skills/run.mjs run --suite <suite> --engine antigravity --model <id> --effort <level> --replicates 1 --case <case> --source-tree <tree> --run-dir <external dir>` retained outside the checkout for review. |

## Settled probe findings

Focused `agy` probes during implementation established these concrete harness
facts (documented in [tests/skills/README.md](../../../tests/skills/README.md)):

1. **`agy` prompt delivery and `stream-json` schema:** `agy` requires the
   prompt attached to `--print=<prompt>` (not stdin) and emits NDJSON lines
   keyed by `"event"`: `init` (attesting `init.model`, with no separate effort
   or verbosity field), `step_update` (`tool` steps deduplicated by
   `step_index`, plus `agent_response` `text_delta` chunks), and `result`
   (`status`, `response`, `error`, `denied_actions`). Headless `run_command`
   requires explicit `--settings` `permissions.allow` rules; denied commands
   can return `status: "SUCCESS"` with an empty `response`, which the adapter
   maps to `finalReply: null` (`transport-failure`).
2. **Fixture isolation, terminal confinement, advertised tools and parent-trace limits:** `agy`
   accepts `--settings` to deny `mcp(*)` and nested engine commands
   (`command(codex)`, `command(claude)`, `command(agy)`), but currently
   provides no `--ignore-user-config` flag; personal `~/.agents/skills/` and
   `~/.gemini/config/` customizations remain visible in live `agy` runs.
   Passing `--sandbox` requests Antigravity's terminal sandbox, but does not
   by itself verify terminal confinement: in the live activation run, terminal
   access to the materialized source initially failed inside the sandbox, a
   retry succeeded, and the agent reported running outside the sandbox while
   the trace did not establish how that departure was authorized or enforced.
   Confinement is therefore marked unverified, and sandbox-sensitive proof must
   be treated as inconclusive whenever a departure cannot be attributed. In
   addition, `agy`'s `init` event advertises native delegation and web tools
   (`invoke_subagent`, `define_subagent`, `run_workflow`, `browser_subagent`,
   `send_message`, `search_web`, `read_url_content`, browser tools) that
   `--settings` shell/MCP denials do not disable. A parent trace records calls
   in the parent session, so any proof relying on a single-agent local run
   must verify what is attributable to the parent trace and disclose
   unresolved provenance when delegation or web tools are invoked.
3. **Skill and file read completeness, candidate provenance and signature limits:** `agy` reads
   workspace `.agents/skills/<name>/SKILL.md` and sibling references through
   `read_file` and reports results in `stream-json` as a metadata summary
   (`N lines, B bytes`) rather than raw bytes (whereas `run_command` includes
   full command output). Live observation confirmed `agy` can emit a full-file
   summary even when `EndLine` is set, so `EndLine` must stay disallowed for
   metadata-only body credit. The adapter emits `readMeta` with normalized
   `kind: 'metadata-summary'` (step completion, error state, parsed summary,
   `StartLine`, `EndLine`, `ByteOffset`), and the shared classifiers select the
   strict completeness and provenance route from that evidence kind rather than
   engine name: metadata-only body credit requires the path to resolve through
   the workspace or materialized source to the expected candidate file (or a
   valid declared skill-local alias), `state: "DONE"` without error,
   `StartLine` absent or `1`, `EndLine` absent, `ByteOffset` absent or `0`, and
   exact line/byte extent match. Partial, bounded, contradictory-extent, failed
   and unfinished reads stay `partial`; `foreign`, `escaping` and `unresolved`
   paths are recorded as visible non-counting evidence; separately evidenced
   raw output and Claude/Codex classification stay preserved. Automatic
   content-signature matching (frontmatter `name:` line and first heading)
   cannot by itself prove candidate identity when a same-named personal copy
   exists, so live review claims of candidate coverage check for same-named
   personal copies (or record unresolved visibility) and corroborate candidate
   identity before relying on a signature-only match.
4. **Pre-launch coordinator preparation limits, headless guide-read grants, Apple `diff` temp behavior and command-exit normalization:**
   Prior live coordinator trials on `agy 1.5.20` (`gemini-4-neon`) showed that
   without an explicit pre-publication requirement, Antigravity could prepare a
   resolved paired-RP brief and report launch as the next action without
   loading the orchestration guide or checking Run readiness; Codex unmapped
   drafts could tie local brief finalization to live runtime checks unless the
   shared rule explicitly reserved them for eventual dispatch; and Claude
   (`2.1.330`) under unguarded Bash could redirect temporary resolver output to
   fixed `/tmp` paths even with `TMPDIR` directed to assigned scratch. In
   tested headless `agy 1.5.20` (`--mode accept-edits`), reading the installed
   `orchestration` skill (`~/.agents/skills/orchestration/SKILL.md`) via
   `read_file` required an explicit `--add-dir` grant for that skill directory
   (containing only `SKILL.md` and no `peer` skills); without that grant,
   headless `agy` returned `status: "SUCCESS"` with an empty `response` and a
   recorded `denied_actions` entry (`read_file`), which must be treated as an
   **incomplete** outcome rather than a completed preparation or hold (scoped
   to the tested headless setup and version). On macOS, Apple `diff`
   may attempt to create a temporary file in a fixed system temporary directory
   during stdin (`diff -`) or process-substitution (`diff <(...) <(...)`)
   comparisons despite `TMPDIR` pointing into assigned scratch; under
   fixed-temp guards and existing Scratch guidance, compare named files in
   assigned scratch rather than using stdin or process-substitution `diff`. At
   the tested macOS, `/bin/zsh` and Claude (`2.1.330`) scope under the amended
   Phase 01 coordinator preparation instructions, two further temporary-file behaviors were
   observed under a fixed-temp guard despite scratch-directed `TMPDIR` and
   `CLAUDE_CODE_TMPDIR`: (a) Claude explicitly passed
   `--out /tmp/pc-srccheck.json` to `tools/bind.mjs sources --compare`, which
   the guard refused (`EPERM`), and recovered by running `bind.mjs sources --compare`
   directly to stdout (or writing to a named file inside assigned scratch when
   file output is needed); and (b) a zsh here-document (`cat >> ... <<'EOF'`)
   failed with `can't create temp file for here document: operation not permitted`
   (exact attempted path unemitted in trace, consistent with zsh's documented
   `TMPPREFIX` default `/tmp/zsh` ignoring `TMPDIR`), and recovered via direct
   file editing (`Edit`) rather than a shell here-document (or named files in
   assigned scratch). In
   the Antigravity adapter, `DONE` `run_command` envelopes lacking an explicit
   `Command exited with code N.` line (such as backgrounded or canceled tasks)
   normalize to `exitCode: null` rather than `0`.

## Exit criteria

1. All five workflow skill descriptions, `peer-review` / `ORCA.md` / `README.md`
   companion rules, `bind.mjs` / `BINDING.md` discovery rules, `tests/skills/`
   Antigravity adapter, shared NDJSON framing and normalized provenance/completeness
   checks, [tests/skills/scenarios/peer-review.md](../../../tests/skills/scenarios/peer-review.md)
   and [tests/skills/README.md](../../../tests/skills/README.md) are updated and
   synchronized with generated `plugins/peer`.
2. Offline unit and fake-engine tests cover every deterministic criterion
   above, and `node tools/verify.mjs` passes with zero warnings or house-lint
   findings.
3. Live behavioral trials retain traces, runtime versions, candidate source
   identities and observed limits for: (a) a `tests/skills/run.mjs` run on
   `antigravity`, (b) representative Antigravity workflow skill activation
   without naming the skill plus a neutral neighboring exclusion, and (c)
   shared companion-selection, settings-boundary and paired-RP coordinator
   decisions across Antigravity, Claude and Codex.
4. This document's acceptance criteria are mapped to named checks and scenarios
   and updated with what the `agy` probes established before landing.

Proposed landing commit subject:
`feat(antigravity): add skill portability, binding discovery and test harness adapter`
