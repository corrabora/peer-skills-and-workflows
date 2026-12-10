# Plan: Antigravity support

The operator accepted the architecture on 2026-11-29 and chose hybrid
release-archive distribution on 2026-12-04.
[Increment 1](01-portability-binding-and-harness.md) landed in commit
`f995146b4e9ddf6f3ea89d77b9b951657af50e59`. The Phase 02 landing commit
delivers the [native plugin, hybrid release archive, catalogs and linked
installer](02-native-plugin-marketplace-and-installer.md). It merged in
`613a95dcad36cf2e5b59afeafcb984058a6a07d7` and shipped in `v0.1.0`.
The [Increment 3 landing commit](03-antigravity-successor.md) will deliver
Antigravity root-session observation, instruction capture, lifecycle hooks and
Orca task succession once the remaining native acceptance checks are resolved.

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
- **Excluded:** Windows native installation and archive verification. The
  [Phase 02 scope decision](02-native-plugin-marketplace-and-installer.md#settled-findings-and-remaining-limits)
  places those checks outside Plan 006. Phase 03's native acceptance target
  is the Antigravity CLI on macOS.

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
- **Native Antigravity hook and transcript semantics:** Support both the
  plugin-local hook definition and linked user hooks. Bind succession to the
  root conversation and its original input, including full text when the
  primary transcript truncates a field. Verify the native lifecycle,
  compaction and transcript contracts in
  [Increment 3](03-antigravity-successor.md#contract).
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

## Delivery by increment

| Increment | Independent outcome | Readiness and dependencies |
| --- | --- | --- |
| [01: portability, binding and behavioral harness](01-portability-binding-and-harness.md) | Workflow skill descriptions, multi-engine peer companion policy, `GEMINI.md`/`.gemini/` binding discovery, and an opt-in `antigravity` adapter in `tests/skills/` | Delivered (`f995146b4e9ddf6f3ea89d77b9b951657af50e59`). |
| [02: native plugin, hybrid release archive, catalogs and linked installer](02-native-plugin-marketplace-and-installer.md) | `.antigravity-plugin/plugin.json` in `plugins/peer`, deterministic `peer-v<version>.zip` + `sha256` release workflow, archive-backed catalogs for Antigravity and Claude Code (Codex stays Git-backed), plus auto-detecting `--engine` support in `tools/install.mjs` | Delivered in merge `613a95d` and release `v0.1.0`. The [installation guide](../../installation.md) records the native routes exercised before release. |
| [03: Antigravity succession](03-antigravity-successor.md) | Root transcript observation and source capture, session-scoped lifecycle reminders for native and linked installs, and Orca ownership transfer | The macOS CLI proof scope and remaining checks are listed below. |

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
   excludes subagent conversations, delivers reminders in both plugin and
   linked modes (`SessionStart` for a fresh conversation, the first
   `PreInvocation` for a resumed registered root, without tool-loop spam, and
   `Stop`), and passes a verified live transfer.
7. Representative Antigravity executions satisfy
   [AW-SK-EV4](../../qualities/skill-evidence.md#aw-sk-ev4) for affected skill
   behavior, `node tools/verify.mjs` passes on every landing commit, and
   unverified surfaces (such as Antigravity App, IDE or Windows/Linux) stay
   explicitly marked unverified in [docs/installation.md](../../installation.md).

### Assessment by outcome

| Outcome | Evidence and remaining limits |
| --- | --- |
| 1. Skill discovery and execution | Native strict validation discovered all sixteen skills in the unpacked package. A live `bind-agent-workflow` invocation loaded a bundled reference and ran the installed helper. The Phase 01 harness exercised discovery through workspace skill links and candidate reference resolution. Individual native execution of all fifteen non-successor skills in both modes remains unverified. [Phase 01 proof scope](01-portability-binding-and-harness.md#settled-probe-findings) · [Phase 02 native proof](02-native-plugin-marketplace-and-installer.md#settled-findings-and-remaining-limits) |
| 2. Peer and paired-RP settings | Phase 01 set the companion and paired-RP selection contract, including explicit or configured selection and operator clarification for unresolved Antigravity profiles. Its representative trials cover preparation and Antigravity's guide-read permission requirement. [Phase 01 acceptance checks](01-portability-binding-and-harness.md#acceptance-and-verification-criteria) · [Paired RP contract](../../../workflow/ORCA.md#paired-rp) |
| 3. Binding discovery | The test `discovery finds GEMINI.md and Antigravity workspace customization roots under instructions` verifies discovery. Binding records identify workflow source content, and the linked-worktree guide describes the observed sandbox limit. The native installed-skill exercise confirms the helper runs from the package. [Binding test](../../../tools/test/bind-inspect.test.mjs) · [Phase 01 binding guidance](01-portability-binding-and-harness.md#binding-discovery-and-sandbox-guidance) |
| 4. Native package and archives | Phase 02 verified identical macOS and Linux archive bytes and matching catalog pins, native Antigravity unpacked installation and lifecycle, Claude Code archive lifecycle over local HTTPS, and Codex Git-backed loading. The published-archive check uses the current catalog pins after publication. Antigravity's direct ZIP install was refused, and the Claude live model backend and production upgrade remain unverified. [Phase 02 native results](02-native-plugin-marketplace-and-installer.md#settled-findings-and-remaining-limits) · [Installation limits](../../installation.md#tested-compatibility) |
| 5. Linked installer | The installer tests cover discovery, explicit Antigravity selection, link/check/unlink ownership and shared-scope protection. The tested native linked setup installed the named hook group. [Engine selection checks](../../../tools/test/install-engines.test.mjs) · [Hook ownership checks](../../../tools/test/install-support.test.mjs) |
| 6. Succession | macOS `agy 1.5.25` exercises observed root and child identity, compaction, full-text restoration, and registered PreInvocation and Stop delivery in both installation modes. A disposable ordinary Orca transfer verified the frozen source, matching settings, participant-owned acceptance and retirement, and the committed owner and visible titles. It encountered permission prompts with external chain storage. On macOS `agy 1.5.26`, both modes kept a fresh unregistered SessionStart quiet and delivered the registered resume reminder from the first PreInvocation before the model responded. Steering classification is verified only for 1.5.25 and 1.5.26. Deterministic fixtures show that registration and reminders continue after a CLI update when the root's identity is corroborated and its JSONL transcript is valid; live delivery on an actual updated CLI with unverified private telemetry is unobserved. While turn observation is unverified, an outage adds no turns, an established verified count can still meet the turn limit and make succession due, and an unverified Stop continuation supplies no new due evidence or transfer authority. [Phase 03 acceptance checks](03-antigravity-successor.md#acceptance-checks) |
| 7. Behavioral proof and verification | Phase 01 records the representative live selection, neighboring boundary and harness evidence scope. Phase 03 requires its applicable native scenarios and exact staged offline evidence before landing. The landing commit will run the commit gate. The installation guide records the unverified client and platform surfaces. [Behavioral proof](01-portability-binding-and-harness.md#acceptance-and-verification-criteria) · [Phase 03 exit criteria](03-antigravity-successor.md#exit-criteria) · [Installation limits](../../installation.md#tested-compatibility) |

## Governing sources and evidence limits

This plan was developed against `34339b144cc4db178f82604dcc030006f32832f7`.
Maintained behavior is owned by the contracts in the ownership table above and
[PLAN-GUIDANCE.md](../../../PLAN-GUIDANCE.md). Implementation uses the
repository's [selected quality profiles](../../../.quality/config.json) and
applicable [local quality rubrics](../../qualities/README.md).

The initial plan's local inspection against `agy` on macOS confirmed `agy --help` headless flags,
`agy plugin validate` diagnostics against the current catalogs and `plugins/peer`,
`~/.agents/skills` discovery in an active `agy` session, `transcript.jsonl`
`USER_INPUT` and `truncated_fields` shapes, and `orca orchestration worker-start --help`
support for `--agent antigravity`. The [Phase 02 installation record](02-native-plugin-marketplace-and-installer.md#settled-findings-and-remaining-limits)
describes the installed CLI path.

Phase 03 disposable tests on macOS x64 with `agy 1.5.25` observed separate
root and child conversations, a completed interactive checkpoint, and an
original long instruction restored from the full transcript. The staged
payload delivered a turn reminder and one Stop continuation in both native
plugin and linked modes. A linked resume kept its conversation ID and
delivered one reminder across two separate file reads. On macOS `agy 1.5.25`,
the generated directory and rebuilt archive of tested tree
`c10c181c7cdd63bffff41e14e53f710e17c24fff` (archive SHA-256
`7056604d0da97216508a2517c874f7524708a84d615ac1f279623871e81ab133`) passed
strict CLI validation. These historical receipts are distinct from the exact
final strict validation that the landing payload and archive still require.

The first live transfer used dedicated Orca terminals with pinned CLI
arguments after the predecessor compacted. The corrected candidate also
completed a separate handoff through ordinary Orca launch. In that run the
predecessor crossed its turn threshold, froze the source and yielded to a
fresh STARTING successor. The participants verified the original source,
digest and stop boundary, performed acceptance and retirement, and verified
the RETIRED and CURRENT titles with the committed owner. The ordinary proof
establishes transfer with the observed permission handling. Unattended
operation with workspace-local chain records remains unverified.

Two disposable steering histories establish that a mid-turn correction kept
its original text and supplied no new turn when field 33 of the matching
read-only SQLite step was `1`. The observer requires corroborated step and
producer version evidence. Two further histories produced by macOS
`agy 1.5.26` showed the same field and correspondence, and the verified
versions are 1.5.25 and 1.5.26.
