# House lints

Six repository lints hold this repository's source placement and content
references: five adapt the house rules defined in
[shared-lints](https://github.com/corrabora/shared-lints/tree/main/docs/guidance)
to a JavaScript and Markdown repository, and `no-finding-refs-lint` enforces the
local rule against numbered finding references. Commit messages are held to
the external-reference rules by the
[conventional-commit validator](conventional-commits.md).

Every lint is a registry entry in the [check suite](check-suites.md), so
`node tools/verify.mjs` and the commit hook run them all. Run one directly
from anywhere in the checkout:

```sh
node devops/scripts/lints/cli.mjs no-external-refs-lint
node devops/scripts/lint.mjs --only=no-external-refs-lint
```

The first runs the lint alone over its own checkout, from any directory; the
second runs it through the registry, which also reports a prerequisite that
did not pass. The direct command exits 0 when the lint passed or skipped with a
stated reason, 1 when it reported a finding or could not complete, and 2 for a
missing or unknown lint name. A run that could not complete reports one
finding at `.:1` whose message gives the cause: `repository-input-error` when
the checkout's files could not be listed or read, so no source was examined,
and `lint-execution-error` when the lint itself failed while examining them.
Resolve the repository or Git problem the message names and run again; a
`lint-execution-error` that persists is a defect in the lint. A lint that
loads the authoring toolchain, to parse JavaScript or TypeScript, to read
Markdown links or to read comments, also reports `lint-execution-error` when
a toolchain package cannot be loaded. The message names the package and gives
the cause's code alone when it is a string with a non-whitespace character.
Otherwise it gives the first message line with text after removing a trailing
colon and trimming, or says `the package failed without a message`.
It ends with the install instruction,
which applies when a root package is missing:
run `npm ci --ignore-scripts` and run the lint again. YAML comments are read
by the `yaml` package vendored under `tools/vendor`, which is not part of
that toolchain; when it is missing, the message says the vendored payload is
incomplete instead, and says to reinstall the package or regenerate its
vendored dependencies from the source checkout. The aggregate check reports
such a lint as not run when the `toolchain` check fails.
Output follows
the [validator reporting protocol](validator-reporting.md): notes first, then
one `path:line: [code] message` line per finding, then a summary.

## What each lint reads

The lints read the files Git lists as tracked or unignored in the working
tree, so a file is checked before it is committed. A file deleted from the
working tree is not read. Paths that `.gitmodules` or the index declare as
submodules are never read and are noted, and a `.gitmodules` that Git cannot
parse stops every lint with `submodule-config-error`. A file is read as strict
UTF-8 and only when it resolves inside the checkout; a link that leads out of
it is a `file-read-error`.

## module-root-lint

A module root declares what a module contains and exposes; it does not
implement it. A root that also defines things becomes the default home for
anything without one, and its definitions are the ones nobody finds by name.

The Rust rule examines `lib.rs` and `mod.rs`; here a root is an `index.js`,
`index.mjs`, `index.cjs` or `index.ts`. A package's `main` or `exports` target is not a
root by being named there: a topical module may serve as an entry point.
Files under `test`, `tests`, `__tests__` or `benches` directories are not
examined. With no root, the lint skips; this repository currently has none.
The holding-pen rule independently examines all production JavaScript files,
including JavaScript roots.

In a root, `import`, `export … from`, `export *`, re-exports and default
exports of imported or required bindings, directives, and CommonJS
`module.exports` or `exports.x` assignments of required bindings declare the
surface. Every other top-level statement is a `module-root-definition`
finding naming what it defines. A `.js` root is parsed in the mode its nearest
`package.json` declares through `type`, CommonJS when none does. That nearest
manifest is the only package metadata the lint reads; other roots and an
absent root read none.

An `index.ts` root is parsed by the TypeScript compiler's own parser, always
as a module whatever the package `type`, so the CommonJS assignments above are
definitions there. Besides the module forms above,
type-only imports and re-exports, `import x = require('m')` with or without
`export`, and `export =` of an imported binding declare the surface.
Interfaces, type aliases, enums, namespaces, `declare` statements, an
`export =` of a local value and an alias such as `import x = A.B` are
definitions. Other extensions, including `index.d.ts`, `index.mts`, `index.cts`
and `index.tsx`, are not roots.

A root that does not parse is a `javascript-parse-error` or
`typescript-parse-error`. A manifest a `.js` root depends on that cannot be
read or parsed is a `file-read-error` or `manifest-parse-error`, and the root is
noted as not examined. Each of these leaves the run incomplete, so allowlist
staleness is not judged.

## holding-pen-lint

A holding pen is a module that accumulated unrelated behavior. The lint
settles the mechanical part and leaves the judgment of a real shared invariant
to review: it may miss a pen whose concerns happen to reference each other,
and it may name a module whose cohesion has no syntactic trace.

The concepts of a JavaScript module are its own exported bindings: exported
functions, classes and constants, and CommonJS export members. Re-exported
imports belong to the module that defines them. Two concepts are bound when
one's definition mentions the other, when any other top-level statement
mentions both (resolved through scope, so a shadowing parameter binds
nothing), or when their names share a leading stem of at least four
characters. A statement that only assembles exports, such as an export list,
binds nothing.

The stem rule is a naming heuristic. When one name contains the other, the
shorter name is the stem, measured as written: `Request` and `RequestBuilder`
share `Request`, and `MAX_` and `MAX_SIZE` share `MAX_`. Otherwise the whole
common prefix is the stem when it ends at a word boundary in both names: the
prefix ends in an underscore, or the name continues with an underscore or a
digit, or with an uppercase letter after a lowercase letter or digit. Only this
whole-prefix test ignores trailing underscores when counting the four
characters, so `RequestBuilder` and `RequestError` share `Request`,
`PATH_TOKEN` and `PATH_LIMIT` share `PATH`, and `MAX_SIZE` and `MAX_COUNT`
share nothing. Failing that, the common prefix is trimmed back to just before
its last capital, and what remains must reach four characters:
`GrantPermissionRequest` and `GrantPermissionResponse` share
`GrantPermission`. When the prefix ends inside an all-caps word, the trim drops
only its final common letter, so the outcome depends on the prefix's length:
`READABLE` and `READONLY` share exactly `READ`, which trims to `REA` and binds
nothing, while `CONTENT_TYPE` and `CONTEXT_ROOT` share `CONTE`, which trims to
`CONT` and binds. A shared stem only binds names for this count; whether the
concepts share an invariant remains a review judgment under
[AW-CP-P3](../qualities/code-placement.md#aw-cp-p3).

The number of connected components is a floor on the unrelated concerns
held. More than `maxConcerns` (default 4) is a `holding-pen-concerns`
finding. A module named for a category rather than a concept, such as
`types.mjs` or `utils.cjs`, is a `holding-pen-container` finding when it holds
more than two concerns; the name alone never is. JavaScript outside test
directories and other than `*.test.*` files is examined, including module
roots.

## no-plan-refs-lint

Code refers to implementation, not to plans: renumbering the plans must
produce no code-file diff. The lint reports plan families with numbers,
`FP` or `SP` with exactly two digits, paths into a numbered plan tree, and
`Phase N`, including a reference wrapped across a line break, which is
reported where it starts. Findings are `plan-reference` or `phase-reference`,
and every independent reference on a line is reported.

The lint reads code-tier files: source, tests, fixtures, manifests, scripts,
configuration and the extensionless Git hook. It does not read `docs/` or
`ai/`, which exist to carry provenance, Markdown prose, or implementation and
decision logs. [Plan guidance](../../PLAN-GUIDANCE.md) separately keeps plan
provenance out of skill and workflow prose; that rule is held by review.

## no-external-refs-lint

Content must resolve for anyone with the repository. In every file read, the
lint reports a home or mounted-volume path, a per-user temporary directory, a
Windows user profile, a tilde naming an account, and a flattened home slug.
Public `http` and `https` URLs are masked first.

In Markdown it also reports any path that leads out of the repository, inside
fences too, as `cross-repo-path`, including one that only escapes through a
link. A CommonMark link, image or reference-definition destination must
resolve inside the checkout, read from the document's directory or the root,
and not into machine state such as `.git` or `node_modules`; otherwise it is
`unresolvable-link`. Link syntax shown as code, in a code span, a code block
or an HTML comment, is not a link. A path in prose names a location and need
not exist yet. The lint reads `.md`,
`.json`, `.yaml`, `.yml`, `.toml`, `.txt`, `.js`, `.mjs`, `.cjs` and `.sh`
files and the extensionless Git hooks. The shared rule reads Rust, Markdown,
TOML, YAML and JSON; this adaptation drops Rust and adds this repository's
JavaScript, plain-text guidance and shell scripts.

The rule definitions live in `tools/lib/content-references.mjs`, which the
commit validator also uses, so a rule cannot hold for files and not for
messages.

## no-transcript-refs-lint

A transcript may name anything; authored content may not name a transcript.
The lint applies only to declared transcript trees, because a tree's shape is
not a signal. This repository keeps its run records and conversation logs
outside Git, so `devops/scripts/no-transcript-refs-lint.json` declares
`"transcripts": []` and the lint reports that skip on every run. Declaring a
tree makes every authored file outside it subject to the rule; files inside a
declared tree and the declaration itself are never read.

Because this lint reads prose as well as code, its allowances are
[explicit directives](#transcript-allowance-directives) in the file's own
comment syntax; marker text in a sentence, a string or an example grants
nothing.

## no-finding-refs-lint

Review findings are transient run records and confer no authority. Authored
Markdown, plans, guidance, templates and code state the underlying issue,
solution, rationale or a concise standalone description instead of a finding
number; authority that must survive across plans or concerns repository design,
decisions, intent or architecture belongs in a decision record through
[record-decision](../../skills/record-decision/SKILL.md).

The lint reports case-insensitive `F-` followed by digits as
`finding-reference`, matched with `(?<![A-Za-z0-9])F-\d+(?![A-Za-z0-9])` under
Unicode case folding: any character other than an ASCII letter or digit
(compared case-insensitively), including underscores, separates a token on both
sides. It matches comments, paths, URL destinations and HTML or Markdown
anchors such as `#f-<nnnn>`. It also detects references wrapped across a plain
line break or across adjacent lines sharing the same leading `//`, `#`, `*` or
`>` after indentation (`#` and `*` count only before horizontal whitespace or
end of line), reporting each wrapped reference where it starts and giving a
complete same-line match precedence over an overlapping joined match.
Non-numbered placeholders (`F-<NNNN>`, `#f-<nnnn>`) pass.

The lint reads every in-scope tracked or unignored file outside its two fixed
exclusions (`tools/vendor/**` and `plugins/peer/**`) as strict UTF-8; a file
that cannot be decoded as strict UTF-8 yields `file-read-error`. Git-ignored
run records under `.peer-skills-and-workflows/` remain usable for coordination
and are never read. It uses no parser and does not require the authoring
toolchain. Neither an inline marker, a whole-file marker, an allowlist row
(`allowlist-not-permitted`) nor an additional exclusion glob
(`exclusion-not-permitted`) can waive the rule.

## Markers

A marker needs a reason; one without a reason exempts nothing. A bare
whole-file allowance is also an `allowance-reason-missing` finding in every
lint that supports one, and the file is still examined.

| Marker | Effect |
| --- | --- |
| `plan-ref: <reason>` | allows a plan reference on its line or the next |
| `domain-phase: <reason>` | allows a phase that is not a plan phase, on its line or the next |
| `external-ref: <reason>` | allows an external reference on its line or the next |
| `transcript-ref: <reason>` | allows a transcript reference on its line or the next |
| `<lint>:allow <reason>` | exempts the whole file, within its first forty lines |

Whole-file markers are supported by module-root, holding-pen, plan-reference
and transcript-reference lints; the external-reference lint uses line markers,
and `no-finding-refs-lint` supports no markers.
A whole-file reason is echoed as a note on every run so a hollow one stays
visible. Markers are not checked for staleness: they leave with the file they
describe.

For `module-root-lint`, `holding-pen-lint` and `no-plan-refs-lint`, the
whole-file marker begins a `//`, `/*`, `*` or `#` comment line within the
first forty lines, and `plan-ref:`, `domain-phase:` and `external-ref:` are
matched as text anywhere on a line when a reason follows, exempting that line
and the next. That shared matcher reads line shapes only: it does not know a
file's syntax, so it cannot tell a comment from a string, a sentence or an
example. Its reach is wider than code and configuration. `no-plan-refs-lint`
reads code-tier files, but `no-external-refs-lint` also reads Markdown and
plain text, where `external-ref:` followed by words in prose, in a table cell
or in a code span exempts its line and the next exactly as a comment would;
the Markers table above is itself such a line. A Markdown link, image or
reference definition is reported on the line where its destination starts,
so the marker belongs on that line or the one above it. For a link wrapped
across lines, or a definition whose destination follows its label on the
next line, that is not the line the link opens on. This permissive matching is
kept as it is: these lints' markers are text-based by design, the lines they
exempt are reviewed like any other change, and tightening them is separate
work, not part of the transcript directive grammar below.

The workflow templates carry `external-ref:` comments on lines whose link
destinations are placeholders. Replace the placeholder with a record-local
destination and remove the comment when filling a template.

### Transcript allowance directives

`no-transcript-refs-lint` reads every authored file, prose included, where its
marker words occur in sentences, quoted examples and fenced snippets. It
therefore recognizes `transcript-ref:` and `no-transcript-refs-lint:allow`
only as directives: one comment, in the comment syntax of the file's format,
whose whole text is the marker, whitespace and a reason. A maintained parser
for the format decides which text is a comment, so content that only looks
like a comment is never one: text inside a string or template literal, a
quoted or block scalar, an inline code span, a fenced or indented code block,
or a blockquote.

| Format | Parser | What is a comment | Example |
| --- | --- | --- | --- |
| `.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`; an extensionless script whose first line names `node` | `typescript`, which recovers from syntax errors | `//` to the end of the line, and each line of a `/* */` comment with a leading `*` dropped, the opener line included, so `/** … */` carries a directive, including one opened after code and closed on a later line | `// transcript-ref: the tool names the tree it maintains` |
| `.yaml`, `.yml` | `yaml`, the copy vendored under `tools/vendor` | `#` to the end of the line, where the parser reads a comment: not inside a quoted scalar or the content of a `\|` or `>` block scalar | `key: value # transcript-ref: the workflow names the tree it uploads` |
| `.toml` | `toml-eslint-parser` | `#` to the end of the line, outside strings | `# transcript-ref: the setting names the tree it declares` |
| `.md`, `.markdown` | `mdast-util-from-markdown`, which reads CommonMark | `<!-- … -->` in the document's HTML, closed on the same line; not in an inline code span, a fenced or indented code block or a blockquote | `<!-- transcript-ref: the guide explains the log layout -->` |

A line directive is a comment that stands alone on its line or ends a line of
other content; it allows a reference on its own line or the next. A whole-file
directive is a comment that stands alone on a line within the first forty
lines; a bare one is an `allowance-reason-missing` finding. A comment followed
by content on the same line, and a comment whose text does not begin with the
marker, are not directives. In Markdown, an HTML comment that spans lines is
not a directive either, and neither is anything else on the lines it touches.
The marker is exact and followed by whitespace or the comment's end, so
`transcript-refs:` and `no-transcript-refs-lint:allowed` are not markers.

A file its parser cannot read has no comments, so it has no directives and its
references are still reported. That covers YAML the parser reports as invalid,
other than for a duplicate key, which leaves the document readable; TOML the
parser rejects, a repeated key included; and input nested so deeply that
reading it overflows the stack. The lint adds one note for each such file,
`<file>: directives not read: <cause>`, where the cause is the first line of
the parser's error that holds text, without a trailing colon, or the phrase
`the parser failed without a message` when no line does, so a directive that
exempted nothing can be traced to the file the parser could not read. A
checkout without the development toolchain, or without the vendored `yaml`,
is different: the lint stops with the `lint-execution-error` described at the
top of this guide when a file first needs the missing parser, instead of
reading every file as one without comments.

A format outside the table has no comment syntax the lint knows: JSON, XML,
plain text, shell scripts, an extensionless file without an interpreter line,
and source in a language this repository's own skills, workflows and tooling
are not written in, such as Ruby, Perl, Python, HTML or JSX. Nothing in such a
file is a directive: a marker there, inline or at the top of the file, exempts
nothing and is not reported as a bare directive either, the file's references
are still reported, and the finding says so and points to the allowlist, which
is the route for such a file and for no other. The table lists the formats the
repository's own work is written in; a parser for another format is added when
that work, or a trial with a concrete purpose for the fixture, needs one, not
for coverage.

Reading comments through parsers means an ordinary comment, literal or
operator of a listed format does not lose a directive to a lookalike. Two
limits remain. The Markdown parser keeps embedded HTML as opaque text, so
`<!-- … -->` inside an HTML element's attribute value, or inside a `<script>`,
`<style>` or `<pre>` element, is read as a comment. And its time depends on
the shape and size of the nesting: list markers written together on one line,
such as `- - - x`, nest cheaply, but a list indented one level further on each
line grows far faster, taking seconds at several hundred levels and
about a minute at a thousand. No ordinary file approaches either. The labeled
cases in the tests record what is covered, as allowances the grammar
recognizes, violations it must exclude and near misses it declines.

This grammar replaced matching the markers as text anywhere on a line, which
let a sentence or example that mentioned them exempt a line or a whole file.
A marker that sat outside a comment of its file's syntax no longer exempts
anything and must move into one.

## Configuration, exclusions and exceptions

Each lint reads two optional files. An absent file means defaults; one that
does not parse, or that holds an invalid entry, stops the lint before it reads
any content and reports every defect with a JSON pointer. Every row needs a
reason.

`devops/scripts/<lint>.json` holds the lint's settings. For example,
`devops/scripts/holding-pen-lint.json` accepts:

```json
{
  "exclude": [{ "glob": "tools/vendor/**", "reason": "why this tree is not authored here" }],
  "maxConcerns": 4,
  "containerStems": ["catalog"]
}
```

`exclude` applies to every lint, except that `no-finding-refs-lint` permits only
`tools/vendor/**` and `plugins/peer/**` and rejects any other glob as
`exclusion-not-permitted`. `maxConcerns` and `containerStems` belong to
`holding-pen-lint`, `planWords` and `planRoots` to `no-plan-refs-lint`, and
`transcripts` to `no-transcript-refs-lint`; another lint's key is
`config-unknown-key`. Globs are repository-relative with forward slashes:
`*` matches within one segment, and `**` as a whole segment spans zero or
more segments. `?` matches one Unicode code point. A letter followed by a
combining accent takes two code points. Brackets, braces, backslashes, absolute
paths and `.`, `..` or empty segments are rejected rather than read in
another dialect. Exclusions apply before any content is read. A glob covering
a directory prunes it and is noted once; a narrower glob excludes matching
files one at a time.

There is no repository-wide exclusion list. Every lint here excludes
`tools/vendor/**`, the pinned third-party runtime verified against its
lockfile, and `plugins/peer/**`, the generated plugin copy verified against
its sources by the payload parity check.

`devops/scripts/<lint>-allowlist.json` names exact files whose findings of
that lint's own rule are accepted:

```json
{ "allow": [{ "file": "tools/lib/wire.mjs", "reason": "mirrors an external schema one-to-one" }] }
```

An exception never hides a read, parse or configuration failure. Its reason
is echoed when used. `no-finding-refs-lint` accepts no allowlist rows and
reports any row as `allowlist-not-permitted`.

An exclusion that matches no file, and an exception row that matches no
finding, fail as `exclusion-stale` or `allowlist-stale`: each leaves in the
change that removed what it covered. Staleness is judged only after a
complete run of a lint that applied. A skipped lint, or one that could not
read or parse part of its scope, says it did not judge staleness instead.
