# Validator reporting

A validator over checked-in records reports every independent defect it finds
in one pass. This repository adopts the
[shared validator-reporting clauses](https://github.com/corrabora/shared-lints/blob/main/docs/guidance/validator-reporting.md)
for the house lints, their configuration and the commit validator, and
records below where older validators fall short.

## The clauses

1. A validator completes its traversal and reports every independent defect
   together rather than stopping at the first.
2. Each defect carries a stable path and a stable code, so a reviewer or tool
   can name one without matching message text, which may be reworded.
3. Reporting more defects never changes whether the run fails.

Where a later check cannot run until an earlier one passes, such as fields of
a record that failed to parse, the validator reports what it reached and says
that the rest was not examined.

## The finding protocol

House lint findings are `{ code, path, line, message }`, with a `pointer`
when the defect is inside a JSON configuration file. The shared renderer
prints notes first, then one line per finding, then a summary:

```text
no-plan-refs-lint: note: docs/ not searched: it is a home for plan provenance
tools/feature.mjs:3: [plan-reference] `Plan 05` names a plan; ...
devops/scripts/no-plan-refs-lint.json:1#/exclude/0: [exclusion-stale] exclusion gone/** matches no file ...
no-plan-refs-lint: 12 code-tier file(s) scanned; 2 finding(s)
```

Every field of a line the renderer prints, whatever it quotes from the
repository, is shown on one line: the lint's name, a note, a finding's path,
pointer, code and message, the summary and a skip's rationale. A line feed,
carriage return or tab shows as `\n`, `\r` or `\t`, and every other control
character (U+0000 to U+001F, U+007F to U+009F) and the line and paragraph
separators (U+2028, U+2029) as a lowercase `\uXXXX` escape. Backslashes and
ordinary Unicode stay as they are, so the display does not reverse: a literal
`\n` in repository text looks like an escaped line break. The evidence
commands apply the same rule to the stored text their diagnostics quote.
The commit validator applies it to each finding's input path and detail.

A finding without a code, path or positive line, or an outcome that is not
one, is reported as `report-protocol-error` and fails the run. A
configuration file that does not parse is one `config-parse-error` or
`allowlist-parse-error` stating that its fields were not validated, and the
lint reads no content. A repository the lints cannot read is
`repository-input-error`; an unreadable source file is `file-read-error`, and
the traversal continues.

The commit validator returns every error with a code such as
`subject-imperative`, `body-detail` or `unresolved-path`. Its command prints
`commit-message: <input file>: [<code>] cleaned line <n>: <message>`; the line
counts the message after Git removes comments and the scissors section.
`message-read-error` and `git-context-error` state that the message was not
validated.

## Adoption

| Validator | Independent defects | Stable codes and paths |
| --- | --- | --- |
| house lints, their configuration and exceptions | all, per file and per row | codes, paths, JSON pointers |
| check registry and selection (`devops/scripts/runner.mjs`) | all registry defects before any check runs | message and check name only |
| commit messages (`tools/lib/commit-message.mjs`) | all | codes, cleaned line, input file |
| skill metadata (`tools/lib/skills.mjs`) | all per skill and across skills, after dependent parse stops | messages and skill path; no codes |
| generated writing references | every reference file | file path; no codes |
| package references (`tools/lib/install.mjs`) | all | file and line; no codes |
| vendored dependencies (`tools/lib/vendor.mjs`) | all problems found | messages only |
| plugin package (`tools/lib/plugin-package.mjs`) | stops at the first | message only |
| plugin payload parity (`tools/lib/plugin-payload.mjs`) | stops at the first | file in the message |
| plan configuration resolver (`tools/lib/config.mjs`) | stops at the first | origin in the message |

The gaps are recorded, not waived. This port preserves the existing
configuration resolver's first-defect behavior and public contract; its
reporting gap remains unresolved. Local binding manifests are not
checked-in records and are not assessed here.
