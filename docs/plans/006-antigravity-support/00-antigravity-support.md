# Plan: Antigravity support

Status: architectural direction accepted by the operator on 2026-11-29 (hybrid
release-archive distribution accepted on 2026-12-04); Increment 1 delivered on
commit `f995146b4e9ddf6f3ea89d77b9b951657af50e59`; Increment 2 is ready and
specified in
[02-native-plugin-marketplace-and-installer.md](02-native-plugin-marketplace-and-installer.md).
This planning document supplies no implementation, commit or publication
release. Increment 1 is documented in
[01-portability-binding-and-harness.md](01-portability-binding-and-harness.md);
Increment 3 remains scoped below and needs contract refinement before starting.

## Objective and scope

Make this repository's sixteen skills, binding tooling, native plugin package,
behavioral skill suite and context succession usable from **Google Antigravity**
(`antigravity` engine ID, matching Orca's `--agent antigravity`), while
preserving existing Claude Code and Codex behavior and invariants.

- **In scope:** Antigravity CLI (`agy`) as the initial verified surface, with
  Antigravity App and Antigravity IDE claimed only where natively verified.
  Shared skill portability, binding discovery, behavioral test harness support,
  native Antigravity plugin and marketplace distribution, auto-detecting linked
  installation with explicit engine selection, and `successor` log observation,
  source capture and lifecycle hooks.
- **Excluded:** Legacy **Gemini CLI** (`gemini`). Individual Google AI
  subscriptions migrated from Gemini CLI to Antigravity on 2026-06-18, and Orca
  does not list `gemini` as a built-in `--agent` backend. Excluding Gemini CLI
  keeps the package focused on engines usable across both standalone and
  Orca-orchestrated workflows and avoids introducing `hooks/hooks.json` into
  `plugins/peer` where Claude Code and Codex would auto-discover it.

## Accepted direction and governing constraints

- **Engine identity and config compatibility:** Use `antigravity` as the engine
  identifier across skills, tools, worker profiles and test runs.
  [tools/lib/config.mjs](../../../tools/lib/config.mjs) already accepts
  arbitrary `agent` strings in `profiles`, so Antigravity worker profiles work
  in `defaults.yaml` and overrides without a schema change.
- **Multi-engine companion selection (coordinated with
  [005-user-participant-defaults](../005-user-participant-defaults/PLAN.md)):**
  `005-user-participant-defaults` opens `peer-companions` to any valid host
  engine key (supporting `antigravity`, `copilot`, `opencode` and future
  engines without schema churn). When a host has no configured companion
  mapping and no explicit operator override, `claude` and `codex` retain their
  legacy opposite-engine fallback; `antigravity` and any other unmapped host
  engine ask the operator rather than guessing. Missing or mismatched engine,
  model or effort settings always go to the operator. Neither plan blocks the
  other's baseline delivery.
- **Shared personal skill scope:** Antigravity discovers `~/.agents/skills`,
  which [tools/install.mjs](../../../tools/install.mjs) already populates for
  Codex. Keep `~/.agents/skills` as the shared personal skill scope for Codex
  and Antigravity rather than creating duplicate symlinks in
  `~/.gemini/config/skills/` unless native verification shows an in-scope
  Antigravity surface does not read `~/.agents/skills`.
- **Native plugin manifest and hybrid release archive without breaking Codex:**
  [tools/lib/plugin-package.mjs](../../../tools/lib/plugin-package.mjs) forbids
  root `plugin.json` and `hooks/hooks.json` inside `plugins/peer` so Codex
  continues loading `.codex-plugin/plugin.json` and no host double-loads hooks.
  Ship Antigravity's native manifest at `.antigravity-plugin/plugin.json` inside
  `plugins/peer` and build one deterministic, SHA-256-pinned release archive
  (`peer-v<version>.zip`) from `plugins/peer`. Point every archive-capable
  engine catalog (`.antigravity-plugin/marketplace.json`,
  [.claude-plugin/marketplace.json](../../../.claude-plugin/marketplace.json)
  and future archive-capable engines such as Copilot) at that shared HTTPS
  release archive and digest, while keeping Codex's
  [.agents/plugins/marketplace.json](../../../.agents/plugins/marketplace.json)
  on `./plugins/peer` (Codex does not support archive sources).
- **Auto-detecting linked installer with explicit override:** As supported
  engines grow, `node tools/install.mjs` auto-detects present engines by
  default (CLI on `PATH`, engine config directory present, or an existing
  installer ownership receipt/link so `check` and `unlink` stay consistent),
  reports which engines were detected or skipped and why, and accepts an
  explicit `--engine` override. Detection stays behind an injectable host seam
  so offline tests remain deterministic.
- **Native Antigravity hook and transcript semantics:** Antigravity native
  plugins load hooks strictly from `<plugin_dir>/hooks.json`; linked global
  hooks live in `~/.gemini/config/hooks.json` as a named-hook map with flat
  handler arrays for non-tool events (`SessionStart`, `PreInvocation`, `Stop`).
  Hook payloads use camelCase protojson (`conversationId`, `hookEventName`,
  `transcriptPath`, `continuationActive`, `invocationNum`, `cwd`),
  `injectSteps` for context injection, and `decision: "continue"` for `Stop`.
  Because `PreInvocation` runs before every model step in a tool loop,
  reminders must be gated to avoid context spam. Transcripts live under
  `~/.gemini/<product>/brain/<conversationId>/.system_generated/logs/` with
  truncated long fields preserved in `transcript_full.jsonl`.
- **Structural boundaries:** Adding a third engine touches `tools/lib/` and
  `tests/skills/lib/` modules that currently branch on `claude` and `codex`.
  Introduce clean engine-adapter collaborators under
  [code-placement requirements](../../qualities/code-placement.md) and
  [object-design requirements](../../qualities/object-design.md) rather than
  expanding concrete engine conditionals across callers.

## Ownership boundaries

| Surface | Owning contract or tool |
| --- | --- |
| Skill selection descriptions and peer protocol | [skills/peer-review/SKILL.md](../../../skills/peer-review/SKILL.md), workflow `SKILL.md` files, [workflow/ORCA.md](../../../workflow/ORCA.md) |
| Repository guidance discovery and binding digest | [tools/lib/bind.mjs](../../../tools/lib/bind.mjs), [workflow/BINDING.md](../../../workflow/BINDING.md) |
| User participant defaults schema (`peer-companions`) | [005-user-participant-defaults](../005-user-participant-defaults/PLAN.md) |
| Native plugin payload, validation and marketplace catalogs | [tools/lib/plugin-payload.mjs](../../../tools/lib/plugin-payload.mjs), [tools/lib/plugin-package.mjs](../../../tools/lib/plugin-package.mjs) |
| Linked checkout installation and support hooks | [tools/install.mjs](../../../tools/install.mjs), [tools/lib/paths.mjs](../../../tools/lib/paths.mjs), [tools/lib/install.mjs](../../../tools/lib/install.mjs), [tools/lib/install-support.mjs](../../../tools/lib/install-support.mjs), [docs/installation.md](../../installation.md) |
| Session log observation, instruction capture and hooks | [tools/lib/succession.mjs](../../../tools/lib/succession.mjs), [tools/lib/successor.mjs](../../../tools/lib/successor.mjs), [tools/lib/successor-instructions.mjs](../../../tools/lib/successor-instructions.mjs), [skills/successor/SKILL.md](../../../skills/successor/SKILL.md) |
| Behavioral skill suites and engine adapters | [tests/skills/README.md](../../../tests/skills/README.md), [tests/skills/lib/engines.mjs](../../../tests/skills/lib/engines.mjs), [tests/skills/lib/inspect.mjs](../../../tests/skills/lib/inspect.mjs), [tests/skills/lib/run.mjs](../../../tests/skills/lib/run.mjs) |

## Provisional sequence of increments

| Increment | Independent outcome | Readiness and dependencies |
| --- | --- | --- |
| [01: portability, binding and behavioral harness](01-portability-binding-and-harness.md) | Workflow skill descriptions, multi-engine peer companion policy, `GEMINI.md`/`.gemini/` binding discovery, and an opt-in `antigravity` adapter in `tests/skills/` | Delivered (`f995146b4e9ddf6f3ea89d77b9b951657af50e59`). |
| [02: native plugin, hybrid release archive, catalogs and linked installer](02-native-plugin-marketplace-and-installer.md) | `.antigravity-plugin/plugin.json` in `plugins/peer`, deterministic `peer-v<version>.zip` + `sha256` release workflow, archive-backed catalogs for Antigravity and Claude Code (Codex stays Git-backed), plus auto-detecting `--engine` support in `tools/install.mjs` | Ready; builds on Increment 1's `plugins/peer` payload and [docs/installation.md](../../installation.md). |
| 03: `successor` observer, capture and lifecycle hooks | Antigravity transcript observer (`transcript.jsonl` + `transcript_full.jsonl`), camelCase hook adapter, `plugins/peer/hooks.json` (verified ignored by Claude and Codex) and `~/.gemini/config/hooks.json` linked hook management | Scoped; depends on Increment 2's native plugin manifest and installer engine detection. Requires live `/compact`, subagent and hook-delivery verification before claiming support. |

## Whole-plan acceptance

1. All fifteen non-`successor` skills are discoverable and runnable from
   Antigravity (`agy`) in both linked and native plugin installations, with
   sibling skills, references and vendored tools resolving from the installed
   copy without reaching back to an author checkout.
2. Peer and paired-RP workflows handle an `antigravity` host cleanly: using a
   configured companion when supplied (including via `005-user-participant-defaults`
   once delivered) and asking the operator rather than guessing when unmapped
   or mismatched.
3. `bind-agent-workflow` discovers `GEMINI.md` and Antigravity workspace
   customization roots, records updated workflow source digests, and documents
   Antigravity's linked-worktree sandbox behavior.
4. `agy plugin validate --strict` passes on `plugins/peer` and the deterministic
   release archive, archive-backed catalogs for Antigravity and Claude Code
   match the pinned archive URL and `sha256`, isolated Antigravity and Claude
   Code archive install/update/disable/remove work end to end, and Codex's
   Git-backed plugin loading and hook isolation remain intact.
5. `tools/install.mjs` auto-detects present engines with transparent output and
   honors `--engine` overrides across `link`, `check` and `unlink`.
6. `successor` observes Antigravity root transcripts without silent truncation,
   excludes subagent conversations, delivers `SessionStart`, `PreInvocation`
   (without tool-loop spam) and `Stop` reminders in both plugin and linked
   modes, and passes a verified live transfer.
7. Representative Antigravity executions satisfy
   [AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4) for affected skill
   behavior, `node tools/verify.mjs` passes on every landing commit, and
   unverified surfaces (such as Antigravity App, IDE or Windows/Linux) stay
   explicitly marked unverified in [docs/installation.md](../../installation.md).

## Governing sources and evidence limits

This plan was developed against `34339b144cc4db178f82604dcc030006f32832f7`.
Maintained behavior is owned by the contracts in the ownership table above and
[PLAN-GUIDANCE.md](../../../PLAN-GUIDANCE.md). Implementation uses the
repository's [selected quality profiles](../../../.quality/config.json) and
applicable [local quality rubrics](../../qualities/README.md).

Local inspection against `agy` on macOS confirmed `agy --help` headless flags,
`agy plugin validate` diagnostics against the current catalogs and `plugins/peer`,
`~/.agents/skills` discovery in an active `agy` session, `transcript.jsonl`
`USER_INPUT` and `truncated_fields` shapes, and `orca orchestration worker-start --help`
support for `--agent antigravity`. No implementation, live `agy -p` suite run,
`/compact` transcript capture, or plugin install has been executed by this
planning task.

Proposed planning commit subject:
`docs(planning): add antigravity support plan and open peer-companions keys`
