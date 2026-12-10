# Installation

Install the package as the `peer` plugin, or link a checkout's skills for
development and writing-only use. Use one mode per engine. A linked `workflow`
set and the plugin can both run successor hooks. Linked skills in
`~/.agents/skills` also overlap with an installed Antigravity plugin. See
[Overlap](#overlap).

Both modes need Node.js 22 or later. The binding tools require Git 2.31 or
later; peer work, succession and supervised workers require Orca and its
installed `orchestration` skill. The YAML and Ajv dependencies ship in
`tools/vendor/`, so neither mode runs npm or downloads anything at run time.
Antigravity registration and observation require the built-in `node:sqlite`
module for read-only root identity in `conversation_summaries.db` and valid
root JSONL, and also use `node:sqlite` for turn classification. Use Node.js
22.13 or later when running its helper or hooks. Older Node 22 builds may lack
the module or require `--experimental-sqlite`. Check the Node executable used
by the hook with `node -e "require('node:sqlite')"`.
[Node.js SQLite API](https://nodejs.org/api/sqlite.html).

## Plugin

The repository distributes one generated payload (`plugins/peer`) in a hybrid
model matched to what each engine's marketplace supports:

- **Claude Code** (`.claude-plugin/marketplace.json`) and **Antigravity**
  (`.antigravity-plugin/marketplace.json`) consume the deterministic,
  SHA-256-pinned GitHub Release archive (`peer-v<version>.zip`) built from
  `plugins/peer`.
- **Codex** (`.agents/plugins/marketplace.json`) selects the Git-backed
  `./plugins/peer` payload directly (archive marketplace sources are not used
  for Codex here).

```sh
claude plugin marketplace add https://github.com/corrabora/peer-skills-and-workflows.git
claude plugin install peer@peer

codex plugin marketplace add https://github.com/corrabora/peer-skills-and-workflows.git
codex plugin add peer@peer

# Antigravity: install from a cloned checkout's generated payload
git clone https://github.com/corrabora/peer-skills-and-workflows.git
cd peer-skills-and-workflows
agy plugin install ./plugins/peer
```

For Antigravity, you can also install from a downloaded GitHub Release archive
instead of cloning the repository. Download `peer-v<version>.zip` and
`SHA256SUMS` from the release, verify the digest, unpack the archive and
install the unpacked `./peer` directory:

```sh
shasum -a 256 -c SHA256SUMS          # or: sha256sum -c SHA256SUMS (Linux)
unzip peer-v<version>.zip
agy plugin install ./peer
```

`.antigravity-plugin/marketplace.json` pins the exact release archive HTTPS URL
and `sha256` digest for catalog validation (`agy plugin validate`) and
preconfigured Antigravity marketplaces. Tested `agy` (`1.5.23`) does not
provide a `marketplace add` subcommand for registering a third-party
marketplace from the CLI.

All catalogs package the generated `plugins/peer` payload, which contains the
skills, workflow references and runtime tools without Git metadata. Repository
inspection can therefore no longer change the installed plugin's Git index
and invalidate Codex hook approval. Linked development installations still use
the authoring checkout. Run authoring and verification commands from that
checkout; onward links in the packaged README and this installation guide to
tests, quality profiles and authoring documentation refer to the
[source repository](https://github.com/corrabora/peer-skills-and-workflows).

Start a new session after installing or updating. Select a packaged skill as
`/peer:<skill>` in Claude Code, `$peer:<skill>` in Codex, or by skill name in
Antigravity; a matching request also selects it automatically. For Codex, add
the [session instructions](../README.md#codex-environment) yourself, then
review the plugin's three successor hooks in `/hooks`; installation never
records hook trust. Without an enabled succession chain, the hooks return
nothing. The installed Antigravity plugin loads its three successor commands
from the payload's root `hooks.json` under the named group `peer-successor`.
Actual changes to the installed payload, including instruction-only updates,
can require fresh hook review. This layout prevents approval churn from Git
metadata; it does not disable content-bound approval.

To try the plugin beside a linked installation, set an absolute, disposable
`CODEX_HOME` or `CLAUDE_CONFIG_DIR` for those commands and sessions, or use a
disposable `HOME` for offline `agy plugin` checks. On macOS, leave `HOME`
unchanged for Claude so it can access the login Keychain. Sign in to that
profile before running models. Your linked setup stays untouched. Before
deleting a Claude test profile, run `claude auth logout` with the same
`CLAUDE_CONFIG_DIR`.

### Update

For **Claude Code** and **Antigravity**, releases are versioned with semver
(`v<version>`): the release workflow publishes `peer-v<version>.zip` and
`SHA256SUMS` as GitHub Release assets automatically when a release PR merges to
`main`, and both archive-backed catalogs pin that exact HTTPS URL and `sha256`
digest. **Codex** continues using unversioned commit-based updates from
`./plugins/peer`.

For Claude Code, third-party marketplaces have automatic updates off by
default. When enabled for `peer`, an interactive session checks after its
first message with a random delay of up to ten minutes. With `version` declared
in `.claude-plugin/plugin.json`, bumping `version` identifies a new release for
Claude Code; an already running session keeps its loaded copy until reload or a
new launch. See Claude's
[update behavior](https://code.claude.com/docs/en/plugins/loading#versions-and-updates).
Codex has an automatic marketplace-upgrade task, but its timing has not been
established by this package's tests; do not rely on a push immediately updating
users. Its [marketplace commands](https://learn.chatgpt.com/docs/developer-commands#codex-plugin-marketplace)
provide the explicit refresh below. For Antigravity, re-running
`agy plugin install <dir>` replaces `~/.gemini/config/plugins/peer` in place;
start a new session after updating.

| Step | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| Refresh the marketplace | `claude plugin marketplace update peer` | `codex plugin marketplace upgrade peer` | pull checkout or download `peer-v<version>.zip` from GitHub Releases and verify `SHA256SUMS` |
| Refresh the installed plugin | `claude plugin update peer@peer` | done by the marketplace upgrade | `agy plugin install ./plugins/peer` (or unpacked `./peer`; replaces existing copy in place) |
| Identify the installed copy | `version` and `installPath` in `claude plugin list --json` | `workflowSource` from the inspection below; `local` is not a commit ID | `version` and `path` in `agy plugin list --json`, plus `workflowSource` below |

Installed plugins contain no Git metadata. To identify the instructions actually
loaded, use Claude's `installPath`,
`${CODEX_HOME:-$HOME/.codex}/plugins/cache/peer/peer/local` for Codex, or
`$HOME/.gemini/config/plugins/peer` for Antigravity as the installed plugin
path. Run its binding helper against a target Git checkout:

```sh
node "<installed plugin>/tools/bind.mjs" inspect --repo "<target checkout>"
```

Read `workflowSource.path`, `digest` and `digestScope` from the JSON. This
inspection creates no binding. The digest identifies the copied instruction
content; it is not a Git commit and need not equal an authoring checkout's
digest, which covers additional files. If inspection cannot establish an
identity, keep it unverified. Agent revision records follow
[Instruction revision](../workflow/RECORDS.md#layout).

Claude Code installs each versioned archive under its cache; Codex replaces its
`local` copy in place; Antigravity replaces `~/.gemini/config/plugins/peer` in
place. Start a new session after updating; hot reload is unverified. The
migration from the old repository-root plugin removes its installed Git
metadata and changes its content fingerprint, so Codex users should expect to
review the three hooks once for this update. Further payload changes can
require another review; routine marketplace Git activity should not.
When an update changes the instructions, tools or plugin metadata, a bound
checkout reports its workflow source as changed: run `bind-agent-workflow` to
refresh the binding. Recorded paths of active succession chains are kept for
recovery, not rewritten.

### Cutting a release (maintainers)

1. Bump the matching semver `version` in `.antigravity-plugin/plugin.json` and
   `.claude-plugin/plugin.json` (keep `.codex-plugin/plugin.json` unversioned).
2. Regenerate the payload with `node tools/generate-plugin.mjs`.
3. Update both archive-backed catalogs from the deterministic archive digest:
   `node tools/package-plugin.mjs --update-catalogs`.
4. Verify locally with `node tools/verify.mjs` and
   `node tools/package-plugin.mjs --check-release`.
5. Open a PR to `main`: the read-only merge gate (`contents: read`) checks
   watched release paths with `node tools/check-release-pr.mjs`. When a
   catalog or versioned manifest changes, it rejects a changed digest reusing
   the immediate base pin URL, runs a read-only hosted GitHub Release asset
   lookup via `gh api` (using `GH_TOKEN` / `gh` authentication), lets
   confirmed HTTP 404 absence continue to exact rebuilt-archive `sha256`
   parity, and fails closed on any published digest mismatch, published
   release without a verifiable matching asset, or indeterminate lookup. After
   merge, the release workflow verifies the event commit checked out on `main`,
   confirms release absence and tag lineage, builds `peer-v<version>.zip` and
   `SHA256SUMS`, creates tag `v<version>` and publishes the GitHub Release
   assets automatically.

Publication always uses the event commit checked out by that workflow run on
`main`. Retrying a failed run re-executes on its original event commit. By
contrast, a later run started on an advanced `main` (for example a subsequent
push or manual dispatch after payload edits change the rebuilt archive digest)
stops on digest parity and publishes nothing rather than uploading a mismatched
archive. Recover by opening a new release PR that bumps the matching semver
`version` in `.antigravity-plugin/plugin.json` and `.claude-plugin/plugin.json`,
regenerates `plugins/peer` and regenerates both archive-backed catalogs with
`node tools/package-plugin.mjs --update-catalogs`.

### Disable and remove

| Action | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| Disable or enable | `claude plugin disable peer@peer`, `claude plugin enable peer@peer` | set `enabled = false` or `true` under `[plugins."peer@peer"]` in `~/.codex/config.toml` (or `$CODEX_HOME`) | `agy plugin disable peer`, `agy plugin enable peer` (persisted in Antigravity `config.json` across reinstalls) |
| Remove the plugin | `claude plugin uninstall peer@peer` | `codex plugin remove peer@peer` | `agy plugin uninstall peer` |
| Remove the marketplace | `claude plugin marketplace remove peer --scope user` | `codex plugin marketplace remove peer` | not applicable (`agy` manages installed copies directly) |

Removal leaves bindings, run records, scratch and succession state in the
[state locations](#state-locations).

### Overlap

A linked `workflow` set and the plugin both supply successor handlers. Writing-only
links install no hooks. Linked skills also appear unqualified beside the
`peer:` ones. Check `/hooks` in Claude and Codex for successor commands from
both sources.

For **Antigravity**, both same-engine and cross-engine overlap can occur because
Antigravity discovers both `~/.gemini/config/plugins/peer` and
`~/.agents/skills`:

- **Same-engine overlap:** installing the Antigravity plugin while also keeping
  linked skills in `~/.agents/skills` exposes the same skill names from both
  locations. Run `agy plugin list --json` and inspect the skill links. With
  linked Antigravity hooks, both sources can run the `peer-successor` group.
  In `agy`, open `/hooks` and compare the commands with the installed plugin
  relative helper and the checkout's absolute helper. Exercise a registered
  root conversation with each source enabled alone to establish which source
  delivered its reminder.
- **Cross-engine overlap (Codex linked + Antigravity plugin):** linking skills
  for Codex populates `~/.agents/skills`, which Antigravity also reads alongside
  `~/.gemini/config/plugins/peer`.

To keep plugins only, run `node tools/install.mjs unlink` from the linked
checkout, which removes only its own links and hooks (for explicit `--engine`
unlinks involving `~/.agents/skills`, see the shared-scope unlink protection
under [Linked checkout](#linked-checkout)); otherwise remove the conflicting
plugin (`agy plugin uninstall peer`, `claude plugin uninstall peer@peer`, or
`codex plugin remove peer@peer`). Nothing removes either installation
automatically.

### Tested compatibility

Native CLI checks ran on macOS in disposable profiles. Capture 33 also
produced byte-identical archives on macOS and Linux x86_64, with a SHA-256
digest matching both catalog pins. Windows archive parity remains unverified
and is outside Plan 0006.

- **Codex CLI (`0.165.0-alpha.1.2`, historic Git layout & `./plugins/peer`):**
  exercised clean install, update, upgrade from the historic repository-root
  Git layout to `./plugins/peer`, disable, removal, packaged `bind.mjs inspect`
  and inactive-chain `successor.mjs hook --engine codex` execution. Copies
  installed without Git metadata; hook identities and simulated approval
  survived installed-copy and marketplace Git inspection (including a
  marketplace index lock), while editing a packaged instruction invalidated
  approval. Approval checks used disposable trust configuration, not the
  `/hooks` screen.
- **Codex CLI (`0.173.0-alpha.4.1`, Git-backed `./plugins/peer`).** Capture 33
  passed local Git-backed marketplace registration, plugin installation,
  installed `bind.mjs inspect`, all three standalone successor hook inputs,
  and removal of the plugin and marketplace.
- **Claude Code (`2.1.309`, historic Git-backed `./plugins/peer` layout prior
  to archive cutover):** exercised clean install, upgrade from the historic
  repository-root Git layout, update, disable, removal, packaged
  `bind.mjs inspect` and inactive-chain `successor.mjs hook --engine claude`
  execution.
- **Claude Code (`2.1.334`, archive-source catalog).** Capture 33 passed clean
  archive installation from a loopback HTTPS origin, wrong-digest refusal,
  upgrade from a local Git checkout registered as a directory marketplace,
  and disable, enable and removal. Claude ran all three installed hooks
  (`SessionStart`, `UserPromptSubmit` and `Stop`) on a completed turn supplied
  by a local Messages API fixture. The production Git-URL upgrade and live
  model backend remain unverified by this exercise.
- **Antigravity CLI (`agy 1.5.23`, unpacked-directory route).**
  `agy plugin validate --strict` passed on both `./plugins/peer`
  and the deterministic `peer-v0.1.0.zip` archive (discovering all sixteen
  skills with zero errors or warnings). In a disposable profile on
  Capture 33, installation from the unpacked directory, listing, inspection,
  disable, enable, replacement reinstall and uninstall passed. A live
  session selected the installed
  `bind-agent-workflow` skill, read its bundled `workflow/BINDING.md`, and ran
  the installed binding helper. The CLI tool sandbox blocked the first
  helper call. Auto mode ran the successful read-only retry outside that
  sandbox. Passing the ZIP directly to `agy plugin install` returned
  `install target must be a directory`.
- **Pending production check.** After publication, validate the published
  archive URL and SHA-256 pinned in both active archive-backed catalogs
  (`.antigravity-plugin/marketplace.json` and `.claude-plugin/marketplace.json`)
  by fetching the archive and verifying its digest.
- **Antigravity succession (`agy 1.5.25` and `1.5.26`, macOS with Orca).**
  In disposable CLI profiles, `agy 1.5.25` Agent Client Protocol (ACP) runs
  observed `PreInvocation` reminders and `Stop` continuations in both native
  plugin and linked installs, and an ordinary `agy 1.5.25` Orca handoff
  completed with external chain storage that required permission prompts
  (unattended operation remains unverified). On both isolated `agy 1.5.26` ACP
  native and linked routes, fresh unregistered `SessionStart` stayed quiet and
  a resumed registered root received its reminder from the first `PreInvocation`
  of the next prompt before the model responded. Interactive `agy 1.5.26` resume
  and steering remain unobserved. Antigravity registration and observation
  require working `node:sqlite`, readable corroborating root registry data in
  `conversation_summaries.db`, and a valid root JSONL transcript. After root
  identity and source checks succeed, steering-metadata, step-match, or
  producer-version problems degrade turn classification only (which requires a
  verified CLI version's matching conversation database and diagnostic logs).
  Continued registration and reminders after a CLI update are verified only by
  deterministic fixtures when those root identity and valid JSONL prerequisites
  hold; live delivery on an actual updated CLI with unverified private telemetry
  remains unobserved. During an observation outage, the observer reports turns
  as unverified and adds no turns: an established verified turn count can still
  meet the turn threshold, an unverified `Stop` continuation supplies no new due
  evidence or transfer authority, and the compaction threshold and a requested
  handoff still apply. Original instruction capture uses the JSONL files. Use
  the explicit observer check when hook delivery is uncertain.
  [Successor mechanics](../skills/successor/references/mechanics.md#hook-reminders).
- **Other unverified surfaces.** Antigravity App and IDE, Codex and Claude desktop apps,
  private-repository authentication, native CLI execution on Linux and
  Windows, other client versions, live-session hot reload, and Codex trust
  through the `/hooks` screen.

Across checked installs, installed payload digests from `bind.mjs inspect`
matched the generated payload without claiming its parent repository's commit.

## Linked checkout

Run the installer from the checkout you want detected or selected engines to use:

```sh
node tools/install.mjs link [<set>] [--engine <codex|claude|antigravity|all>]...
node tools/install.mjs check [<set>] [--engine <codex|claude|antigravity|all>]...
node tools/install.mjs unlink [<set>] [--engine <codex|claude|antigravity|all>]...
```

Without `--engine`, the installer auto-detects present engines from three
signals: CLI availability on `PATH` (`codex`, `claude`, `agy`), engine config
directories (`~/.codex` or absolute `CODEX_HOME`; `~/.claude` or absolute
`CLAUDE_CONFIG_DIR`; `~/.gemini/config` or `~/.gemini/antigravity-cli`), and
existing installer ownership receipts or checkout-owned skill links (so `check`
and `unlink` stay consistent even if a CLI is later removed). Each invocation
reports which engines were selected or skipped and why. When zero engines are
detected, the command exits non-zero without touching the filesystem and tells
you how to pass `--engine`.

Pass repeatable `--engine <name>` (or `--engine all`) to override detection.
Duplicate engine names deduplicate into canonical order (`codex`, `claude`,
`antigravity`); unknown engine names or flags exit with usage code `2`.

`unlink` enforces a preflight shared-directory protection guard for both
single-engine and mixed `--engine` selections across all supported engines —
including `codex` and `antigravity` on `~/.agents/skills`, and `claude` when
the `skills` child of its absolute `CLAUDE_CONFIG_DIR` configuration root
resolves to the shared skill directory (for example
`CLAUDE_CONFIG_DIR=$HOME/.agents`, or a symlink or case alias of that root). Preflight checks for
owned skill removals first (so a no-op unlink that would remove zero owned links
proceeds without resolving directory identities). When owned removals exist,
preflight matches equal resolved paths directly and compares unequal spellings
using native canonical directory identity so symlinks and case-insensitive
directory aliases are detected as the same directory; confirmed absent
directories (`ENOENT` or `ENOTDIR`) keep their resolved spelling. If removing
owned links would affect any detected engine outside the selection, or if an
unexpected filesystem error leaves that overlap indeterminate, `unlink` refuses
with exit code `1` before changing any skill links, hook settings or receipts
(naming the affected peer, directory, and any failed lookup path and error code).
Pass all overlapping engines with `--engine`, omit `--engine`, or pass
`--engine all` to unlink shared skills intentionally.

`writing` installs the seven [writing skills](../README.md#writing-skills).
`workflow` installs binding, the peer skills, successor and the four plan roles,
plus the writing set they depend on. Omit the set to select both.
`unlink workflow` leaves writing installed; `unlink writing` removes it even
when workflow links still depend on it. The tools load their dependencies from
this checkout's `tools/vendor/`, never from the target repository; a missing or
damaged payload is reported by name.

### Skill links

| Engine | Personal skill directory |
| --- | --- |
| Codex | `~/.agents/skills` |
| Antigravity | `~/.agents/skills` (shared with Codex; deduplicated when both are selected) |
| Claude Code | `~/.claude/skills`, or `skills` beneath an absolute `CLAUDE_CONFIG_DIR` |

A relative `CLAUDE_CONFIG_DIR` uses the default directory. Skills are directory
symlinks on macOS and Linux and directory junctions on Windows; junctions need
no administrator rights or Developer Mode. The installer uses its own checkout
as the source. Keep that checkout available: the installer never copies skills.

After updating or moving the checkout, rerun `link [<set>]`. It adds new skills
and repairs dangling links to the same skill in a former checkout after checking
the replacement's `SKILL.md`. Working links to another checkout and other
occupants stay untouched. Resolve reported collisions in your personal setup;
the installer does not guess engine discovery precedence. `unlink` removes only
links into this checkout. An uninspectable destination is reported with its
error code and preserved: `link` fails; `unlink` keeps that entry and continues.
Other filesystem errors stop the command.

Workflow skills resolve `workflow/`, `tools/` and `defaults.yaml` from their real
source directory. Writing skills read regular files in their own `references/`
directories. Edit the [shared guide](writing-guidance.md) and
[record formats](guidance), then run
`node tools/generate-writing-references.mjs`; the copies are generated.

`check [<set>]` verifies package references, the selected personal links and
required hook definitions. Links must point into this checkout, and `SKILL.md`
and required shared files must be readable regular files. Without a set it
checks both sets, so a writing-only installation should use `check writing`.
A successful check does not establish what a running engine session can read.

### Engine access

Confirm that the engine can locate and read the linked skill's required files
from the target repository. `check` validates filesystem access, not the running
session's permissions.

For files outside the skill directory, the previously exercised Claude setup
used `--add-dir <checkout>`; a bare Read allow rule did not supply the checkout's
location or permission to resolve its link. Whether this additional access is
still needed for the current skill-local references is unverified. An added
directory is also editable under the session's permission mode: automatic edit
approval can expose these live shared files to changes unless a permission rule
or protected path prevents them.

For Codex, also apply the printed session instructions as described in
[Codex environment](../README.md#codex-environment). `link` prints this setting
only when `codex` is selected; installation never edits Codex configuration.

### Successor support hooks

Workflow installation merges successor's `SessionStart`, `UserPromptSubmit`
and `Stop` commands into `~/.codex/hooks.json` for Codex and
`~/.claude/settings.json` for Claude. For Antigravity it manages the named
`peer-successor` group in `~/.gemini/config/hooks.json` with `SessionStart`,
`PreInvocation` and `Stop`. Use `node tools/install.mjs link workflow --engine antigravity`
to select Antigravity's hook settings and shared `~/.agents/skills` scope.
An absolute `CODEX_HOME` changes the Codex hook directory; a relative value is rejected
when `codex` is selected. An absolute `CLAUDE_CONFIG_DIR` changes Claude's
settings and skill directories. User hooks apply across repositories; sessions
without an enabled succession chain receive no instructions from them.
Writing-only operations do not install, check or remove these hooks.

The installer records entries it adds in
`.peer-skills-and-workflows-successor-hooks.json` beside each settings file.
Keep these receipts so `unlink` can remove only owned entries. Pre-existing
matching hooks are reused and remain after uninstall. Rerunning `link` repairs
missing owned entries; after a move it updates owned hooks when the former skill
target is missing. Working installations from another checkout, changed
definitions, malformed settings and overlapping locks are reported and
preserved. If hook removal fails, skill links remain for reconciliation. Empty
settings files may remain after removal.

Settings updates are atomic and check the before-state; installer locks do not
serialize outside editors. `check` verifies definitions, not runtime trust or
actual delivery. Review each new or changed Codex definition in `/hooks`, then
verify live delivery. Project-local hook copies may run alongside user hooks;
review obsolete copies before enabling both.
The [successor mechanics](../skills/successor/references/mechanics.md#hook-reminders)
owns hook verification and recovery. The installer never changes trust records.

## State locations

Both modes keep state outside the installed package:

| State | Location |
| --- | --- |
| Binding, configuration and run records of a checkout | `<checkout>/.peer-skills-and-workflows/` |
| Machine-local scratch and external records, macOS | `~/Library/Application Support/PeerSkillsAndWorkflows/` |
| Same, Windows | `%LOCALAPPDATA%\PeerSkillsAndWorkflows\` |
| Same, Linux and others | `$XDG_STATE_HOME/peer-skills-and-workflows/`, else `~/.local/state/peer-skills-and-workflows/` |
| Linked hooks' ownership receipt | `.peer-skills-and-workflows-successor-hooks.json` beside each engine's settings |

The binding keeps the checkout directory out of Git through the local exclude
file; see [Binding](../workflow/BINDING.md) and [Records](../workflow/RECORDS.md).

## Vendored dependencies

`tools/vendor/package-lock.json` pins the runtime dependencies and records
their npm source and integrity; `tools/vendor/manifest.json` records the hash
of each input and installed file. `node tools/verify.mjs` checks the payload
offline. After changing the vendor lockfile, regenerate the payload with npm and
registry access, or a populated npm cache passed with `--cache`:

```sh
node tools/generate-vendor.mjs            # replace node_modules and manifest.json
node tools/generate-vendor.mjs --check    # verify, and compare a fresh regeneration
```

## Git commit hook

`node tools/install-hooks.mjs` installs this package's Git commit gate, preserving
other hook arrangements. It is separate from agent support hooks. See
[Commit gate](../README.md#commit-gate) for checks and
[conventional-commit guidance](guidance/conventional-commits.md) for message rules.
