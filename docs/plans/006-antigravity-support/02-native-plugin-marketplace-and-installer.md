# Increment 2: native plugin, hybrid release archive, catalogs and linked installer

Status: **Ready** (operator selected the hybrid release-archive direction on
2026-12-04: every engine whose marketplace supports release archives points at
the shared deterministic `.zip` + `sha256` archive; Git-only engines such as
Codex remain on `./plugins/peer`). This planning document supplies no
implementation, commit or publication release.

Depends on the accepted direction in
[00-antigravity-support.md](00-antigravity-support.md) and builds on landed
Increment 1 ([01-portability-binding-and-harness.md](01-portability-binding-and-harness.md),
commit `f995146b4e9ddf6f3ea89d77b9b951657af50e59`), because both update the
generated `plugins/peer` payload and [docs/installation.md](../../installation.md).
Does not depend on
[005-user-participant-defaults](../005-user-participant-defaults/PLAN.md).

Outcome enabled: `plugins/peer` ships Antigravity's native manifest alongside
Claude Code and Codex, a deterministic release-archive workflow publishes a
single SHA-256-pinned `.zip` consumed by every archive-capable catalog
(Antigravity and Claude Code now, and future engines such as Copilot later)
while preserving Codex's Git-backed catalog, and `node tools/install.mjs`
auto-detects present engines with transparent reporting and explicit `--engine`
selection across `link`, `check` and `unlink`.

## Objective and observable behavior

1. **Single canonical payload, multi-engine native manifests:** Ship
   `.antigravity-plugin/plugin.json` at the authoring root and copy it into
   `plugins/peer/.antigravity-plugin/plugin.json` through
   [tools/generate-plugin.mjs](../../../tools/generate-plugin.mjs), keeping
   root `plugin.json` and `hooks/hooks.json` absent so Claude Code and Codex
   hook isolation stay intact. `agy plugin validate --strict plugins/peer`
   exits `0` with zero errors or warnings and discovers all sixteen skills.
2. **Hybrid release-archive distribution (extensible to Copilot and later
   engines):** Build one deterministic release archive (`peer-v<version>.zip`)
   directly from the verified `plugins/peer` payload. Verify archive
   buildability, determinism and release-PR digest parity in the read-only PR
   merge gate, and publish unpublished versions automatically on merge to
   `main` as GitHub Release assets. Point every archive-capable engine catalog
   (`.antigravity-plugin/marketplace.json` and `.claude-plugin/marketplace.json`)
   at that same HTTPS release asset URL and SHA-256 digest, while keeping
   `.agents/plugins/marketplace.json` on
   `{"source":"local","path":"./plugins/peer"}` because tested Codex
   (`0.173.0-alpha.4.1`) ignores `archive` sources.
3. **Auto-detecting linked installer with `--engine` override:**
   [tools/install.mjs](../../../tools/install.mjs) auto-detects present engines
   (`codex`, `claude`, `antigravity`) behind an injectable host seam, reports
   detected and skipped engines with their reasons, honors explicit `--engine`
   overrides, deduplicates the shared `~/.agents/skills` directory between
   `codex` and `antigravity`, and scopes support hooks and Codex
   session-instruction output strictly to the selected engines.
4. **Installation, release and overlap documentation:**
   [docs/installation.md](../../installation.md) and [README.md](../../../README.md)
   document hybrid plugin installation and updates (archive-pinned for
   Antigravity and Claude Code; Git-backed for Codex), release tagging and
   archive verification, same-engine and cross-engine (`~/.agents/skills`)
   overlap warnings, and explicit unverified-surface limits.

## Contract

### Engine distribution matrix

| Engine | Distribution mode | Catalog path | Catalog `source` | Manifest in `plugins/peer` |
| --- | --- | --- | --- | --- |
| Antigravity (`agy`) | Release archive (`url` + `sha256`) and direct `agy plugin install` | `.antigravity-plugin/marketplace.json` | `{"url":"https://github.com/corrabora/peer-skills-and-workflows/releases/download/v<ver>/peer-v<ver>.zip","sha256":"<64-hex>"}` | `.antigravity-plugin/plugin.json` (`name`, `version`, `description`) |
| Claude Code (`claude`) | Release archive (`source: "archive"`, `url` + `sha256`) | `.claude-plugin/marketplace.json` | `{"source":"archive","url":"https://github.com/corrabora/peer-skills-and-workflows/releases/download/v<ver>/peer-v<ver>.zip","sha256":"<64-hex>"}` | `.claude-plugin/plugin.json` (`name`, `version`, `description`, `hooks`) |
| Codex (`codex`) | Git-backed local payload (archive sources unsupported in tested `0.173.0-alpha.4.1`) | `.agents/plugins/marketplace.json` | `{"source":"local","path":"./plugins/peer"}` | `.codex-plugin/plugin.json` (`name`, `description`, `skills`, `hooks`) |
| Future engines (e.g. Copilot) | Archive (`url` + `sha256`) where supported by host; else `./plugins/peer` | Engine-native catalog | Same `peer-v<ver>.zip` + `sha256` (or `./plugins/peer`) | Engine-native manifest added to `PAYLOAD_PARTS` |

### Native manifests and payload generation

- Add `.antigravity-plugin/plugin.json` at the repository root and include it
  in `PAYLOAD_PARTS` in
  [tools/lib/plugin-payload.mjs](../../../tools/lib/plugin-payload.mjs) so
  `node tools/generate-plugin.mjs` copies it to
  `plugins/peer/.antigravity-plugin/plugin.json`.
- **Versioning rule across manifests:**
  - Archive-consuming manifests (`.antigravity-plugin/plugin.json` and
    `.claude-plugin/plugin.json`) declare the same semver `version` string
    (starting at `"0.1.0"`). `agy 1.5.23` `agy plugin validate --strict`
    requires `version`, and Claude Code uses `version` to detect updates once
    declared.
  - `.codex-plugin/plugin.json` remains unversioned so Codex's proven
    commit-based `local` cache update behavior stays unchanged.
  - Across all engines, `node "<installed plugin>/tools/bind.mjs" inspect
    --repo "<checkout>"` remains the authoritative content-digest check for
    loaded instructions.
- **No Antigravity hooks in Increment 2:** Omit `plugins/peer/hooks.json` and
  any hook declaration from `.antigravity-plugin/plugin.json`. Antigravity
  `successor` hooks (`plugins/peer/hooks.json` and `~/.gemini/config/hooks.json`)
  and transcript observation belong to Increment 3.
- **Preserved payload invariants:** Keep `plugins/peer/plugin.json`,
  `plugins/peer/hooks/hooks.json` and `plugins/peer/.git` absent; keep every
  payload entry a regular file or directory with zero symlinks; keep all
  sixteen skills and runtime Markdown references resolving inside
  `plugins/peer`.

### Deterministic release archive, catalogs and CI publication

Because the root marketplace catalogs (`.antigravity-plugin/marketplace.json`,
`.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`) are
**not** copied into `plugins/peer`, updating archive-backed catalogs with the
archive's `sha256` never alters `plugins/peer` or invalidates the archive
digest.

- **Deterministic archive builder (new tooling entry point under `tools/`):**
  - Verifies `checkPluginPayload` and `checkPluginPackage` before writing;
    refuses stale payloads, symlinks or output paths inside `plugins/peer`.
  - Produces `peer-v<version>.zip` from `plugins/peer` with deterministic
    sorted POSIX entry order, fixed timestamp (DOS epoch `1980-01-01T00:00:00Z`),
    normalized file permissions (`0o755` for directories and executable files,
    `0o644` for regular files) and no platform-specific extra metadata (no
    macOS resource forks or `.DS_Store`), so rebuilding the same `plugins/peer`
    tree produces byte-identical `.zip` output and an identical lowercase
    64-hex SHA-256 digest across macOS, Linux and Windows.
  - Uses the exact archive root layout verified to work cleanly for **both**
    Antigravity (`agy plugin validate` / `agy plugin install`) and Claude Code
    (`source: "archive"`) — see [Material uncertainties](#material-uncertainties).
- **Archive-backed marketplace catalogs:**
  - `.antigravity-plugin/marketplace.json`: declares marketplace `"peer"` with
    one plugin `"peer"` whose `source` carries `url` (the GitHub Release HTTPS
    URL for `peer-v<ver>.zip`) and `sha256` (lowercase 64-hex digest), matching
    `agy 1.5.23`'s `marketplace.json` schema.
  - `.claude-plugin/marketplace.json`: preserves `name: "peer"`, `owner`, and
    one plugin `"peer"`, updating `plugins[0].source` from `"./plugins/peer"`
    to `{"source":"archive","url":"<same HTTPS URL>","sha256":"<same 64-hex>"}`.
  - `.agents/plugins/marketplace.json`: stays unchanged (`local`,
    `./plugins/peer`, `policy`, `category`).
- **Offline validation ([tools/lib/plugin-package.mjs](../../../tools/lib/plugin-package.mjs)):**
  - Validate `.antigravity-plugin/plugin.json`, `.claude-plugin/plugin.json`
    and `.codex-plugin/plugin.json` (exact allowed keys, `name === 'peer'`,
    non-empty `description`, valid semver `version` matching across archive
    manifests, `version` omitted on Codex).
  - Validate `.antigravity-plugin/marketplace.json`,
    `.claude-plugin/marketplace.json` and `.agents/plugins/marketplace.json`.
  - Enforce cross-catalog archive parity: every archive-backed catalog must
    declare the **exact same** HTTPS GitHub Release `url` (`peer-v<rel>.zip`)
    and 64-hex `sha256` digest, and the archive release version `<rel>` must be
    a valid semver string.
- **PR merge-gate verification ([.github/workflows/gate.yml](../../../.github/workflows/gate.yml), `contents: read`):**
  - Keep `node tools/verify.mjs` 100% offline: validate archive buildability
    and determinism (rebuilding `peer-v<ver>.zip` in a temporary directory with
    no upload), validate catalog structure and cross-catalog parity, and avoid
    failing non-release PRs between releases solely because `plugins/peer` has
    advanced ahead of the last published `v<rel>` archive.
  - Enforce fail-closed digest parity at merge time: whenever a PR modifies an
    archive-backed catalog or bumps the manifest `version`, the merge gate runs
    the explicit release-check mode, rebuilding `peer-v<ver>.zip` from
    `plugins/peer` and asserting exact `version` and `sha256` equality with
    every archive-backed catalog so a mismatched digest can never merge.
- **Automatic post-merge release publication (separate `.github/workflows/release.yml`):**
  - Publish to **GitHub Release assets** (permanent anonymous HTTPS download
    URLs), never GitHub Actions workflow artifacts (which require auth and
    expire) or GitHub's auto-generated `archive/refs/tags/*.zip` (which zip the
    whole repository and do not guarantee stable `sha256` digests).
  - Trigger on `push` to `main` (plus `workflow_dispatch` fallback), using
    pinned action SHAs matching
    [.github/workflows/gate.yml](../../../.github/workflows/gate.yml) and
    least-privilege permissions (`contents: write` scoped strictly to the
    post-merge publication job on `main`, never on PRs).
  - Check whether GitHub Release `v<rel>` (matching the checked-in archive
    catalogs) already exists:
    - If `v<rel>` already exists, exit `0` immediately as a no-op (ordinary
      non-release merge on `main`).
    - If `v<rel>` does not exist yet, run `node tools/verify.mjs`, build the
      deterministic `peer-v<rel>.zip`, assert exact manifest `version` and
      catalog `sha256` equality (fail-closed), create tag `v<rel>`, and upload
      `peer-v<rel>.zip` and `SHA256SUMS` to GitHub Release `v<rel>`.
  - **Bootstrap cutover:** Merging a release PR to `main` publishes the
    matching GitHub Release asset automatically within the post-merge workflow
    run, eliminating manual post-merge tagging and keeping any window before
    the `v0.1.0` asset goes live to that single automated run.

### Antigravity plugin lifecycle (observed on `agy 1.5.23`)

Local isolated-`HOME` probes against `agy 1.5.23` on macOS established:

| Action | Antigravity CLI (`agy 1.5.23`) | Observed effect |
| --- | --- | --- |
| Validate payload | `agy plugin validate --strict plugins/peer` | Exits `0` when `.antigravity-plugin/plugin.json` includes `name`, `version` and `description`; discovers 16 skills (optional `logo` stays an informational note). |
| Validate catalog | `agy plugin validate --strict .antigravity-plugin/marketplace.json` | Requires `source.url` (`https://`) and `source.sha256`, fetches the archive to a temp dir, verifies the digest and validates the plugin inside. |
| Install | `agy plugin install <zip-or-dir>` | Copies the plugin to `~/.gemini/config/plugins/peer`, updates `~/.gemini/config/import_manifest.json` and activates all 16 skills. |
| Update / reinstall | `agy plugin install <zip-or-dir>` | Replaces `~/.gemini/config/plugins/peer` in place (`(replaced existing installation)`). Start a new session after updating. |
| Inspect installed copy | `agy plugin list --json` and `node "$HOME/.gemini/config/plugins/peer/tools/bind.mjs" inspect --repo "<checkout>"` | Reports `name`, `enabled`, `version`, `source: "antigravity"`, `path` and `skills`, plus content `digest` and `digestScope`. |
| Disable / enable | `agy plugin disable peer` / `agy plugin enable peer` | Records `plugins.peer.enabled` in Antigravity `config.json`, persisting across reinstalls. |
| Uninstall | `agy plugin uninstall peer` | Removes `~/.gemini/config/plugins/peer` without touching checkout bindings, runs, scratch or succession state. |

Note: `agy 1.5.23` has no `plugin marketplace add` CLI subcommand (`agy plugin
link` only accepts pre-configured marketplaces). Document both direct archive/local
`agy plugin install` commands and how `.antigravity-plugin/marketplace.json`
serves catalog validation and marketplace registration.

### Auto-detecting linked installer and `--engine` selection

Update [tools/install.mjs](../../../tools/install.mjs),
[tools/lib/paths.mjs](../../../tools/lib/paths.mjs),
[tools/lib/install.mjs](../../../tools/lib/install.mjs) and
[tools/lib/install-support.mjs](../../../tools/lib/install-support.mjs) using
engine-descriptor collaborators under
[code-placement requirements](../../qualities/code-placement.md) and
[object-design requirements](../../qualities/object-design.md) so adding
Copilot or other engines later requires registering one descriptor rather than
expanding conditionals across callers.

- **CLI syntax and argument rules:**
  - `node tools/install.mjs link|check|unlink [<set>] [--engine <name>]...`
  - Supported `<set>` values remain `writing` and `workflow` (omitted selects
    both, preserving `workflow` -> `writing` dependency expansion on `link` and
    `check`, and non-cascading removal on `unlink`).
  - Supported `--engine` values: `codex`, `claude`, `antigravity` and `all`.
    `--engine` is repeatable and may appear before or after `[<set>]` following
    the subcommand.
  - Duplicate explicit `--engine` selections deduplicate silently into canonical
    engine order (`codex`, `claude`, `antigravity`).
  - Unknown engine names (such as `gemini`), unknown flags, missing option
    values or extra positional arguments fail before any filesystem operation
    with exit code `2` and usage text naming valid sets and engines.
- **Engine detection (when `--engine` is omitted):**
  - Keep detection behind an injectable host seam (taking `host`, filesystem
    probe and `PATH` command probe) so offline tests never depend on which CLIs
    exist on the machine running `node tools/verify.mjs`.
  - Detect an engine when any of its three signals holds:
    1. **CLI on `PATH`:** `codex` for `codex`, `claude` for `claude`, `agy` for
       `antigravity` (using platform executable semantics such as `PATHEXT` on
       Windows).
    2. **Engine config directory exists:** `$CODEX_HOME` (when absolute) or
       `~/.codex` for `codex`; `$CLAUDE_CONFIG_DIR` (when absolute) or
       `~/.claude` for `claude`; `~/.gemini/config` or
       `~/.gemini/antigravity-cli` for `antigravity`.
    3. **Existing installer ownership evidence** (preserving `check` and
       `unlink` consistency after a CLI is removed):
       - Hook ownership receipt
         `.peer-skills-and-workflows-successor-hooks.json` in `codex` or
         `claude` config directories selects that engine.
       - Existing skill links owned by this checkout in `~/.claude/skills`
         select `claude`.
       - Existing skill links owned by this checkout in `~/.agents/skills`, when
         neither `codex` nor `antigravity` matched signals 1–2, still include
         the shared `~/.agents/skills` skill scope for `check` and `unlink`
         without fabricating `codex` hook management.
  - **Zero engines detected:** Exit `1` without creating directories or
    modifying files. Report each checked engine, why it was skipped, and how to
    specify `--engine <name>` explicitly.
  - **Transparent output:** Print a concise selection summary naming each
    selected engine and its trigger reason (detection signal or explicit
    `--engine`) and each skipped engine (`not detected`).
- **Scoped skill links, hooks and Codex instructions:**
  - Deduplicate personal skill scopes across selected engines so selecting both
    `codex` and `antigravity` processes `~/.agents/skills` once rather than
    twice. Preserve all existing symlink/junction creation, dangling-link
    repair, foreign-occupant refusal, `checkLinks` and `checkReferences` rules.
  - Scope `supportHooks` in
    [tools/lib/install-support.mjs](../../../tools/lib/install-support.mjs)
    strictly to selected hook-bearing engines (`codex` and `claude` in
    Increment 2; Antigravity linked hooks are Increment 3):
    - An `antigravity`-only selection manages `~/.agents/skills` only, never
      creates, checks or modifies `~/.codex/hooks.json` or
      `~/.claude/settings.json`, never prints Codex `developer_instructions`,
      and prints a one-line notice during `workflow` `link`/`check` that
      Antigravity `successor` hooks are not yet managed in this release.
    - Print the Codex `developer_instructions` block on `link` only when
      `codex` is selected.
    - Reject a relative `CODEX_HOME` only when `codex` is selected or probed
      for `codex` hook scope, so an explicit `--engine claude` or `--engine
      antigravity` run is not blocked by an unrelated `CODEX_HOME`.
  - **Shared `~/.agents/skills` unlink warning:** When `unlink` removes owned
    links from `~/.agents/skills` under an explicit single-engine selection
    (`--engine codex` or `--engine antigravity`) while the other sharing engine
    is detected as present, perform the requested unlink and print a clear
    warning that `~/.agents/skills` is shared with the other detected engine.

### Documentation and overlap guidance

- Update [docs/installation.md](../../installation.md) and
  [README.md](../../../README.md):
  - Document the hybrid distribution model clearly: Antigravity and Claude Code
    consume SHA-256-pinned GitHub Release archives (`peer-v<version>.zip`),
    while Codex consumes the Git-backed `./plugins/peer` catalog; include
    install, release-update, inspection (`agy plugin list --json`,
    `claude plugin list --json`, `bind.mjs inspect`), disable/enable and
    uninstall steps for all three engines.
  - Document the release cutting procedure (bump version, regenerate
    `plugins/peer`, build deterministic `.zip` and update archive catalogs,
    merge through the PR digest-parity gate, and let the post-merge `main`
    workflow verify, tag `v<version>` and publish `peer-v<version>.zip` +
    `SHA256SUMS`).
  - Document auto-detection, `--engine` selection, shared `~/.agents/skills`
    ownership and the single-engine unlink warning under **Linked checkout**.
  - Extend **Overlap** to cover both same-engine overlap (Antigravity plugin at
    `~/.gemini/config/plugins/peer` plus linked `~/.agents/skills`) and
    cross-engine overlap (Codex linked `~/.agents/skills` plus Antigravity
    native plugin, because Antigravity also reads `~/.agents/skills`), with
    concrete inspection and resolution steps.
  - Keep **Tested compatibility** honest: record only exercised OS, CLI
    versions and install source forms; explicitly mark Antigravity App,
    Antigravity IDE, Windows/Linux, private Git authentication and Antigravity
    `successor` hooks/transcripts (Increment 3) as unverified or not yet
    shipped.
- Regenerate `plugins/peer` with `node tools/generate-plugin.mjs` so packaged
  copies of [docs/installation.md](../../installation.md),
  [README.md](../../../README.md), installer tools and manifests stay
  byte-identical to authoring sources.

## Acceptance and verification intent

Before review and landing, finalize each criterion below into named tests,
commands and retained native evidence:

| Criterion | Planned verification boundary |
| --- | --- |
| `.antigravity-plugin/plugin.json` and versioned `.claude-plugin/plugin.json` ship in `plugins/peer`, archive catalogs match on `url` and `sha256`, Codex stays on `./plugins/peer`, and prohibitions (`plugin.json`, `hooks/hooks.json`, `.git`, zero symlinks) hold | Offline tests in `tools/test/plugin-package.test.mjs` and `tools/test/plugin-payload.test.mjs` (including mutations for missing/mismatched versions, mismatched catalog `url`/`sha256`, non-HTTPS archive URLs, Codex version leak, and payload drift) plus `node tools/generate-plugin.mjs --check` and `node tools/verify.mjs`. |
| Deterministic archive builder produces byte-identical `.zip` and `sha256` across repeated builds, refuses stale/linked payloads, and its release check enforces exact digest parity with archive catalogs | Dedicated offline unit tests for the archive builder (repeated-build byte equality, sorted entries, normalized timestamps/modes, symlink/stale-payload refusal, and release-check pass/fail on matching vs mismatched catalog `sha256`). |
| PR merge gate and post-merge release workflow use least-privilege permissions, pinned action SHAs, verify digest parity on release PRs, no-op on already-published releases and fail closed on version/digest mismatch | Offline workflow assertions in `tools/test/ci-workflows.test.mjs`. |
| `agy plugin validate --strict` passes on both `plugins/peer` and the generated `.zip` (and on `.antigravity-plugin/marketplace.json` once the release URL is live or served over HTTPS) with zero errors or warnings and 16 discovered skills | Native `agy` validation outputs retained in review evidence. |
| Isolated Antigravity and Claude Code archive installs, updates, disable/enable, uninstall and runtime skill/tool execution work from the shared `.zip`, and Codex Git-backed loading + hook isolation stay intact | Disposable-profile native exercises: (a) `agy` install from the generated `.zip`, `list --json`, `bind.mjs inspect`, live skill invocation reading a sibling reference from `~/.gemini/config/plugins/peer`, `disable`/`enable`, replace-in-place update, `uninstall`; (b) Claude Code `source: "archive"` install, versioned update and hook execution in a disposable `CLAUDE_CONFIG_DIR` (including upgrade from prior `./plugins/peer`); (c) Codex disposable `CODEX_HOME` install and hook-isolation regression check with `.antigravity-plugin/plugin.json` present. |
| Auto-detection detects engines from CLI on `PATH`, config dir and existing receipts/links behind an injectable seam, reports detected/skipped reasons, and fails clearly when zero engines are detected | Deterministic offline tests covering every signal per engine, zero-engine refusal, removed-CLI `check`/`unlink` continuity via receipts and owned links, and cross-platform path mapping (macOS/Linux/Windows). |
| Explicit `--engine` overrides work across `link`, `check` and `unlink` with deduplicated `~/.agents/skills`, scoped support hooks, scoped Codex instructions, shared-scope unlink warning and exit-2 usage errors on invalid inputs | Deterministic offline CLI and library tests covering single-engine (`antigravity`, `claude`, `codex`), combined (`codex` + `antigravity`, `all`), duplicates, unknown engines/flags, `antigravity`-only hook/instruction non-interference, and `unlink` shared-scope warning. |
| Existing installer test suites remain deterministic regardless of which CLIs exist on the host machine | Updated `tools/test/install.test.mjs`, `tools/test/install-support.test.mjs` and `tools/test/paths.test.mjs` passing under `node tools/verify.mjs` with an isolated/stubbed detection environment. |
| Documentation and generated payload pass all repository gates and reference checks | `node tools/verify.mjs` (`javascript-lint`, `plugin-package`, `plugin-payload`, `package-references`, house lints and full test suite) and `node devops/scripts/evidence.mjs capture` on the staged candidate. |

## Material uncertainties

Verify these items during implementation before landing:

1. **Shared `.zip` archive root layout across Antigravity and Claude Code:**
   Confirm whether both `agy plugin validate`/`install <zip>` and Claude Code
   `source: "archive"` accept the same `.zip` root layout (files at archive
   root vs. wrapped in a single top-level `peer/` folder). If the two hosts
   require incompatible root layouts, record that finding and decide whether to
   normalize at packaging time or publish per-layout assets before landing.
2. **Claude Code `source: "archive"` live behavior and upgrade path:**
   Claude Code's `archive` marketplace source is verified from documentation
   (v2.1.224+) and has not yet been executed live on this checkout's target
   Claude CLI. Verify exact schema fields, `sha256` verification, `version`-based
   update detection, and clean upgrade for users who previously installed from
   the relative `"./plugins/peer"` catalog.
3. **First-release (`v0.1.0`) cutover and end-to-end post-merge publication:**
   Because `.claude-plugin/marketplace.json` and
   `.antigravity-plugin/marketplace.json` reference the GitHub Release URL for
   `v0.1.0`, live HTTPS fetch validation requires the `v0.1.0` GitHub Release
   asset to exist. During implementation, verify archive extraction, `sha256`
   checking and catalog validation offline and against a local archive/test
   server first, then confirm the post-merge `release.yml` workflow publishes
   `v0.1.0` cleanly on merge to `main` before claiming live public-URL installs
   in [docs/installation.md](../../installation.md).
4. **Live Antigravity skill invocation, namespacing and overlap precedence:**
   Verify in a disposable `HOME` and workspace that `agy` loads a packaged
   skill from `~/.gemini/config/plugins/peer`, resolves sibling references and
   vendored tools (`tools/bind.mjs inspect`) without reaching back to an author
   checkout, and observe exact skill namespacing and overlap precedence when
   `~/.agents/skills` also holds linked skills.
5. **Deterministic zip implementation without adding third-party dependencies:**
   Keep zero new runtime dependencies (and avoid bloating `tools/vendor/`).
   Verify whether Node's built-in `node:zlib` (pure-JS minimal ZIP writer over
   `zlib.deflateRawSync` + `zlib.crc32`) or an existing platform-independent
   approach produces deterministic, cross-platform (macOS/Linux/Windows) ZIP
   bytes cleanly within the repository's lint and security boundaries.

## Exit criteria

1. `.antigravity-plugin/plugin.json`, `.antigravity-plugin/marketplace.json`,
   `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`,
   deterministic archive packaging and release workflow,
   [tools/lib/plugin-payload.mjs](../../../tools/lib/plugin-payload.mjs),
   [tools/lib/plugin-package.mjs](../../../tools/lib/plugin-package.mjs),
   [tools/install.mjs](../../../tools/install.mjs),
   [tools/lib/paths.mjs](../../../tools/lib/paths.mjs),
   [tools/lib/install.mjs](../../../tools/lib/install.mjs),
   [tools/lib/install-support.mjs](../../../tools/lib/install-support.mjs),
   [docs/installation.md](../../installation.md), [README.md](../../../README.md)
   and generated `plugins/peer` are updated and synchronized.
2. Offline unit, CLI and workflow tests cover every deterministic packaging,
   archive determinism, catalog parity, CI release-gate, engine detection,
   `--engine` override, shared-scope deduplication, hook-scoping and
   zero-engine refusal rule, and `node tools/verify.mjs` passes with zero
   warnings or house-lint findings.
3. Native `agy plugin validate --strict` and disposable-profile exercises for
   Antigravity (`.zip` install, runtime skill/tool execution, disable/enable,
   update, uninstall), Claude Code (`source: "archive"` install/update/hooks)
   and Codex (Git-backed non-regression) succeed with retained evidence and
   explicit unverified-surface disclosures.
4. This document's acceptance criteria are finalized into named checks and
   scenarios, and [00-antigravity-support.md](00-antigravity-support.md) is
   updated in the same landing commit to reflect Increment 2 delivery.

Proposed landing commit subject:
`feat(antigravity): add hybrid release archive packaging, native manifest and auto-detecting installer`
