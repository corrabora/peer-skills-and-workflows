# Increment 2: native plugin, hybrid release archive, catalogs and linked installer

The Phase 02 landing commit delivers the implementation described here.
The local native CLI results below are from Capture 33.
Operator selected the hybrid release-archive direction on 2026-12-04: every
engine whose marketplace supports release archives points at the shared
deterministic `.zip` + `sha256` archive; Git-only engines such as Codex remain
on `./plugins/peer`.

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
   `{"source":"local","path":"./plugins/peer"}` for Codex's Git-backed route.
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
| Antigravity (`agy`) | Release archive (`url` + `sha256`) and CLI installation from the unpacked archive | `.antigravity-plugin/marketplace.json` | `{"url":"https://github.com/corrabora/peer-skills-and-workflows/releases/download/v<ver>/peer-v<ver>.zip","sha256":"<64-hex>"}` | `.antigravity-plugin/plugin.json` (`name`, `version`, `description`) |
| Claude Code (`claude`) | Release archive (`source: "archive"`, `url` + `sha256`) | `.claude-plugin/marketplace.json` | `{"source":"archive","url":"https://github.com/corrabora/peer-skills-and-workflows/releases/download/v<ver>/peer-v<ver>.zip","sha256":"<64-hex>"}` | `.claude-plugin/plugin.json` (`name`, `version`, `description`, `hooks`) |
| Codex (`codex`) | Git-backed local payload | `.agents/plugins/marketplace.json` | `{"source":"local","path":"./plugins/peer"}` | `.codex-plugin/plugin.json` (`name`, `description`, `skills`, `hooks`) |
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

- **Deterministic archive builder ([tools/package-plugin.mjs](../../../tools/package-plugin.mjs), [tools/lib/plugin-archive.mjs](../../../tools/lib/plugin-archive.mjs), [tools/lib/plugin-archive-format.mjs](../../../tools/lib/plugin-archive-format.mjs)):**
  - Verifies both `checkPluginPayload` and `checkPluginPackage` before emitting
    any archive, checksum or catalog output; jointly preflights both effective
    output destinations, refusing stale payloads, symlinks, non-regular
    targets, destinations inside `plugins/peer` (including through parent
    aliases or file-identity aliases to payload files), same-identity,
    case-ambiguous and ancestor-related archive/checksum pairs, while reporting
    any already-written archive if a subsequent checksum write fails on I/O.
  - Produces `peer-v<version>.zip` from `plugins/peer` with deterministic
    sorted POSIX entry order, fixed timestamp (DOS epoch `1980-01-01T00:00:00Z`),
    a private package-owned executable-mode rule (`0o755` for directories and
    the bundled YAML executable `tools/vendor/node_modules/yaml/bin.mjs`,
    `0o644` for all other regular files), LF checkout attributes in
    [.gitattributes](../../../.gitattributes) for archive text inputs and their
    authoring sources, and no platform-specific extra metadata (no macOS
    resource forks or `.DS_Store`), so rebuilding the same `plugins/peer` tree
    produces deterministic `.zip` bytes and a lowercase 64-hex SHA-256
    digest. Phase 02 verifies same-tree archive parity on macOS and Linux.
    Windows verification is outside Plan 0006, including its landing criteria.
  - Uses the `peer/` top-level archive layout. Capture 33 passed strict ZIP
    validation and installation from the unpacked directory on `agy 1.5.23`,
    and archive-source installation on Claude Code. See
    [Settled findings and remaining limits](#settled-findings-and-remaining-limits)
    for the observed routes and proof limits.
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
- **PR merge-gate verification ([.github/workflows/gate.yml](../../../.github/workflows/gate.yml), [tools/check-release-pr.mjs](../../../tools/check-release-pr.mjs), [tools/lib/release-workflows.mjs](../../../tools/lib/release-workflows.mjs), `contents: read`):**
  - Keep `node tools/verify.mjs` 100% offline: validate archive buildability
    and determinism (rebuilding `peer-v<ver>.zip` with no upload), validate
    catalog structure and cross-catalog parity, and avoid failing non-release
    PRs between releases solely because `plugins/peer` has advanced ahead of
    the last published `v<rel>` archive.
  - Enforce fail-closed digest parity at merge time via
    `node tools/check-release-pr.mjs --base "$BASE_SHA" --repo "${GITHUB_REPOSITORY}"`:
    verify `git diff` exit status before skipping (skipping only on a
    successful empty diff of watched release paths); whenever a PR modifies an
    archive-backed catalog or versioned manifest, reject any changed `sha256`
    reusing the immediate base pin URL, perform a read-only GitHub lookup of
    the target version's published asset identity (refusing a digest mismatch,
    a published release without a verifiable matching asset, or an
    indeterminate lookup, while letting confirmed absence continue), and run
    exact rebuilt-archive parity (`checkReleaseParity`) so a mismatched digest
    can never merge.
- **Automatic post-merge release publication ([.github/workflows/release.yml](../../../.github/workflows/release.yml), [tools/check-release-state.mjs](../../../tools/check-release-state.mjs), [tools/lib/release-workflows.mjs](../../../tools/lib/release-workflows.mjs)):**
  - Publish to **GitHub Release assets** (permanent anonymous HTTPS download
    URLs), never GitHub Actions workflow artifacts (which require auth and
    expire) or GitHub's auto-generated `archive/refs/tags/*.zip` (which zip the
    whole repository and do not guarantee stable `sha256` digests).
  - Trigger on `push` to `main` (plus `workflow_dispatch` fallback), guard the
    write-capable `release` job with `if: github.ref == 'refs/heads/main'`, use
    pinned action SHAs matching
    [.github/workflows/gate.yml](../../../.github/workflows/gate.yml), and keep
    least-privilege permissions (`contents: write` scoped strictly to the
    post-merge publication job on `main`, never on PRs).
  - Run `node tools/check-release-state.mjs --sha "${GITHUB_SHA}" --repo "${GITHUB_REPOSITORY}" --github-output "${GITHUB_OUTPUT}"`:
    - If GitHub Release `v<rel>` already exists, exit `0` and skip cleanly
      (ordinary non-release merge on `main`).
    - Only confirmed release absence (HTTP 404 Not Found) proceeds; any lookup
      failure stops immediately.
    - If tag `v<rel>` already exists while the release is absent, verify the
      tag (including annotated tag dereference) resolves to the validated event
      commit (`$GITHUB_SHA`), permitting same-target recovery and failing on
      any conflicting tag target.
    - When cleared to publish, run `node tools/verify.mjs`, run
      `node tools/package-plugin.mjs --check-release --tag "v<rel>"`, build the
      deterministic `peer-v<rel>.zip` and `SHA256SUMS`, and publish them to
      GitHub Release `v<rel>` targeting `$GITHUB_SHA`.
  - **Bootstrap cutover:** Merging a release PR to `main` publishes the
    matching GitHub Release asset automatically within the post-merge workflow
    run, eliminating manual post-merge tagging and keeping any window before
    the `v0.1.0` asset goes live to that single automated run.

### Antigravity plugin lifecycle (observed locally on `agy 1.5.23`)

Local isolated-`HOME` probes against `agy 1.5.23` on macOS established the
following observed operations (remote catalog fetch over HTTPS is pending
production publication and tracked under
[Settled findings and remaining limits](#settled-findings-and-remaining-limits)):

| Action | Antigravity CLI (`agy 1.5.23`) | Observed effect and evidence scope |
| --- | --- | --- |
| Strict local validation (directory and ZIP) | `agy plugin validate --strict plugins/peer` and `agy plugin validate --strict peer-v0.1.0.zip` | Strict validation on macOS (`agy 1.5.23`) discovers all 16 skills with zero errors or warnings and an informational `no logo` notice. Capture 33 repeated the ZIP check on the exact archive. |
| Install (unpacked directory) | `agy plugin install <unpacked-dir>` | Capture 33 installed a byte-identical copy of the unpacked archive at `~/.gemini/config/plugins/peer` in a disposable profile. Passing the ZIP directly returned `install target must be a directory` (`F-0099`). |
| Update / reinstall (unpacked directory) | `agy plugin install <unpacked-dir>` | Historical Cycle 020 receipt: replaced `~/.gemini/config/plugins/peer` in place (`(replaced existing installation)`). Start a new session after updating. |
| Inspect installed copy | `agy plugin list --json` and `node "$HOME/.gemini/config/plugins/peer/tools/bind.mjs" inspect --repo "<checkout>"` | Historical Cycle 020 receipt: reported `name`, `enabled`, `version`, `source: "antigravity"`, `path` and `skills`, plus content `digest` and `digestScope`. |
| Live installed skill | Ask `agy` to run the installed `bind-agent-workflow` skill in check mode | Capture 33 selected the installed skill, read its bundled `workflow/BINDING.md`, and returned the installed helper's payload digest in an isolated workspace. The successful read-only helper retry ran in Auto mode outside the CLI tool sandbox. |
| Disable / enable | `agy plugin disable peer` / `agy plugin enable peer` | Historical Cycle 020 receipt: recorded `plugins.peer.enabled` in Antigravity `config.json`, persisting across reinstalls. |
| Uninstall | `agy plugin uninstall peer` | Historical Cycle 020 receipt: removed `~/.gemini/config/plugins/peer` without touching checkout bindings, runs, scratch or succession state. |

Note: `agy 1.5.23` has no `plugin marketplace add` CLI subcommand (`agy plugin
link` only accepts pre-configured marketplaces). Document both direct
checkout/unpacked-archive `agy plugin install` commands and how
`.antigravity-plugin/marketplace.json` serves catalog validation and
preconfigured marketplace registration.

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
  - **Shared `~/.agents/skills` unlink protection (`OG-0108`, `OG-0119`, `OG-0120`):**
    Before modifying any skill links, hook settings or receipts during `unlink`,
    inspect the actual removal scopes and requested sets with the owned-removal
    check first; if zero owned links would be removed, proceed without resolving
    directory identities. When owned removals exist, compare each removal
    directory against every detected, unselected supported engine's skill
    directory — including `codex` and `antigravity` on `~/.agents/skills`, and
    `claude` when the `skills` child of its absolute `CLAUDE_CONFIG_DIR`
    configuration root resolves to that shared skill directory (for example
    `CLAUDE_CONFIG_DIR=$HOME/.agents`, or an alias of that root; `OG-0120`) —
    for both single-engine and mixed `--engine` selections. Match
    equal resolved path strings directly and compare unequal spellings via the
    native `canonical()` directory identity helper (`OG-0119`) so symlink and
    case-insensitive directory aliases are caught; confirmed absent directories
    (`ENOENT` or `ENOTDIR`) keep their resolved spelling. Whenever an owned
    removal overlaps a detected unselected engine, or an unexpected filesystem
    lookup error leaves that overlap indeterminate, refuse the entire `unlink`
    with exit code `1` before changing any skill links, hook settings or
    receipts, naming the protected peer(s), removal directory, any failed lookup
    path and filesystem code, and how to include the overlapping engine(s) or
    use `--engine all` / auto-detect to unlink intentionally.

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
    ownership and the preflight shared-scope unlink protection under **Linked
    checkout** (referenced from **Overlap**).
  - Extend **Overlap** to cover both same-engine overlap (Antigravity plugin at
    `~/.gemini/config/plugins/peer` plus linked `~/.agents/skills`) and
    cross-engine overlap (Codex linked `~/.agents/skills` plus Antigravity
    native plugin, because Antigravity also reads `~/.agents/skills`), with
    concrete inspection and resolution steps.
  - In **Tested compatibility**, record the exercised OS, CLI versions and
    install routes. Distinguish macOS and Linux archive parity from native CLI
    execution on macOS. Mark Antigravity App and IDE, Linux and Windows native
    CLI execution, private Git authentication and Antigravity `successor`
    hooks and transcripts (Increment 3) as unverified.
- Regenerate `plugins/peer` with `node tools/generate-plugin.mjs` so packaged
  copies of [docs/installation.md](../../installation.md),
  [README.md](../../../README.md), installer tools and manifests stay
  byte-identical to authoring sources.

## Acceptance and verification criteria

Each criterion maps to offline checks or native CLI exercises. Verification
output belongs in local development or review records.

| Criterion | Named checks and scenarios |
| --- | --- |
| `.antigravity-plugin/plugin.json` and versioned `.claude-plugin/plugin.json` ship in `plugins/peer`, archive catalogs match on `url` and `sha256`, Codex stays on `./plugins/peer`, and prohibitions (`plugin.json`, `hooks/hooks.json`, `.git`, zero symlinks) hold | `tools/test/plugin-package.test.mjs` (`root catalogs and payload follow the hybrid release-archive and Git-backed contract`; `the offline gate validates the native package and rejects drift`), `tools/test/plugin-payload.test.mjs`, `tools/test/plugin-distribution.test.mjs`, `node tools/generate-plugin.mjs --check`, and `node tools/verify.mjs`. |
| Deterministic archive builder produces byte-identical `.zip` and `sha256` using Node built-ins only and a private package-owned executable-mode rule, enforces payload and package preflight plus joint destination safety (collisions, native case equivalence, Unicode normalization equivalence, ancestor pairs, payload/file-identity aliases, partial-write reporting), keeps ordinary baseline edits buildable, and enforces exact digest parity at the release boundary | `tools/test/plugin-archive.test.mjs` (`deterministic ZIP builder produces byte-identical archives with normalized headers and package-owned modes`; `checkout-mode perturbation leaves archive bytes and SHA-256 unchanged, and .gitattributes enforces LF inputs`; `archive URL parser accepts only HTTPS GitHub Release URLs for peer-v<semver>.zip`; `both writers refuse a synchronized but structurally invalid package before emitting any output`; `writePluginArchive preflights both destinations together, refuses collisions, nonregular targets, payload aliases, and reports partial writes`; `writePluginArchive refuses native case-equivalent and Unicode normalization-equivalent leaf and ancestor pairs before writing`; `ordinary synchronized edits with old consistent pins pass baseline checks while --check-release refuses them`; `updateArchiveCatalogs and checkReleaseParity enforce fail-closed tag, URL and digest equality`; `package-plugin CLI builds archive + SHA256SUMS on actual tree and rejects bad flags with exit 2`), `node tools/package-plugin.mjs --check-release`, and a same-tree macOS and Linux comparison of the ZIP bytes and both SHA-256 pins. Capture 33 passed the comparison (`F-0115`). |
| Catalog refresh prepares verified private copies of both starting catalogs before either write, refuses with unchanged catalogs on preparation failure, verifies restoration by final readback for normal retry, retains both verified copies with an actionable original-cause error for any altered or unreadable target, reports cleanup failures, and preserves exit 0, complete JSON stdout and an actionable stderr warning on `--update-catalogs --json` cleanup failure | `tools/test/plugin-archive.test.mjs` (`updateArchiveCatalogs verifies preparation refusal, rollback and retry, incomplete recovery, cleanup failures and readback after restore exceptions`; `package-plugin CLI --update-catalogs --json warns on stderr while preserving exit 0 and JSON stdout on cleanup failure`). |
| PR merge gate and post-merge release workflow use least-privilege permissions, pinned action SHAs, job-level `main` guard, fail-closed `git diff` / reused-URL / hosted published-asset lookup (including bounded binary fallback and subprocess error/signal rejection) on release PRs, confirmed-absence / tag-target verification on `main`, and fail-closed digest parity | `tools/test/ci-workflows.test.mjs` (`the PR merge gate enforces archive digest parity on release PRs while staying read-only`; `the post-merge release workflow publishes deterministic archives on main with least privilege and pinned actions`) and `tools/test/release-workflows.test.mjs` (`checkReleasePr fails closed on git diff errors, skips only on clean empty diff, and propagates parity failures`; `checkReleasePr covers bootstrap, unchanged pins, rejected URL reuse with changed digest, hosted release asset checks, and pinned new versions`; `production gh adapter handles full-size binary fallback, over-limit refusal, and rejects process errors or signals before 404 classification`; `checkReleaseState handles present, absent, lookup-failed, matching-tag recovery and conflicting-tag outcomes`; `release workflow CLIs reject missing or invalid flags with exit 2`). |
| `agy plugin validate --strict` passes on both `plugins/peer` and the deterministic `peer-v0.1.0.zip` archive with zero errors or warnings and 16 discovered skills | Native `agy 1.5.23` validation against `plugins/peer` and the rebuilt `peer-v0.1.0.zip` (`16` skills discovered, zero errors or warnings, informational `no logo` generic-icon notice). |
| Native acceptance exercises on the exact candidate cover Antigravity unpacked installation and a live installed-skill session, Claude Code archive installation, upgrade, hooks and lifecycle, and Codex Git-backed non-regression | Capture 33 passed the scoped native exercises (`F-0099`, `F-0100`, `F-0125`). See [Settled findings and remaining limits](#settled-findings-and-remaining-limits) for the tested client versions, checks and evidence limits. |
| Auto-detection detects engines from CLI on `PATH`, directory-only config paths, file-only receipts and injectable owned links, keeps built-in descriptors deeply frozen, reports detected/skipped reasons, limits orphan shared recovery to `check`/`unlink`, and fails clearly when zero engines are detected | `tools/test/install-engines.test.mjs` (`detectEngines recognizes CLI on PATH, config directories, ownership receipts and existing links`; `detectEngines simulates Windows Path/PATHEXT lookup and deduplicates shared scopes across platforms`; `built-in engine descriptors are deeply frozen while replacement descriptor lists resolve cleanly`; `detectEngines requires directories for config paths and regular files for receipts via injected stat`; `owned-link detection is injectable for Claude and shared-scope positive, foreign and absent branches`; `CLI refuses with exit 1 when zero engines are detected and creates no files`). |
| Explicit `--engine` overrides work across `link`, `check` and `unlink` with descriptor-owned skill/hook/receipt scopes, deduplicated `~/.agents/skills`, scoped support hooks and Codex instructions, preflight shared-scope unlink protection (single-engine and mixed selections, exact/symlink/case directory identity, confirmed-absence and indeterminate lookup-error handling, and detected overlapping Claude protection) and exit-2 usage errors on invalid inputs | `tools/test/install-engines.test.mjs` (`resolveEngines deduplicates explicit --engine names, expands all, and refuses unknown engines`; `CLI --engine antigravity links ~/.agents/skills without touching Codex/Claude hooks or printing Codex instructions`; `Claude-only link preserves Claude scope and ignores orphaned shared ~/.agents/skills links`; `unlink refuses before changing links or hook settings when an unselected detected sharing peer owns shared skills`; `unlink refuses Claude-only removal when CLAUDE_CONFIG_DIR targets detected Antigravity shared skills`; `unlink detects symlink and case aliases of ~/.agents/skills and preserves confirmed-absence controls`; `unlink refuses with diagnostics on unexpected directory-identity lookup errors only when owned links would be removed`; `unlink protects a detected unselected Claude install overlapping the shared skills directory`; `CLI rejects unknown --engine values and unknown flags with exit 2`) and `tools/test/install-support.test.mjs` (`CLI pipeline writes, checks, discovers and removes both hook settings and receipt at a nondefault descriptor-resolved location`). |
| Existing installer test suites remain deterministic regardless of which CLIs exist on the host machine | `tools/test/install.test.mjs`, `tools/test/install-support.test.mjs` and `tools/test/paths.test.mjs` passing with isolated `PATH` and explicit engine selection under `node tools/verify.mjs`. |
| Documentation and generated payload pass all repository gates and reference checks | Run `node tools/verify.mjs` (`javascript-lint`, `plugin-package`, `plugin-payload`, `package-references`, house lints and full test suite) against the exact staged candidate. |

## Settled findings and remaining limits

The results below apply to Capture 33, staged tree
`0a3d8bae7a5837cfae4f6f0a65e763e648ddce24`. Retained review evidence
identifies the exact archive and proof receipts.

1. **Archive parity (`F-0115`).** The pure-JavaScript builder uses a `peer/`
   top-level directory, fixed timestamps, sorted paths, LF text and
   package-owned modes. Rebuilding Capture 33 on macOS and Linux x86_64
   produced identical ZIP bytes. The SHA-256 digest matched both catalog
   pins. Windows remains unverified and is outside Plan 0006 acceptance and
   landing.
2. **Native CLI results.**

   - **Antigravity (`F-0099`).** Pinned `agy 1.5.23` strictly validated the
     ZIP, found all 16 skills and installed a byte-identical
     unpacked payload in a disposable macOS profile. Inspection, disable,
     enable, replacement reinstall and uninstall passed. The live session
     selected the installed `bind-agent-workflow` skill, read its bundled
     `workflow/BINDING.md` and invoked the installed `tools/bind.mjs inspect`.
     The tool sandbox blocked the first call. Auto mode ran the successful
     read-only retry outside that sandbox. Passing the ZIP directly returned
     `install target must be a directory`.
   - **Claude Code (`F-0100`).** Pinned `2.1.334` installed the exact archive
     from a client-accepted loopback HTTPS origin with process-scoped trust,
     refused the wrong digest and upgraded a local Git checkout registered
     as a directory marketplace to the archive source. Installed payloads
     matched the archive. Disable, enable and removal passed. The native
     client delivered `SessionStart`, `UserPromptSubmit` and `Stop` to the
     installed hooks on a completed turn supplied by a local Messages API
     fixture. The production Git-URL upgrade and real model backend remain
     unverified.
   - **Codex (`F-0125`).** Pinned `0.173.0-alpha.4.1` passed the Git-backed
     non-regression exercise in a disposable `CODEX_HOME`. It registered the
     local Git-backed marketplace, installed the exact candidate payload,
     ran the installed `bind.mjs inspect` and all three standalone hook
     inputs, then removed the plugin and marketplace.

3. **Production catalog validation.** Once the release workflow on `main`
   publishes `v0.1.0`, run
   `agy plugin validate --strict .antigravity-plugin/marketplace.json`
   against the published archive URL to check HTTPS fetch, SHA-256 and
   extraction. The production fetch remains unverified. The
   [installation guide](../../installation.md#tested-compatibility) lists the
   other unverified surfaces.

## Exit criteria

1. `.antigravity-plugin/plugin.json`, `.antigravity-plugin/marketplace.json`,
   `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`,
   `.gitattributes`, [tools/package-plugin.mjs](../../../tools/package-plugin.mjs),
   [tools/lib/plugin-archive.mjs](../../../tools/lib/plugin-archive.mjs),
   [tools/lib/plugin-archive-format.mjs](../../../tools/lib/plugin-archive-format.mjs),
   [tools/check-release-pr.mjs](../../../tools/check-release-pr.mjs),
   [tools/check-release-state.mjs](../../../tools/check-release-state.mjs),
   [tools/lib/release-workflows.mjs](../../../tools/lib/release-workflows.mjs),
   [.github/workflows/gate.yml](../../../.github/workflows/gate.yml),
   [.github/workflows/release.yml](../../../.github/workflows/release.yml),
   [tools/lib/plugin-payload.mjs](../../../tools/lib/plugin-payload.mjs),
   [tools/lib/plugin-package.mjs](../../../tools/lib/plugin-package.mjs),
   [tools/install.mjs](../../../tools/install.mjs),
   [tools/lib/install-engines.mjs](../../../tools/lib/install-engines.mjs),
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
3. Native `agy plugin validate --strict` and the scoped disposable-profile
   exercises for Antigravity (unpacked installation, live skill and tool
   execution, and lifecycle), Claude Code (archive install, upgrade, hooks and
   lifecycle) and Codex (Git-backed non-regression) have retained evidence.
   The macOS and Linux archives match byte for byte and match both catalog
   pins. The documentation states the tested routes and unverified surfaces.
4. This document's acceptance criteria are finalized into named checks and
   scenarios, and [00-antigravity-support.md](00-antigravity-support.md) is
   updated in the same landing commit to reflect Increment 2 delivery.

Proposed landing commit subject:
`feat(antigravity): add hybrid release archive packaging, native manifest and auto-detecting installer`
