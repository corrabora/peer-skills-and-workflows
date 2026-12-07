# Peer skills and workflows

This repository contains shared agent skills for Claude Code, Codex and
Antigravity, with Node.js tools and Orca workflows. Install them as the `peer`
plugin (release archive for Claude Code and Antigravity; Git-backed marketplace
for Codex), or link this checkout's skills so edits here reach detected or
selected engines.

## Writing skills

Use these skills for prose within any task; they need no plan or Orca Run.

| Skill | Use it to |
| --- | --- |
| [clarify-artifact](skills/clarify-artifact/SKILL.md) | Resolve consequential uncertainty about an artifact's reader, purpose or scope |
| [write-for-humans](skills/write-for-humans/SKILL.md) | Write explanations, documents and reports people can use |
| [write-for-agents](skills/write-for-agents/SKILL.md) | Write instructions, task briefs and handoffs a fresh agent can execute |
| [maintain-glossary](skills/maintain-glossary/SKILL.md) | Resolve consequential vocabulary ambiguity and maintain project meanings |
| [record-decision](skills/record-decision/SKILL.md) | Record or revise decisions as ADRs, or migrate existing records when asked |
| [write-issue](skills/write-issue/SKILL.md) | Write bug reports, proposed changes and exploratory issues with observable completion criteria |
| [write-pr](skills/write-pr/SKILL.md) | Explain the actual change and verification, accounting for associated issue criteria |

The audience skills apply [shared writing guidance](docs/writing-guidance.md)
and load one another for mixed artifacts. Load the appropriate skill before
drafting or substantially revising prose; use clarification when unresolved
reader, purpose or scope would materially change it.

`record-decision` honors explicit recording requests and repository requirements.
Offer an unsolicited ADR only when reversal would be costly, the choice would
surprise a future reader without its context, and a real trade-off exists.
Records preserve context, rationale, alternatives and consequences without
inventing acceptance or implying delivery. The [ADR format](docs/guidance/adr-format.md),
[glossary format](docs/guidance/glossary-format.md) and
[adoption guidance](docs/guidance/record-format-adoption.md) own record structure
and revision rules.

## Peer review

Ask to “conduct a peer review” for [peer-review](skills/peer-review/SKILL.md).
The host and one fresh, read-only companion assess the same work independently,
then seek explicit agreement. The existing writer applies agreed corrections
within its authority. Unresolved disagreement returns to the operator after at
most three paired discussion rounds.

## Peer decision making

Ask to “resolve this decision with a peer” for
[peer-decision-making](skills/peer-decision-making/SKILL.md). Two peers compare
options and return a joint recommendation with its reason, trade-off and
material uncertainty, or both positions when they cannot agree.

## Peer implementation

Ask to “implement this with a peer” for
[peer-implementation](skills/peer-implementation/SKILL.md). Two authorized writers
alternate checks and implementation on shared work until both assess the result
as complete. Non-executable work uses explicit inspection conditions.

The peer skills need Orca, but no plan or workflow binding. Companion selection
follows [peer-review's field precedence](skills/peer-review/SKILL.md#establish-the-review):
explicit operator choices per field, then compatible `peer-companions` user
participant defaults when available, then Claude↔Codex fallback (while other
unmapped host engines such as Antigravity ask the operator rather than
guessing), deriving any still-unsupplied model and effort for the chosen
engine. Peer agreement preserves
existing execution, publication and formal review gates. The skills own their
protocol; [acceptance scenarios](tests/skills/scenarios) exercise
its boundaries.

## Context succession

Use [successor](skills/successor/SKILL.md) to enable automatic context replacement
for the current task, or request an immediate handoff by asking for “successor now”.
The default thresholds are 3 completed compactions or 40 turns. Successors
inherit the task's decisions, authority and unfinished work. Succession must be
enabled explicitly; discussing context limits does not enable it. Handoffs
retain task-scoped original messages in chain records that persist after the
task ends; treat those records as potentially sensitive.

The plugin and the linked workflow set both provide its support hooks for both
engines. Review new or changed Codex definitions in `/hooks` and verify live
delivery; installation checks establish definitions, not trust or delivery. See
[installation](docs/installation.md) and the
[mechanics reference](skills/successor/references/mechanics.md).

## Supervised plan workflow

Use these skills when running a repository plan through supervised Orca workers.
The coordinator dispatches fresh workers and reports each review outcome at the
operator gate. A review wave has four direct reviewers; findings go to two peer
adjudicators before the report. [The process](workflow/PROCESS.md) defines
execution releases; [Review](workflow/REVIEW.md) defines the rotation.

| Skill | Role |
| --- | --- |
| [bind-agent-workflow](skills/bind-agent-workflow/SKILL.md) | Establish, refresh or check the operator's local binding to a checkout |
| [plan-coordinator](skills/plan-coordinator/SKILL.md) | Coordinate workers, records and operator decisions |
| [plan-responsible-party](skills/plan-responsible-party/SKILL.md) | Implement, correct or land authorized work, alone or in an operator-directed pair |
| [plan-reviewer](skills/plan-reviewer/SKILL.md) | Review one assigned quality set without editing |
| [review-adjudicator](skills/review-adjudicator/SKILL.md) | Independently assess findings and reconcile with an equal peer |

## Install

Requires Node.js 22 or later. Binding tools also require Git 2.31 or later.
Peer skills, succession and supervised workers use Orca's installed
`orchestration` skill and its version-matched runtime guide.

Install the `peer` plugin:

```sh
claude plugin marketplace add https://github.com/corrabora/peer-skills-and-workflows.git
claude plugin install peer@peer

codex plugin marketplace add https://github.com/corrabora/peer-skills-and-workflows.git
codex plugin add peer@peer

# Antigravity: clone the repository and install from the generated payload
# (or download and verify peer-v<version>.zip from GitHub Releases; see docs/installation.md)
git clone https://github.com/corrabora/peer-skills-and-workflows.git
cd peer-skills-and-workflows
agy plugin install ./plugins/peer
```

Packaged skills are `/peer:<skill>` in Claude Code, `$peer:<skill>` in Codex,
and discovered by skill name in Antigravity. For development or writing-only
use, link this checkout instead (`--engine` overrides auto-detection):

```sh
node tools/install.mjs link             # link detected engines and required support hooks
node tools/install.mjs check            # check references, links and hook definitions
node tools/install.mjs link --engine antigravity  # explicit engine override
```

Use one mode per engine: a linked `workflow` set and the plugin together run
each Claude/Codex successor event twice, and linked skills in `~/.agents/skills`
also overlap with an installed Antigravity plugin.
[Installation](docs/installation.md) covers hybrid release-archive distribution,
updates, removal, hook review, link sets, engine detection, state locations and
the tested compatibility limits.

### Codex environment

In either mode, add this top-level `developer_instructions` setting to your
user `~/.codex/config.toml` or a trusted project's `.codex/config.toml`.
Preserve any existing instructions and refresh the paragraph when
[its maintained source](docs/guidance/codex-session-instructions.txt) changes.
`link` prints the setting; neither mode edits Codex configuration.

```toml
developer_instructions = "When an unresolved reader, purpose or scope, or a contradiction between the request and its governing source, requires one clarification question, asking it is not a skill-caused pause or block; do not cite a skill solely because you are asking it. Put the question in the reply. A claim one source makes about another stays attributed in the draft when that preserves the requested meaning; it alone creates no choice for the user. Keep existing reporting for actual missing dependencies, unavailable tools and permission or approval blocks."
```

## Configure

[defaults.yaml](defaults.yaml) assigns named worker profiles (agent, model,
effort) to plan roles and review seats. Local overrides live in
`.peer-skills-and-workflows/config.yaml` and
`.peer-skills-and-workflows/plans/<plan>.yaml`, with optional phase sections;
operator overrides take precedence.

```sh
node tools/resolve.mjs --repo <checkout> --run <orca-run-id> [--plan <name>] [--phase <id>]
```

The coordinator resolves settings from its own checkout and passes effective
values and absolute record paths to workers.
[Configuration precedence and launch checks](workflow/ORCA.md#configuration)
define the contract. Configuration and skill frontmatter use UTF-8 YAML 1.2 Core
with a restricted plain-data model; the [YAML reader](tools/lib/yaml.mjs) owns
accepted constructs and diagnostic rules.

## Bind a repository

Invoke `bind-agent-workflow` for the target checkout. It discovers repository
guidance, quality selection and verification requirements, then records a local
source map in the ignored `.peer-skills-and-workflows/` directory. Adoption
changes no tracked files. Check mode reports currentness and readiness without
changing project files or workflow records.

The coordinator establishes or refreshes this binding before dependent plan
work. Missing quality profiles require operator initialization. See the
[binding contract](workflow/BINDING.md) for storage, readiness and recovery.
Plan run records stay in the coordinator's checkout; disposable scratch stays
outside it. [Records](workflow/RECORDS.md) owns their layout and lifetime.

## Quality for this repository

Changes here follow the profiles selected in
[.quality/config.json](.quality/config.json), including inherited obligations.
Authored JavaScript and TypeScript also follow the repository's
[code-placement requirements](docs/qualities/code-placement.md).
Object collaborations also follow the
[object-design requirements](docs/qualities/object-design.md).
Verification automation also follows the
[repository automation requirements](docs/qualities/repo-automation.md).
Work that creates, changes or evaluates skills or their effective behavior also
uses the [local skill rubrics](docs/qualities/README.md), including applicable
behavioral proof under [AW-SK-EV4](docs/qualities/skill-evidence.md#aw-sk-ev4).
[Authoring guidance](docs/skill-authoring-guidance.md) explains those choices.
These requirements govern this package, not repositories installing it.

Edit [shared writing guidance](docs/writing-guidance.md) and record formats in
[docs/guidance](docs/guidance), then regenerate their skill-local references:

```sh
node tools/generate-writing-references.mjs
```

All marketplace catalogs distribute the generated `plugins/peer` payload
(directly from Git for Codex, and as a deterministic release archive for Claude
Code and Antigravity).
Install the [contributor toolchain](#verify), edit the authoring files at the
repository root, then regenerate and commit the payload with them:

```sh
node tools/generate-plugin.mjs
```

The generator copies the runtime files selected in
[plugin-payload.mjs](tools/lib/plugin-payload.mjs), preserving their bytes and
executable modes. It excludes Git metadata, tests, authoring-only tools and the
root lockfile. The root `package.json` is the development manifest, so the
payload receives a derived `package.json` with only its runtime fields: name,
privacy, license, description and the Node.js engine. Development fields are
removed, and an unclassified field refuses generation. Before copying, it lints every authored JavaScript source
selected for the payload and refuses generation if lint fails or the toolchain
is missing. The gate proves those sources are all lint targets, then checks
payload byte and mode parity. Third-party `node_modules` remain manifest-pinned
and excluded from lint. The generator also refuses links in selected source
paths or existing output. Do not edit `plugins/peer` directly. Linked development
installations continue to use the authoring checkout.

## Verify

Contributor verification requires Node.js `^22.13 || >=24`, declared as the
root `devEngines`, and Git 2.31 or later, which evidence capture needs for
`--path-format=absolute`; CI uses Node 24. Installed plugin and linked runtime
tools keep their Node.js 22 minimum and need no authoring dependency install. The
authoring toolchain is the root package's locked development dependencies.
A new Orca worktree installs it automatically; otherwise install it once per
checkout, and again when `package-lock.json` changes:

```sh
npm ci --ignore-scripts
```

The root `.npmrc` disables dependency lifecycle scripts for every install,
including Orca's. `npm run lint`, `npm run verify` and `npm test` run the
commands below.

```sh
node tools/verify.mjs                   # complete local gate
node devops/scripts/lint.mjs --only=<check>
node tools/lint.mjs                     # authored JavaScript and formatting
node tools/validate.mjs                 # skill metadata
node tools/generate-writing-references.mjs --check
node tools/generate-plugin.mjs --check   # generated payload membership, bytes and modes
node tools/generate-vendor.mjs --check  # needs npm and registry access or --cache
```

The complete gate runs every check in the one [check suite](docs/guidance/check-suites.md):
lint, metadata, generated writing references, vendored dependencies, native
plugin declarations, payload lint coverage and parity, package links, the
[house lints](docs/guidance/house-lints.md) and all offline tests. A failing
check does not stop the others, so one run reports every independent failure.
Missing authoring tools fail with the install command, and only the checks that
need them are reported as not run; verification never installs them. Runtime
references must also resolve inside the installed payload. The gate does not
require personal skill installation.
`install.mjs check [<set>]` additionally checks personal links and hook definitions.
The [behavioral suites](tests/skills/README.md) document paid model runs started
separately; offline checks do not establish model behavior.
To record the complete gate for a staged candidate so reviewers can validate
the result instead of rerunning it, run `node devops/scripts/evidence.mjs capture`;
[evidence records](docs/guidance/evidence-records.md) describes selecting and
validating the record.

Lint selects tracked and unignored authored `.js`, `.mjs` and `.cjs` files plus
`.githooks/commit-msg`. It excludes every `node_modules` directory and the
generated `plugins/peer` copy, whose sources it checks instead. ESLint applies
JavaScript recommended and Node module rules against the Node.js 22 runtime
floor, with explicit CommonJS handling for the commit hook. Prettier runs last,
using single quotes and 120 columns. Any warning fails, and inline disables
cannot bypass the gate. Fix findings; rule exceptions belong in the explicit,
justified configuration in [eslint.config.mjs](eslint.config.mjs).

Run lint before a focused test, for example:

```sh
node tools/lint.mjs && node --test tools/test/lint.test.mjs
```

## Dependency security

After installing the authoring toolchain, run the network-dependent review:

```sh
node tools/security-review.mjs
```

It checks vendor integrity and generated payload parity before reviewing two
graphs: development dependencies locked at the root, and shipped runtime
dependencies locked in `tools/vendor`. Runtime review installs the lockfile in isolated
temporary staging with scripts disabled, requires the installed bytes to
reproduce the committed vendor manifest, then checks the staged graph with npm's
hidden lock retained. It never runs npm inside `tools/vendor`. The identical
plugin copy is covered by parity rather than scanned as a third graph.

The command prints JSON evidence to stdout and verdict summaries to stderr.
Completed graph scans record their lockfile hash, scan time, Node/npm identity,
advisory findings and signature coverage; failed runtime installs retain their
lockfile hash and installation evidence. Exit status 0 requires both graphs and integrity
checks to pass: any advisory severity, invalid or missing signature, incomplete
coverage, malformed report or unavailable scanner fails with status 1. Usage
errors exit 2. Available attestation evidence is retained; a passing signature
verdict does not assert that every package has an attestation. The review never
runs `audit fix` or applies suppressions.

The separate [security workflow](.github/workflows/security.yml) runs weekly,
on manual dispatch and on dependency, scanner or security-workflow changes in
pull requests. It pins npm 11.16.0, whose scanner flags and report shapes were
verified with Node 24. Security stays outside the offline gate and commit hook.

## Commit gate

Commits follow [conventional-commit guidance](docs/guidance/conventional-commits.md).
Install the repository hook once per clone:

```sh
node tools/install-hooks.mjs
```

Each commit attempt lints the message and runs the complete local gate. Install
the authoring toolchain from [Verify](#verify) first; the hook fails if it is
missing and never installs packages. The hook tests the working checkout; when
staging only part of a change, ensure the staged change is complete.
`node tools/commit-verify.mjs <message-file>` runs the same gate directly. Git
commit hooks are separate from the agent support hooks.

## Workflow references

| Reference | Owns |
| --- | --- |
| [Process](workflow/PROCESS.md) | Roles, phases, execution releases and landing |
| [Review](workflow/REVIEW.md) | Quality allocation, seats, rounds, findings and severity |
| [Adjudication](workflow/ADJUDICATION.md) | Independent assessment and paired reconciliation |
| [Orca mapping](workflow/ORCA.md) | Configuration, runtime mapping and worker communication |
| [Binding](workflow/BINDING.md) | Local source maps, readiness and snapshots |
| [Records](workflow/RECORDS.md) | Retained state, evidence, scratch and templates |

## License

Released under the [MIT License](LICENSE).
