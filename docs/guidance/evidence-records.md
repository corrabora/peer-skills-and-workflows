# Verification evidence records

`node devops/scripts/evidence.mjs` (also `npm run evidence --`) records a run
of the [check suite](check-suites.md) against the exact staged candidate, then
lets a coordinator select that record and a reviewer validate a retained copy
instead of rerunning the suite. This page is the technical contract for those
records. The [repository automation requirements](../qualities/repo-automation.md)
say when a review needs one; the commit hook still runs its own fresh gate.

## Commands

All three commands decide argument errors before reading Git, the store or any
check, and exit with the same codes:

| Exit | Meaning |
| --- | --- |
| 0 | `capture` recorded a passing result, `select` chose a record, or `validate` found no defect |
| 1 | the command refused (stderr names a stable code such as `candidate-misaligned`), capture recorded a result other than pass, or validation found a defect. A capture that published and then failed to release its lock also exits 1. Release found the lock missing (`store-lock-missing`), changed, undecodable, unreadable or not a regular file (`store-lock-changed`), or confirmed ownership but failed to remove it (`store-lock-unlink`). The changed and unlink failures name the published directory and actual result on stderr. |
| 2 | usage error; nothing was inspected or run |

```sh
node devops/scripts/evidence.mjs capture [--security] [--out <store>]
node devops/scripts/evidence.mjs select --head <id> --tree <id> [--security] [--out <store>]
node devops/scripts/evidence.mjs validate <record-directory> --head <id> --tree <id> [--record <sha256:hex>] [--security]
```

**capture** runs the entire registry in
[devops/scripts/lint.mjs](../../devops/scripts/lint.mjs) once, through the same
runner as `node tools/verify.mjs`. There is no `--only` or `--skip`: a capture
is whole-suite evidence or nothing. `--security` adds the separately registered
`security-review` check, which reaches the network; capture never runs it
unless asked. Paid or live-engine behavioral suites are never part of a
capture. Capture prints a JSON line naming the record directory, result,
sequence, HEAD, staged tree and selection digest. Capture needs Git 2.31 or
later, because it asks Git for absolute paths with `--path-format=absolute`;
an older Git refuses it as `git-unsupported`, below.

Before any check runs, capture refuses:

- a working tree that differs from the index: unstaged or untracked paths, or
  tracked paths whose edits Git hides with `--assume-unchanged` or
  `--skip-worktree` (`candidate-misaligned`). Stage the work or capture from a
  checkout whose working tree matches its index; capture never stages, stashes
  or moves anything;
- inherited `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR`,
  `GIT_OBJECT_DIRECTORY` or `GIT_ALTERNATE_OBJECT_DIRECTORIES`
  (`git-routing-inherited`); unset them and retry;
- a registered check name that cannot name a log file on every supported
  platform (`registry-name`): a name must start with an ASCII letter or digit,
  hold only ASCII letters, digits, `.`, `_` and `-`, and not be a Windows
  device name. Rename the check in its registry;
- an unusable store (`store-location`, `store-not-ignored`) or a store already
  locked for this checkout (`store-locked`), described below.

Any Git command the evidence commands run can also refuse: `git-spawn` when
Git cannot start, `git-exit` when it ends with an error or a signal,
`git-output-limit` when output the command must parse in memory exceeds the
[parsed-output bound](#git-output-and-its-bound), and `git-unsupported` when a
Git older than 2.31 does not understand `--path-format=absolute`. Such a Git
exits 0 after printing the option back and answering relative to the working
directory, so no exit status shows it; capture refuses before any attempt
starts or anything is copied, naming the command, the Git 2.31 requirement and
the Git found. Install Git 2.31 or later and capture again. Each of the four
names the Git command; the first three keep the underlying error as their
cause.

Checks run with the caller's environment minus every `GIT_*` variable, as the
commit gate runs them.

**select** reads the live store and chooses the record for the expected HEAD,
staged tree and canonical check selection; `--security` asks for the
security-inclusive selection. It prints the record directory and a receipt.
On this page, a **check selection** is the set of checks registered for a
capture: the registry's checks, plus the security review with `--security`,
identified by its [selection digest](#selection-digest). It is the scope the
capture's runner considers, not a record of execution: the record's outcome
rows and check logs show which selected checks ran, were skipped or were
blocked.
**Choosing a record**, which only `select` does, means taking the latest
attempt that matches the expected candidate and check selection and accepting
it only under the [selection rules](#selection-rules); "blocks selection" and
the selection receipt refer to that choice.
**validate** checks a record directory, normally a retained copy, and prints
`{ ok, findings, freshness }`. Neither command runs checks. The required
selection always comes from the registry; no command accepts a digest that
would substitute another check scope.

A refusal's diagnostics on stderr, the examined record, each finding and the
refusal line, are displayed one physical line each: a character of
U+0000–U+001F, U+007F–U+009F, U+2028 or U+2029 in text quoted from a store
file, such as a parser's excerpt, a record's result or an abort record's code
and message, is shown as `\n`, `\r`, `\t` or a lowercase `\uXXXX` escape,
while the stored bytes and the JSON values `select` and `validate` print are
unchanged.

## Recipe for workflow use

1. The responsible party captures the final staged candidate:
   `node devops/scripts/evidence.mjs capture`.
2. The coordinator runs `select` with the candidate's HEAD and staged tree,
   copies the whole selected record directory into the wave's evidence
   records, and retains the printed receipt beside it. The copy, not the local
   store, is the evidence reviewers cite; deleting `.verification-logs/` later
   does not affect it.
3. Each reviewer runs `validate <copy> --head <id> --tree <id> --record <receipt.record>`
   rather than rerunning the suite.

For the default workflow candidate, the staged index tree on the phase base
([binding defaults](../../workflow/BINDING.md#defaults)), the captured HEAD must be the
phase base and the staged tree the candidate tree that the candidate manifest
records; pass those values as `--head` and `--tree`. A candidate prepared on a
branch or worktree may have another current HEAD. The manifest still owns the
phase base, and `validate` does not check ancestry between a record's HEAD and
that base.

`validate` reports `freshness: "not-assessed"`: a valid copy shows the record
is intact and is the receipt's record for that candidate and scope, not that it
is still the newest attempt in the store. Only `select` makes that live-store
observation, at the time recorded in its receipt. A passing record supports
the mechanical baseline claim; the behavioral proof a change needs is still
chosen under [plan guidance](../../PLAN-GUIDANCE.md) and
[AW-SK-EV4](../qualities/skill-evidence.md#aw-sk-ev4).

## Stores

The default store is `.verification-logs/` at the checkout root. Git must
ignore it (`/.verification-logs/` in `.gitignore`), and it must be a real
directory, not a link; otherwise capture refuses. `--out` chooses another store,
which must lie outside every Git work tree and outside Git's storage. This
also refuses a location inside a different checkout or a home directory
tracked as a dotfiles repository. A path written inside the checkout is
refused even when a link would carry it elsewhere, and so is any location
inside the target of a link among the checkout's ignored inputs or tracked
files, such as a linked `node_modules`, because that target is an input of the
checks. Links among a store's ancestors, such as macOS `/tmp`, are resolved
rather than refused.
Source inventories and Node test discovery do not read the default store; a
[test](../../devops/scripts/evidence/discovery.test.mjs) demonstrates that
boundary.

A store's history is scoped to the checkout that wrote it. Each attempt gets the
next sequence number for its checkout under that checkout's lock: one more than
the highest sequence among that checkout's attempts, incomplete ones included,
and than the sequence in the name of every unpublished attempt whose identity
cannot be read (an [unidentified](#version-1-contract) attempt), whichever
checkout wrote it. Numbers therefore increase but may skip, and a capture
never repeats a number that an attempt of its checkout holds or that the name
of such an unidentified attempt carries. Ordering is
the order this store observed, not a global chronology.

## Attempts and records

Each attempt starts as `capture-<sequence>-<id>.partial/` holding
`attempt.json`, which names the checkout, sequence, HEAD, staged tree and
selection digest before any check runs. A completed attempt is published by
renaming it to `capture-<sequence>-<id>/`; nothing is deleted, and earlier
records are never rewritten. A completed record directory holds:

| File | Content |
| --- | --- |
| `record.json` | the authoritative record (schema `verification-evidence`, version 1) |
| `attempt.json` | the identity written before the checks ran |
| `selection.json` | every selected check as registered for execution: name, command, arguments, working directory, prerequisites, advisory flag; it must equal the record's selection |
| `facts.json` | Node, npm and Git versions, platform, architecture, timing, ignored input locations, the installed npm metadata digest, and any fact that could not be observed with its reason; its members are listed in the [version 1 contract](#version-1-contract) |
| `summary.md` | a readable restatement with links to the files below |
| `logs/<check>.stdout.log`, `logs/<check>.stderr.log`, `logs/suite.log` | each executed check's raw streams and the runner's output |
| `git/status-before.txt`, `git/status-after.txt`, `git/staged.diff` | Git status around the checks and the staged diff, as raw bytes streamed from Git into the file, complete whatever their size |

`record.json` names the checkout, sequence, HEAD, staged tree, the result
(`pass`, `fail` or `invalid`), whether the candidate stayed stable, the
baseline check names, the literal selection, its selection digest, the
recording runtime, the after-check observation, one outcome per selected check
in order, and every other file with the `sha256:<hex>` digest of its exact
bytes. Outcomes are `passed`, `failed`, `blocked` or `skipped`, with exit
status, signal, duration, and the rationale or error where one applies;
advisory failures are recorded without failing the result.

Git object IDs identify HEAD and the tree; artifact digests detect
corruption, not who wrote a record.

### Selection digest

`selectionDigest` is the digest of the selection's portable form, version 1.
An independent implementation recomputes it from `record.json` alone:

1. Take the record's `selection`: every selected check in registry order,
   each with exactly the fields `name`, `command`, `args`, `cwd`, `requires`
   and `advisory`, in that order. Capture records them with the registry's
   defaults made explicit: `args` and `requires` default to `[]`, `cwd` to
   `null` and `advisory` to `false`.
2. Replace `command` with the string `node` when it equals the recorded
   `runtime.execPath`.
3. Replace `command`, each element of `args` and `cwd` that is an absolute
   path inside `record.checkout` with the object `{ "checkout": "<path>" }`,
   where `<path>` is the path relative to the checkout with forward slashes,
   or `.` for the checkout itself. Path rules are those of the recorded
   `runtime.platform`: Windows rules for `win32`, POSIX rules otherwise. A
   value that is not a string, not absolute or outside the checkout stays as
   it is.
4. Keep `name`, `requires` and `advisory` as they are.
5. Serialize the resulting array as compact JSON (`JSON.stringify` with no
   indentation and no trailing newline), encode it as UTF-8, hash it with
   SHA-256 and spell the result as `sha256:` followed by the lowercase
   hexadecimal digest.

The same registry therefore has the same digest in another clone or location,
and `validate` re-derives it from the record's own selection and recorded
runtime.

### Attribution

A record does not name who produced it. `record.json`, `attempt.json` and
`facts.json` carry the checkout path, sequence, runtime, timing and tool
versions, and the lock's process and host details are deleted when the lock
is released. A self-reported host or user field would authenticate nobody
either, so none is recorded. Who captured a record, and under what authority,
is established by custody: the responsible party's report and task name the
capture they produced, the authority they worked under and the record's exact
digest; the coordinator's selection receipt binds that digest to the record it
selected; and the retained copy lives in the records of the review that relied
on it. The bytes, location, digest and receipt show that a copy is the
selected record; the custody chain shows who produced and who selected it. A
record outside that chain is unattributed, whatever it contains.

The result is `invalid` when HEAD or the staged tree changed during the
checks, or the working tree no longer matched the index afterwards. Otherwise
it is `fail` when any non-advisory check failed or was blocked, and `pass`
when none did.

An attempt that fails after it starts, such as on an unsafe file in its output,
writes `aborted.json` with the failure and stays unpublished, and the command
names that retained attempt directory. When the abort record itself cannot be
written, because the attempt is no longer a real directory, the file already
exists or the record would exceed the [metadata bound](#parsed-metadata-and-its-bound),
the command reports instead that the abort record could not be retained at
the attempted path, after the original failure and the retention failure with
their own codes; it names no retained attempt, and whatever the directory
holds is not an abort record. That refusal carries the original failure's
code, or `capture-aborted` when the original failure has none; resolve each
reported failure, then capture again. An attempt stopped without a chance to
record anything, such as by a killed process, remains a `.partial` directory.

### Git output and its bound

The raw observations above are written by Git itself: capture opens each
artifact file and hands Git the descriptor, then checks that Git exited
successfully before trusting the file. A large candidate is therefore retained
completely; the staged diff of a candidate well above 16 MiB is covered by a
[test](../../devops/scripts/evidence/git-observations.test.mjs). When the
after status cannot be produced, the file holds `unavailable:` and the reason
instead, and `facts.json` records the same reason.

Output the evidence commands must read in memory is a different matter. The
status that decides alignment, the `ls-files` listings behind the ignored and
flagged-path facts, object IDs, hash lists and the standard error of every Git
command are held in a buffer bounded by `PARSED_OUTPUT_LIMIT` in
[devops/scripts/evidence/git.mjs](../../devops/scripts/evidence/git.mjs),
16 MiB. A stream that exceeds it refuses with `git-output-limit`, naming the
command, the checkout, the stream, the bound in bytes and the next action.
Where that refusal lands depends on the stage that raised it, as the
[Limits](#limits) describe: while the candidate is identified before an
attempt starts it is a refusal and no attempt is created; in the before
observations or input facts of a started attempt it is retained in the abort
record and reaches the command line with that code; in the after observations
it is caught and recorded in a published `invalid` record instead. That
bound is reached only by extreme listings, such as millions of untracked
paths, and never by the size of a diff or of the files under review.

### Parsed metadata and its bound

Five files of a store are parsed: `record.json`, `attempt.json`,
`aborted.json` and `selection.json` of an attempt, and the store's capture
lock, `capture-<checkout hash>.lock`. Each is held to **16,777,216 bytes
(16 MiB)**, `METADATA_FILE_LIMIT` in
[devops/scripts/evidence/metadata-files.mjs](../../devops/scripts/evidence/metadata-files.mjs),
at its writer and at every reader; there is no option to change it. The
other files, the check logs, `facts.json`, `summary.md` and the streamed Git
artifacts, are digested, not parsed, and have no bound.

Each writer checks the exact bytes it would store before writing: for the
four attempt files, two-space JSON with its final newline encoded as UTF-8;
for the lock, the compact JSON owner record with its final newline encoded as
UTF-8, checked before the lock is created exclusively, before any byte is
written and before the capture starts, so a refused owner record leaves no
lock entry and starts no attempt. A value that would exceed the bound is not
written and the command fails with `metadata-too-large`, naming the file and
its serialized size. Nothing is truncated, offloaded or reshaped to fit: an oversized `attempt.json` or `selection.json` aborts the
attempt with that code in its abort record, and an oversized `record.json`
aborts the attempt before it would have been published, so a completed record
is never one its consumers refuse. When the abort record itself would exceed
the bound, which a failure message near the Git parsed-output bound can
cause, the abort record is not retained: the command reports the original
failure whole, then `metadata-too-large` for `aborted.json`, then that the
abort record could not be retained at the attempted path. That attempt keeps
no durable abort marker; it stays a `.partial` directory identified by its
`attempt.json`, which blocks selection as `refresh-pending` until it is kept
as failure evidence or moved out of the store by hand, as the
[recovery](#locks-and-recovery) describes.

Each reader observes at most one byte more than the bound and refuses the
file before converting or decoding it, using one buffer for both the receipt
digest and the decoded value: `validate` reports `record-too-large` for a
copy's `record.json` and examines nothing else, and `selection-file` with the
size in its message for `selection.json`; `select` and capture's sequencing
refuse a completed record outright with `store-record-too-large`, naming the
file, and leave unidentified an unpublished attempt whose `attempt.json` or
`aborted.json` is oversized, which blocks selection as `refresh-pending` with
the size reason rather than treating the attempt as unrelated; a published
directory in that state is refused outright
(`store-record-unreadable`). The two
readers of the lock, at acquisition and at release, first admit the entry by
type as a regular non-link file and never follow, open or wait on a directory,
link, FIFO or other special file; a regular lock beyond the bound, or one that
cannot be read, is not decoded, and the [lock recovery](#locks-and-recovery)
below describes how each reader reports it. A size check before the read may
reject early but is not what enforces the bound.

Within the bound, every reader decodes the file by one rule, `decodeMetadata`
in the same module: the bytes must be valid UTF-8, and that text must be one
JSON value. Bytes that are not valid UTF-8, an invalid, truncated or overlong
sequence for example, are refused exactly as malformed JSON is at the same
reader, never decoded with replacement characters. A byte order mark, an empty
file and trailing content are refused as JSON, and so is an object that names
the same member twice at any depth, since readers that keep the first value,
keep the last or refuse would disagree about what the file states; otherwise
valid text, an encoded U+FFFD included, is admitted as the characters it
encodes.

This is a bound on each parsed file. It does not bound a command's whole
memory or time, the number of attempts a store holds, or the raw artifacts,
and it establishes nothing about a file replaced between its type check and
its read.

### Version 1 contract

The contract below is what the version 1 writer produces and what each
consumer actually checks, so an independent consumer need not read the
implementation. There is one version. A record whose `schema` is not
`verification-evidence` or whose `version` is not `1` is refused
(`record-format`, `record-version`) before any field is read, and no command
converts, upgrades or reads an earlier or later format; a changed format would
be a new contract with a new version, not a transition this tooling performs.

**The envelope is closed.** `record.json` holds exactly these fifteen fields,
each with the type shown; an unknown or absent field is `record-field`.

| Field | Type and rule |
| --- | --- |
| `schema`, `version` | `"verification-evidence"`, `1` |
| `checkout` | string: the absolute checkout path the capture ran in |
| `sequence` | safe integer, 1 or more: the attempt's order in its store for that checkout |
| `head`, `indexTree` | strings: Git object IDs of HEAD and the staged tree |
| `result` | `"pass"`, `"fail"` or `"invalid"`; must follow from the outcomes and stability as described below (`result-mismatch`, `tree-unstable`) |
| `treeStable` | boolean: whether HEAD, the staged tree and alignment matched before and after the checks |
| `baseline` | list of distinct strings, each the name of a selected check (`baseline-invalid`) |
| `selection` | list of selected checks, described below (`selection-shape`) |
| `selectionDigest` | `sha256:` and 64 lowercase hex digits; must re-derive from `selection`, `checkout` and `runtime` by the [selection digest](#selection-digest) rules (`selection-digest`) |
| `runtime` | object with a string `execPath`; `platform` chooses the path rules when the digest is re-derived, POSIX when absent |
| `after` | object; when `treeStable` is true its `head` and `tree` must equal the record's (`after-mismatch`) |
| `outcomes` | list of objects, one per selected check in selection order (`outcome-shape`, `outcome-missing`, `outcome-duplicate`, `outcome-unselected`, `outcome-order`) |
| `artifacts` | list of `{ path, sha256 }` entries (`artifact-shape`) |

**Nested objects are permissive.** Within those fields, only the keys named
here are checked, and other keys are ignored rather than refused:

- A selection entry has `name` (string, unique in the list), `command`
  (string), `args` (list of strings), `cwd` (string or `null`), `requires`
  (list of strings) and `advisory` (boolean). Capture writes exactly those
  six, with registry defaults made explicit; the digest reads only those six.
- An outcome has `name`, `outcome` (`passed`, `failed`, `blocked` or
  `skipped`), `advisory` (must equal its check's), `status`, `signal`,
  `durationMs` (finite, zero or more), and `rationale` or `error` where one
  applies. Here a nonempty string is a string holding at least one character
  other than whitespace, for `signal`, `error` and `rationale` alike. A passed
  check has exactly the integer `status` 0, `signal` `null` and no `error`
  member, so an absent `signal` or an `error` of `null` is refused, and the
  finding names each member that differs; a failed check has a nonzero status,
  a signal or an error, meaning an integer `status` other than 0, a nonempty
  string `signal` or a nonempty string `error`, so a failure with only an
  absent, `null`, `false`, empty or whitespace-only one of these is
  unexplained; a blocked or skipped check has `status` and `signal` both
  present as `null` and a nonempty `rationale`, and an absent `status` or
  `signal` is refused like an exit status or a signal, with the finding
  naming each member that differs (`outcome-invalid`).
- `after` carries `head` and `tree` when they could be observed, otherwise
  `error` with `code` and `message`, and `statusError` when the after status
  was unavailable; capture writes no other keys.
- `runtime` is written as `{ platform, execPath }`.
- An artifact entry's `path` is a forward-slash record-relative path with no
  empty, `.` or `..` segment, no backslash and no drive letter, is not
  `record.json`, and appears once (`artifact-path`, `artifact-duplicate`); its
  `sha256` has the digest form.

The result derives from the rest: `invalid` when `treeStable` is false,
otherwise `fail` when any non-advisory outcome is `failed` or `blocked`, and
`pass` when none is. A `pass` therefore always has `treeStable` true.

**The files beside the record** are checked by `validate` in three different
ways. Every listed artifact must be present with the listed digest and every
present file must be listed (`artifact-missing`, `artifact-mismatch`,
`artifact-unlisted`); an entry that is not a regular file or directory is
reported and never followed (`artifact-type`). A file the system refuses to
open, or a directory it refuses to list, is reported with the record-relative
path and the system code (`artifact-unreadable`); the other checks still run,
and the files listed inside an unreadable directory are not reported missing,
since none of them was examined. Only a refusal of access (`EACCES` or `EPERM`)
is reported this way: any other failure to list a directory or read a file is
not a fact about the record, so the command stops with that failure's own
error. `selection.json` must be a
regular file whose JSON is deep-equal to the record's `selection`, literally
and completely (`selection-file`); its digest in the artifact list is checked
too. `attempt.json`, `facts.json`, `summary.md` and the logs are protected by
their digests only: nothing checks their contents, so a consumer that relies
on a fact inside them reads it from the digested file and does not assume the
validator vouched for its shape.

**The facts file** is what the version 1 writer produces as `facts.json`: one
object (schema `verification-facts`, version `1`) with exactly these members.

| Member | Content |
| --- | --- |
| `schema`, `version` | `"verification-facts"`, `1` |
| `environment` | object: `node` (string, the recording Node version), `platform` and `arch` (strings, as Node reports them), and `npm` and `git` (string, the first line each tool printed for `--version`, or `null` when the probe could not answer) |
| `unavailable` | list, empty when every probe answered, otherwise one `{ fact, reason }` per `null` in `environment`: `fact` is `"npm"` or `"git"` and `reason` the probe's error, nonzero exit with its standard error, or empty output |
| `ignored` | list of strings: the ignored input locations Git lists in the checkout, sorted, with the default store itself omitted; an ignored directory ends in `/` |
| `installed` | object holding `npmLock`: `{ path, sha256 }` when the installed npm metadata was read, with `path` `node_modules/.package-lock.json` and `sha256` its digest in `sha256:` form, or `{ path, sha256: null, unavailable }` with the reason (the read error, or `not a regular file`) when it was not |
| `git` | object with `beforeStatus`, `stagedDiff` and `afterStatus`, each `{ path, available }` naming its record-relative artifact; the first two are always `available: true`, because their failure aborts the attempt, while `afterStatus` is `{ path, available: false, reason }` when the after status could not be produced, with the reason the record's `after.statusError` also carries |
| `timing` | object: `startedAt` and `finishedAt` (ISO 8601 strings, from before the first check ran to after the after observations) and `durationMs` (integer, zero or more) |

`null` and omission mean different things here: `environment.npm`,
`environment.git` and `installed.npmLock.sha256` are present with `null` when
unavailable, and the reason appears beside them, while
`installed.npmLock.unavailable` and `git.afterStatus.reason` exist only in
the failure variant and are omitted on success. The writer emits no other
members, and nothing validates this file beyond its digest: a consumer reads
only the members it needs, ignores any it does not know, and treats a missing
or differently typed member as an unavailable fact, not a validated one.

**The store checks** are separate from validation and apply to every attempt
directory `select` and capture's sequencing read, including incomplete ones.
An attempt whose identity cannot be read is **unidentified**: it has no usable
record, and the file that holds its identity, `aborted.json` when the directory
has one and otherwise `attempt.json`, is absent, cannot be read or decoded, is
beyond the metadata bound, fails the identity rules below, or cannot be
examined because the directory cannot be searched. An unidentified
unpublished attempt blocks selection; an unidentified published one is refused
outright. Both refusals name the attempt and the reason its identity is
unavailable. A read or decode failure gives the existing file diagnostic.
Otherwise the reason names the file and condition: `attempt.json` is absent,
`attempt.json` fails the identity rules, or `aborted.json` fails the abort-record
shape. These fixed reasons omit the file's contents. In detail:

- `attempt.json` is written as `{ schema: "verification-attempt", version: 1,
  checkout, sequence, head, indexTree, selectionDigest }`. The store reads only
  the last five: `sequence` a safe integer of 1 or more, `checkout` a nonempty
  string, `head` and `indexTree` 40 or 64 lowercase hex digits and
  `selectionDigest` in digest form. It does not check `schema` or `version`.
  An attempt file that is missing, unreadable, beyond the
  [metadata bound](#parsed-metadata-and-its-bound) or fails those rules leaves
  an unpublished attempt unidentified, which blocks selection
  (`refresh-pending`) rather than being ignored; an unidentified published
  directory, one with no usable record and no readable attempt file, is
  refused outright instead (`store-record-unreadable`), as the
  published-record rule below says.
- `aborted.json` is written as `{ schema: "verification-abort", version: 1,
  checkout, sequence, head, indexTree, selectionDigest, recordedAt,
  error: { code, message } }`, where `code` is a string or `null` and
  `message` a string. The store treats a directory holding it as an aborted
  attempt, published or not, and accepts its identity only when `schema`,
  `version`, the five identity fields and the error shape all hold; otherwise
  the attempt is unidentified: an unpublished one then blocks selection
  (`refresh-pending`), and a published directory is refused outright
  (`store-record-unreadable`), as is one whose `aborted.json` cannot be
  examined because the directory cannot be searched.
- A published directory's `record.json` must be within the metadata bound
  (`store-record-too-large`, naming the file), readable and decode as JSON,
  or the store refuses outright (`store-record-unreadable`, naming the file).
  A decoded value that is an object, array, number other than 0, non-empty
  string or `true` is read as the completed record and must satisfy the same
  five identity rules, or the store refuses outright (`store-record-order`).
  A decoded `null`, `false`, `0` or empty string is not read as a completed
  record: the directory is classified as an incomplete attempt, with its
  identity taken from `attempt.json`, and treated exactly like an attempt
  whose `record.json` is absent. A `capture-*` entry that is not a real
  directory, or a `record.json` that is not a regular file, refuses too
  (`store-record-type`). An unidentified published directory is refused
  outright too (`store-record-unreadable`, naming the entry and the reason):
  it has no usable record, and its `aborted.json` or `attempt.json` is absent,
  unreadable, undecodable, invalid, beyond the bound, or cannot be examined
  because the directory cannot be searched. A published directory with a
  valid `aborted.json` or a falsy record with an identity in `attempt.json`
  has a readable identity. Each of these refusals blocks `capture` as
  well as `select`, and [recovery](#locks-and-recovery) names its next step.
  When no read failure was recorded, an unidentified published entry that
  has left the store is treated as absent, as a listing taken afterward
  would treat it.
  Only an unpublished attempt stays in the history unidentified. It blocks
  selection as `refresh-pending` with the reason in the refusal, and does not
  block `capture`.
- "Incomplete" is the store's classification of what it read, not evidence
  about a process: it says neither that a capture is still running nor that
  the directory's name ends in `.partial`. An incomplete attempt with a
  readable identity blocks selection only when it is the latest attempt
  matching the expected candidate and check selection (`refresh-pending`); one
  matching another candidate, or an older one, does not block this
  candidate. An unidentified incomplete attempt, which only an unpublished
  one can be, blocks every selection from the store
  (`refresh-pending`), and its refusal ends with the next step that
  [recovery](#locks-and-recovery) describes.

`select` then requires the latest matching attempt to be complete, not
aborted, to have `result` `pass`, and to validate for the expected HEAD, tree
and selection digest; it never reads the receipt.

**The receipt is external.** `select` prints one JSON object with two
members, `directory`, the selected record directory, and `receipt`, the
selection receipt, and stores nothing; the receipt lives in the coordinator's
records:

```json
{
  "directory": "<store>/capture-000002-<id>",
  "receipt": {
    "schema": "verification-selection",
    "version": 1,
    "record": "sha256:<hex>",
    "head": "<id>",
    "tree": "<id>",
    "selectionDigest": "sha256:<hex>",
    "checkout": "<path>",
    "sequence": 2,
    "selectedAt": "<ISO 8601 time>"
  }
}
```

`receipt.record` is the digest of the exact bytes the deciding listing read
for the chosen `record.json`. Selection issues a receipt after validation
succeeds with those bytes pinned. `validate --record` takes that digest and
pins the copy's `record.json` bytes to it (`record-mismatch`). No command
reads or checks a receipt file, and the receipt's own shape is not validated
anywhere.

## Selection rules

`select` considers every attempt that matches the expected candidate and
check selection, and the latest by sequence decides. It observes the
checkout's lock before it lists the history that decides. It refuses rather
than falling back to an older pass, and each refusal ends with its next step:

- the checkout's capture lock is held (`refresh-pending`): wait for that
  capture to end, and follow the [lock recovery](#locks-and-recovery) only once
  you have established that no capture of this checkout is still running;
- after the lock was observed, no matching capture remains or the matches no
  longer belong only to the checkout first found (`refresh-pending`): the
  store changed during selection, so wait for any capture writing to it to
  end, then select again;
- the latest matching attempt is incomplete (`refresh-pending`): wait for that
  capture to end; once you have confirmed nothing is still writing it, keep it
  as failure evidence and capture again, or move it out of the store. A new
  capture of this candidate from the same checkout numbers after every attempt
  that checkout holds, so it becomes the latest matching attempt and the
  incomplete one no longer decides;
- any unidentified unpublished attempt is in the store (`refresh-pending`):
  the next step is the one [recovery](#locks-and-recovery) gives for it;
- the two latest matching attempts share a sequence number, so their order is
  unknown (`store-record-order`, naming the entries that share it):
  [recovery](#locks-and-recovery) gives the next step;
- the latest matching attempt aborted (`latest-aborted`): resolve the failure
  its abort record names, then capture again;
- the latest matching record did not pass (`latest-not-pass`): read its
  `summary.md` and logs, resolve what they report, then capture again. The
  refusal for a record that does not validate (`latest-invalid`) names its
  own next step below;
- no attempt matches (`evidence-not-found`): capture the staged candidate, or
  check `--head`, `--tree`, `--security` and `--out`. A capture made with
  another `--security` choice has another selection digest, so select with the
  choice the capture used;
- matching records belong to different checkouts (`store-scope-ambiguous`):
  keep one store per checkout, using `--out` to give each its own, and select
  from that store.

A store that does not exist, the default one or an `--out` path, holds no
attempt, so `select` refuses it as `evidence-not-found` too, with a message
that names the store and says to capture first or check `--out`. A store
path that exists but is not a directory, or that `select` cannot examine or
list, refuses as `store-location`, with a message that names the store and
the cause and says to check `--out` or the store's permissions.

A `latest-invalid` refusal prints the examined record directory and then each
validation finding, with its code and record-relative path, on stderr before
the refusal line, so the cause can be read without validating again. Its next
step is to resolve each finding, then capture again. Nothing is repaired and no
older record is selected instead.

A published record that cannot be read or decoded refuses selection
(`store-record-unreadable`, naming the file), as does one beyond the
[metadata bound](#parsed-metadata-and-its-bound) (`store-record-too-large`);
a malformed completed record identity refuses it (`store-record-order`); a
linked or special `capture-*` entry refuses it (`store-record-type`) without
following that entry; and an unidentified published directory, such as one
that cannot be searched, refuses it (`store-record-unreadable`, naming the
entry and the reason). Each of these also refuses `capture`. Matching
attempts that share the latest sequence number refuse selection as
`store-record-order` too, naming every entry that shares it, but do not
refuse `capture`, which numbers after them. A published directory whose
`record.json` decodes to `null`, `false`, `0` or an empty string is an
incomplete attempt identified by its `attempt.json`, as the
[store checks](#version-1-contract) describe: when it is the latest attempt
matching the expected candidate, selection is refused as `refresh-pending`,
which classifies the attempt, and does not establish that anything is still
writing it. An unpublished attempt that the store checks classify as
unidentified blocks every selection from the store
(`refresh-pending`, naming the attempt and the reason, and ending with the
next step that [recovery](#locks-and-recovery) describes) rather than being
treated as an unrelated candidate; it does not block `capture`. No older
passing record is selected in any of these cases.

The receipt (schema `verification-selection`, version 1) records the
`sha256:` digest of the chosen `record.json`, the candidate, selection digest,
checkout, sequence and selection time. Because `record.json` cannot list its
own digest, the receipt is what binds a copy to the exact selected record;
pass `receipt.record` from the printed object to `validate --record`.

## Validation findings

`validate` reports every independent defect with a stable code and a
record-relative path, following the
[validator reporting rules](validator-reporting.md). `record.json` is admitted
only when its directory entry is a regular file: a link is not followed, and a
directory or special file is not opened, so a FIFO cannot stall the
examination (`record-type`). The admitted bytes are read once, at most one
byte beyond the [metadata bound](#parsed-metadata-and-its-bound), and a
larger record is refused before decoding (`record-too-large`); the same bytes
are decoded and, with `--record`, hashed, so the receipt digest pins exactly
what was validated. Admission is judged before the read and says nothing about
a replacement between the two. An unreadable, oversized or unsupported record
stops the examination (`record-unreadable`, `record-too-large`,
`record-type`, `record-shape`, `record-format`, `record-version`). Otherwise the findings cover
the record's own consistency (`record-field`, `selection-shape`,
`selection-digest`, `baseline-invalid`, `outcome-*`, `result-mismatch`,
`tree-unstable`, `after-mismatch`, `artifact-shape`, `artifact-path`,
`artifact-duplicate`), the files beside it (`artifact-missing`,
`artifact-mismatch`, `artifact-unlisted`, `artifact-type`, `artifact-unreadable`, `selection-file`), and the
expectations given (`head-mismatch`, `tree-mismatch`, `selection-mismatch`,
`record-mismatch`, `result-not-pass`). Validation reads the copy only and never
repairs it.

## Locks and recovery

A capture holds `capture-<checkout hash>.lock` in the store for its whole
attempt, recording the process ID, host, start time and checkout as a compact
JSON record. The checkout hash is the lowercase hexadecimal SHA-256 of the
UTF-8 canonical checkout path. The record also holds a `token` identifying the
capture that created it; release removes the lock only while the record holds
that capture's own token, and treats any other token as another owner's. The
lock record carries no schema or version: this version's readers use only
`pid`, `host` and `createdAt` to describe the owner and `token` to release,
and ignore any other member. A second capture of the same checkout into that
store refuses
with `store-locked`, naming the lock path and describing its holder from the
decoded record: the process ID and host are displayed only when the record
decodes to a non-null, non-array object whose `pid` is a positive safe
integer and whose `host` is a nonempty string, and the optional `createdAt`
is shown after them only when it is a nonempty string; an absent, wrongly
typed or empty time is omitted while the usable details remain. A displayed
`host` or `createdAt` holding any character of U+0000–U+001F, U+007F–U+009F,
U+2028 or U+2029, exactly those code points and no broader category, makes
the whole description the one for an owner that cannot be established, the
same description a record without those usable members receives. Other
members of the record are not examined for the description, the time is not
parsed, nothing in the record is authenticated, and the checkout is not
displayed. Locks are never taken over because of their age or because a
process ID looks dead.

The lock is read at two points, when a capture finds the store locked and
describes the holder, and when a capture releases its own lock, and both
readers treat it as the fifth [parsed file](#parsed-metadata-and-its-bound):
the entry is admitted by type before it is opened, so a directory, link, FIFO
or other special file at the lock path is never followed, opened or waited
on, and a regular file is read to at most one byte beyond the bound and
decoded only within it. At acquisition, an entry that is not a regular file,
cannot be read or exceeds the bound still refuses the capture with
`store-locked`, naming the path and that the owner cannot be established with
the reason; the entry is left as it is. At release, the same entries are
treated as a changed lock, described next, with the reason and the underlying
error kept. The writer refuses an owner record beyond the bound with
`metadata-too-large` before any lock exists, as the parsed-file section says;
an ordinary record is a few hundred bytes, so that refusal is a policy the
lock shares with the other parsed files, not a case ever observed.

When a capture finds its lock already gone at release, after its attempt was
published, it prints the publication line as usual, then
`store-lock-missing` with the lock path on stderr, and exits 1. The record
and its directory stay as published. The lock can only be gone because
something removed it, so another capture of this checkout may have run into
the store meanwhile; the record's order against other attempts is
unverified, and the command does not reconstruct it. Before acting on the
store, inspect it for a lock or attempt belonging to another owner. Rely on
the record only after ordinary `select` and `validate`, which judge it by what
the store then holds; neither restores the lost ordering.

When a capture completes its attempt and then finds its lock changed at
release, holding another owner's record or content that cannot be decoded as
one, or an entry that is not a regular file, cannot be read or exceeds the
bound, the attempt has likewise already been published: the record and its
actual result stay in the store, but no publication line is printed on
stdout. The command reports on stderr that the capture published that
directory with its actual result, `pass`, `fail` or `invalid`, then that lock
cleanup failed with `store-lock-changed`, the lock path and the manual
action; it exits 1 and leaves the entry in place, so the store stays locked
for this checkout and `select` refuses it until the entry is gone. Which
refusal depends on what the entry is: a regular file, the held lock, is
reported as `refresh-pending` naming the lock; a link, FIFO or other
non-directory special entry at the lock path is refused by the history
reading, before the held-lock check, as `store-record-type` naming the
entry, as the [selection rules](#selection-rules) say; a directory at that
path is read as a capture entry under the ordinary history rules and is
promised no single code (an empty one is an unidentified published entry and
refuses `select` as `store-record-unreadable`, as it refuses a
capture of another checkout; a capture of this checkout meets it at the lock
first). The publication is reported only
from the completed result carried out of the release, never inferred from
the code: a lock changed before the attempt completed is reported as a
failure with no publication. A lock that cannot be read at release, whatever
the cause, is treated as changed in this way; the message names the entry's
type or the read error. Inspect the named entry and the store for another
owner, establish that no capture of this checkout is still running, and
only then remove the entry by hand; the command never takes it over.
After that recovery the published record is considered by ordinary `select`
and `validate` under the rules above, as the latest matching attempt with
its recorded result, which guarantees neither its selection nor a passing
result. This differs from the missing lock only in its reporting: there the
publication line is printed on stdout and the lock is already gone.

If release confirms the ownership token but cannot remove the lock,
`store-lock-unlink` names the lock path and the filesystem error's code or
message. Inspect the lock and the store, independently establish that no
capture of this checkout remains active, and only then remove any remaining
lock by hand. The command exits 1 and leaves recovery to the operator.

When capture had published, stderr names the published directory and actual
result, then reports the cleanup refusal. Each diagnostic occupies one
physical line and stdout is empty. The published record stays in the store,
and a remaining held lock still blocks `select` as `refresh-pending`. When
capture failed before publication, stderr reports the original capture
failure and the unlink failure before the combined summary. Stdout stays
empty and the command makes no publication claim.

To recover a lock left by an ended capture, establish that its capture has
ended before deleting the lock file. A reported host and process ID can help
that investigation, but neither absent or withheld details nor a process ID,
an age, a format or a refusal code proves that the owner has ended or permits
removal: inspect the named entry and the store, and independently establish
that no capture of this checkout remains active, before removing the entry by
hand. If the owner cannot be established, leave the entry in place and
investigate; reading its bytes alone proves nothing about a process. Captures
of different checkouts into one store use separate locks and do not exclude
each other; give each checkout its own store when that matters.

What a damaged store entry blocks depends on its cause, because `capture` and
`select` read the same history but need different things from it. Each
refusal ends with its next step.

- **A completed entry the history cannot use** blocks `capture` as well as
  `select`: a record that cannot be read (`store-record-unreadable`) or is
  beyond the bound (`store-record-too-large`), a malformed completed record
  identity (`store-record-order`), a linked or special entry
  (`store-record-type`), and an unidentified published directory
  (`store-record-unreadable`, naming the entry and the reason). The
  next step is to inspect the entry the refusal names, then move it out of the
  store, or capture into another `--out`; `capture` and `select` refuse the
  store until then. Restoring a permission that caused the
  refusal clears it as well. Moving the entry out removes it from that
  store's history, so `select` may then choose an older record of the same
  candidate.
- **Matching attempts that share a sequence number** block `select` only
  (`store-record-order`, naming the entries). `capture` is not blocked and
  numbers after both. The next step is to inspect the named entries, then
  move one out of the store, or capture again; `select` refuses until then.
- **An unidentified unpublished attempt**, such as a capture
  killed before it wrote its attempt file, blocks `select` only
  (`refresh-pending`, naming the attempt and the reason). `capture` is not
  blocked and numbers after the sequence in the attempt's name, whichever
  checkout wrote it. The next step is to establish that no capture of any
  checkout sharing the store is still writing it, then restore it or move it
  out of the store, or capture into another `--out`; `select` refuses until
  then.
- **An unpublished attempt with a readable identity** blocks `select` for its
  candidate while it is the latest attempt matching it (`refresh-pending`).
  Wait for that capture to end; once you have confirmed nothing is still
  writing it, keep it as failure evidence and capture again, which numbers
  after it and so becomes the latest matching attempt, or move it out of the
  store.

## Limits

- Validation admits `record.json` by the type of its directory entry and then
  reads it, and both lock readers admit the lock the same way. That order
  keeps links and special files out, and decoding and hashing one buffer
  keeps the receipt digest bound to the bytes examined; it does not detect an
  entry replaced between the type check and the read, which no lock on the
  entry prevents, and other artifacts are admitted by the inventory's type
  check only.
- Stability is checked at the endpoints. Equal HEAD, staged tree and alignment
  before and after the checks do not prove that nothing changed and was
  restored in between, nor that the checks' inputs were hermetic.
- Computing the staged tree may add tree objects to the repository's object
  store; the user's index file keeps its bytes and timestamp. In a split-index
  checkout, Git may refresh the shared index's timestamp on any read, including
  capture's (see
  [Git's split index notes](https://git-scm.com/docs/git-update-index#_split_index)).
- Ignored inputs are disclosed by location, and installed dependencies by the
  digest of `node_modules/.package-lock.json`. That digest identifies npm's
  metadata, not the installed package contents.
- Version facts identify the tools found on the path; a fact that cannot be
  observed is recorded as unavailable with its reason, and work that needs it
  cannot claim it. Each version probe has 30 seconds; a probe that has not
  answered by then is stopped, and its fact is recorded as unavailable with
  the timeout as its reason.
- Git commands and the registry's check commands run with no time limit. A
  Git that never returns, on a stalled filesystem or through a hook that
  hangs, stalls capture with its lock held until someone interrupts it;
  [recovering a lock left behind](#locks-and-recovery) then applies.
- Raw artifacts have no size bound in this tooling; the five parsed files,
  the lock included, have the [per-file bound](#parsed-metadata-and-its-bound)
  above, which is not a bound on a command's whole memory or time and is no
  policy on how many attempts or locks a store may hold. The lock's value is
  the one the other parsed files use, chosen for consistency, not derived from
  what a lock record needs. A Git command that cannot start, fails, produces
  more parsed output than the bound or is too old for `--path-format=absolute`
  (`git-spawn`, `git-exit`, `git-output-limit`,
  [described above](#git-output-and-its-bound), and `git-unsupported`, which
  capture first meets while it resolves the store and identifies the
  candidate, so it is always a refusal before an attempt starts) is handled by
  the stage that raised it. Before an attempt starts, while the
  candidate is identified or the store read for its sequence, it is a
  refusal: no attempt is created. In a started attempt before or during the
  checks (the before status, the staged diff, the input facts) the failure
  propagates: the attempt keeps `aborted.json` with that code, nothing is
  published, and the command line reports the code and the retained attempt
  directory; when that abort record cannot be written, including when it
  would exceed the [metadata bound](#parsed-metadata-and-its-bound), the
  command reports that it could not be retained at the attempted path and
  names no retained attempt. When the lock cannot be released after such a failure, each
  failure is reported in turn with its own code, message and path or next
  action, the capture failure with its retained attempt directory and the
  lock failure with the lock file, before one line says that capture and
  lock cleanup both failed; the exit status is 1 and stdout stays empty. In
  the after observations, once the checks have run, the failure is caught
  instead: the record's `after` carries `error`, an object with the `code`
  and `message`, when the after HEAD and tree could not be observed, or
  `statusError`, the reason string that `facts.json` also carries as
  `git.afterStatus.reason`, when the after status could not be produced; the
  attempt is published as a complete record with `result` `invalid`, no
  abort record or command-line exception follows (the command prints the
  publication line, reports the invalid result and exits 1), and `select`
  refuses that record as `latest-not-pass`. The parsed bound alone therefore
  does not decide whether an attempt aborts or publishes; the stage does.
- Durability of a published record under a host crash is not established.
  Only the streamed Git artifacts (`git/status-before.txt`, `git/staged.diff`
  and `git/status-after.txt`) are flushed to storage before Git's exit status
  is trusted; the check logs, `selection.json`, `facts.json`, `summary.md`,
  `record.json` and the publishing rename are written without a flush, and
  the store directory is not synced. The flush establishes that those
  artifacts reached storage on the recording host; it is not a
  crash-consistency guarantee for the record as a unit.
- Collector behavior is tested in disposable fixtures. Support on a platform is
  established only by running those tests on that platform natively. The
  [collector CI matrix](../../.github/workflows/evidence-collector.yml) runs
  these fixtures on Linux, macOS and Windows with Node 22 and 24; its presence
  alone does not establish that a particular candidate passed those runs.
