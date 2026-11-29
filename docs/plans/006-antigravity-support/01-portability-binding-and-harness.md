# Increment 1: portability, binding discovery and behavioral harness

Status: **Ready** (not started). Depends on the accepted direction in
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
   Antigravity's linked-worktree sandbox limitation alongside Codex's.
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
  (reused by `peer-decision-making` and `peer-implementation`) and the
  Paired RP settings rule in [workflow/ORCA.md](../../../workflow/ORCA.md#paired-rp):
  - An explicit operator choice for engine, model or effort overrides defaults.
  - When a user-configured companion mapping exists for the host engine (once
    supplied by [005-user-participant-defaults](../005-user-participant-defaults/PLAN.md)),
    follow it.
  - Otherwise, `claude` defaults to `codex` and `codex` defaults to `claude`
    using the selected engine's configured model and equivalent effort; any
    other host engine (including `antigravity`) has no implicit opposite engine
    and asks the operator for the companion choice rather than guessing.
  - Any missing, unobservable or mismatched engine, model or effort goes to the
    operator before relying on the companion.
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
  the `unwritable` sandbox note covers Antigravity's terminal sandbox in linked
  Git worktrees alongside Codex's.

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

## Acceptance scenarios and initial verification intent

- **Happy paths:**
  - `node tools/validate.mjs` passes all sixteen skills after frontmatter edits.
  - `bind.mjs inspect` discovers `GEMINI.md`, nested `sub/GEMINI.md`,
    `.gemini/settings.json`, `.agent/skills/x/SKILL.md`, `_agents/...` and
    `_agent/...` under `instructions` without breaking existing candidate
    tests or manifest compatibility.
  - `tests/skills/run.mjs --engine antigravity --dry-run` builds the expected
    `agy` argv, rejects aliases and unsupported efforts/verbosities, and
    records `codexSessionInstruction` as not applied.
  - Fake-engine harness tests exercise `antigravity` launch, `stream-json`
    parsing, `skillReads` / `sourceReads` / `writes` / `claimedArtifacts`
    inspection, transport-failure retry (`<case>/antigravity/001`), and report
    generation.
- **Failure and boundary cases:**
  - Unknown engine name still fails loudly in `engineFor` and `retry` cell
    parsing.
  - Truncated or unparseable `agy` trace lines, error results and missing final
    replies classify as transport failures rather than false passes.
  - Unattested model or effort fields remain `null` rather than echoing
    requested values.
  - Existing `claude` and `codex` unit, harness and relocated-payload tests
    stay green unchanged.
- **Live behavioral verification (before landing):**
  - Run at least one representative real `agy` writing-skill trial through
    `tests/skills/run.mjs --engine antigravity` (and verify the changed
    `peer-review` unmapped-host boundary under
    [AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4)), retaining the
    external run directory and recording exact `agy` version, model, effort and
    any harness limits separately from offline fake-engine checks.
  - Run the complete local gate (`node tools/verify.mjs`, including all house
    lints and plugin payload parity).

## Material uncertainties

None block starting Increment 1. Resolve these focused experiments during
implementation before landing:

1. **`agy -p --output-format stream-json` schema:** Run a small local `agy -p`
   probe to capture the exact NDJSON event names and fields for init/settings
   attestation, tool invocations (`read_file`, `run_command`, `write_file`,
   `edit_file`), tool results, errors and final reply.
2. **Fixture isolation in `agy`:** Verify how `agy -p` prevents personal
   `~/.agents/skills/`, `~/.gemini/config/` rules/hooks/plugins and user MCP
   servers from leaking into a test fixture (for example via `--settings` or
   an environment override). If complete isolation is unavailable in the tested
   `agy` build, record that exact limit in
   [tests/skills/README.md](../../../tests/skills/README.md) rather than
   claiming full isolation.
3. **Skill read evidence under `agy`:** Confirm how `agy` reads a fixture's
   `.agents/skills/<name>/SKILL.md` and `references/` (through `read_file` with
   resolved real path vs. workspace link path) so `inspect.mjs` recognizes
   positive read evidence without false positives.

## Exit criteria

1. All five workflow skill descriptions, `peer-review` / `ORCA.md` companion
   rules, `bind.mjs` / `BINDING.md` discovery rules, `tests/skills/` Antigravity
   adapter and [tests/skills/README.md](../../../tests/skills/README.md) are
   updated and synchronized with generated `plugins/peer`.
2. Offline unit and fake-engine tests cover every scenario above, and
   `node tools/verify.mjs` passes with zero warnings or house-lint findings.
3. At least one live `agy` run through `tests/skills/run.mjs` confirms real
   `stream-json` parsing, skill loading and deterministic inspection, with
   candidate/source identities and observed limits retained in review evidence.
4. This document's acceptance criteria are mapped to named checks and updated
   with what the `agy` probes established before landing.

Proposed landing commit subject:
`feat(antigravity): add skill portability, binding discovery and test harness adapter`
