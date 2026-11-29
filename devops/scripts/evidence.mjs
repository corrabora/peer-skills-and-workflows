// Repository verification evidence command. Capture runs this checkout's
// entire canonical registry, plus explicitly requested additions, and records
// the result; argument errors are decided before Git, the store or any check.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { singleLine } from '../../tools/lib/display-safety.mjs';
import { invokedDirectly } from './entry-point.mjs';
import { captureEvidence } from './evidence/capture.mjs';
import { evidenceAdditions, registry } from './lint.mjs';
import { evidenceArguments, UsageError } from './evidence/arguments.mjs';
import { selectEvidence } from './evidence/select.mjs';
import { validateEvidence } from './evidence/validate.mjs';
import { literalSelection, selectionDigest } from './evidence/selection.mjs';
import { DEFAULT_STORE } from './evidence/store-location.mjs';
import { STORE_LOCK_CHANGED, STORE_LOCK_MISSING, STORE_LOCK_UNLINK } from './evidence/store-lock.mjs';

const USAGE = [
  'usage: node devops/scripts/evidence.mjs capture [--security] [--out <store>]',
  '       node devops/scripts/evidence.mjs select --head <id> --tree <id> [--security] [--out <store>]',
  '       node devops/scripts/evidence.mjs validate <record-directory> --head <id> --tree <id> [--record <sha256:hex>] [--security]',
].join('\n');
const checkout = fs.realpathSync.native(path.resolve(fileURLToPath(new URL('../..', import.meta.url))));

const selectedChecks = (security) => (security ? [...registry, evidenceAdditions.security] : registry);

function expectedCandidate(options) {
  return {
    head: options.head,
    tree: options.tree,
    selectionDigest: selectionDigest(literalSelection(selectedChecks(options.security)), checkout),
  };
}

/** The line that names a published attempt: where it is and what it recorded. */
const publication = ({ directory, record }) =>
  JSON.stringify({
    directory,
    result: record.result,
    sequence: record.sequence,
    head: record.head,
    tree: record.indexTree,
    selectionDigest: record.selectionDigest,
  });

function capture(options, { out: write, error: report, env }) {
  let result;
  try {
    result = captureEvidence({
      root: checkout,
      registry: selectedChecks(options.security),
      baseline: registry.map(({ name }) => name),
      out: options.out === undefined ? undefined : path.resolve(options.out),
      env,
    });
  } catch (failure) {
    // The attempt was published before its lock was found missing: the store
    // holds it, so it is reported as published; the command still fails,
    // because its order against another capture is not established.
    if (failure.code === STORE_LOCK_MISSING && failure.result) {
      write(publication(failure.result));
      report(`evidence: capture published ${failure.result.directory} but [${failure.code}]: ${failure.message}`);
      return 1;
    }
    // The attempt was published, then its lock was found changed at release:
    // another owner's record, content that cannot be decoded, an entry that
    // is not a regular file, or one that cannot be read or is beyond the
    // bound. The store holds the record with its actual result, the lock
    // entry stays for manual recovery, and nothing is printed on stdout. The
    // result carried from release is the only evidence of publication used
    // here; the code alone never implies it.
    if (failure.code === STORE_LOCK_CHANGED && failure.result) {
      const { directory, record } = failure.result;
      report(
        `evidence: capture published ${directory} with result ${record.result}, but lock cleanup failed ` +
          `[${failure.code}]: ${failure.message}`,
      );
      return 1;
    }
    // The attempt was published and the lock was still this capture's, but
    // removing it failed. The carried result is the only evidence of
    // publication: the actual directory and result come first, then the
    // refusal with the lock path, the filesystem error and the recovery. Both
    // lines are displayed single-line, and nothing is printed on stdout.
    if (failure.code === STORE_LOCK_UNLINK && failure.result) {
      const { directory, record } = failure.result;
      report(singleLine(`evidence: capture published ${directory} with result ${record.result}`));
      reportFailure(failure, 'capture', report);
      return 1;
    }
    throw failure;
  }
  write(publication(result));
  const { directory, record } = result;
  if (record.result !== 'pass') report(`evidence: capture recorded result ${record.result}: ${directory}`);
  return record.result === 'pass' ? 0 : 1;
}

function select(options, write) {
  const result = selectEvidence({
    store: options.out === undefined ? path.join(checkout, DEFAULT_STORE) : path.resolve(options.out),
    ...expectedCandidate(options),
  });
  write(JSON.stringify(result));
  return 0;
}

function validate(options, write) {
  const expected = { ...expectedCandidate(options), ...(options.record ? { record: options.record } : {}) };
  const result = validateEvidence(path.resolve(options.directory), expected);
  write(JSON.stringify(result));
  return result.ok ? 0 : 1;
}

// Every diagnostic reportFailure emits is one physical line, and the text it
// quotes comes from the store: a parser's excerpt of a malformed selection
// file, a record's result, an abort record's code and message. A line break
// or control character in that text would otherwise split a diagnostic or
// let stored bytes print as a line of their own, such as a forged publication
// line. So each completed line passes once through `singleLine`, the display
// rule in `display-safety.mjs`: LF, CR and TAB display as `\n`, `\r` and `\t`,
// and every other code point of U+0000–U+001F, U+007F–U+009F, U+2028 and
// U+2029 as a lowercase `\uXXXX`. The stored bytes, the failure and finding
// objects and the JSON `select` and `validate` print are untouched. The rule
// applies to every line reportFailure emits, and capture separately applies
// it to the publication line it prints before reporting a failed removal of
// its own lock (`STORE_LOCK_UNLINK`). It is not applied to the usage text or
// to capture's other publication output, including the publication lines of
// the missing-lock and changed-lock branches.

/**
 * Report a failure of `command` on stderr through `error`, one line at a
 * time: the record it examined and every finding before the verdict, the
 * verdict with its code, and the attempt directory when an abort record was
 * retained there. A failure that aggregates others, such as a capture that
 * failed while its lock could not be released, or whose abort record could
 * not be written, reports each member this way first, so every code, path
 * and next action stays visible, then its own summary line. Each line is
 * displayed single-line as described above.
 */
export function reportFailure(failure, command, error) {
  const line = (text) => error(singleLine(text));
  for (const member of failure.errors ?? []) reportFailure(member, command, error);
  // A refusal that examined a record names it and every finding before the verdict.
  if (failure.directory) line(`evidence: ${command} examined ${failure.directory}`);
  for (const { code, path: at, pointer, message } of failure.findings ?? [])
    line(`evidence: ${at}${pointer ? `#${pointer}` : ''}: [${code}] ${message}`);
  line(`evidence: ${command} refused${failure.code ? ` [${failure.code}]` : ''}: ${failure.message}`);
  if (failure.attemptDirectory) line(`evidence: aborted attempt retained at ${failure.attemptDirectory}`);
}

/**
 * Run the evidence command; returns 0 for success, 1 for refused or invalid
 * evidence, and 2 for usage errors. Consumer commands never run checks.
 */
export function main(argv = process.argv.slice(2), io = {}) {
  const out = io.out ?? ((line) => console.log(line));
  const error = io.error ?? ((line) => console.error(line));
  const env = io.env ?? process.env;
  let options;
  try {
    options = evidenceArguments(argv);
  } catch (failure) {
    if (!(failure instanceof UsageError)) throw failure;
    error(failure.message);
    error(USAGE);
    return 2;
  }
  try {
    if (options.command === 'capture') return capture(options, { out, error, env });
    if (options.command === 'select') return select(options, out);
    return validate(options, out);
  } catch (failure) {
    reportFailure(failure, options.command, error);
    return 1;
  }
}

if (invokedDirectly(import.meta.url)) process.exitCode = main();
