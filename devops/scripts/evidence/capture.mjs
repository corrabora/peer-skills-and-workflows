// Capture the staged candidate's verification: run the supplied registry once
// through the shared runner, with each check's raw streams written to files,
// and record the outcomes beside the candidate identity they apply to.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runCheckSuite } from '../runner.mjs';
import { verificationEnvironment } from '../git-environment.mjs';
import { candidateIdentity } from './candidate.mjs';
import { SELECTION_FILE, captureRuntime, literalSelection, selectionDigest } from './selection.mjs';
import { LOGS_DIRECTORY, RECORD_FILE, SUITE_LOG, artifactManifest, checkLog } from './artifacts.mjs';
import { RECORD_SCHEMA, RECORD_VERSION } from './record-conformance.mjs';
import { FACTS_FILE, environmentFacts } from './facts.mjs';
import { SUMMARY_FILE, renderSummary } from './summary.mjs';
import { retainGitBefore, retainGitAfter } from './git-observations.mjs';
import { inputFacts } from './input-facts.mjs';
import { withAbortRecord } from './abort.mjs';
import { writeMetadata } from './metadata-files.mjs';
import { resolveStore, unusableStore } from './store-location.mjs';
import { withStoreLock } from './store-lock.mjs';
import { ATTEMPT_FILE, PARTIAL_SUFFIX, attemptName, nextCaptureSequence } from './store-history.mjs';
import { requirePortableCheckNames } from './check-names.mjs';

/**
 * Capture `registry` for the candidate at `root` into a new directory under
 * `out`, or the checkout-root store by default; returns { directory, record }.
 * `baseline` names the registry's canonical checks when it also holds
 * explicit additions; by default every check is baseline.
 * Throws before any check runs or output is written when the store location
 * is refused or the candidate cannot be identified.
 */
export function captureEvidence({
  root,
  registry,
  baseline = registry.map(({ name }) => name),
  out,
  env = process.env,
}) {
  requirePortableCheckNames(registry);
  const store = resolveStore({ root, out, env });
  const { head, tree } = candidateIdentity(root, { env });
  try {
    fs.mkdirSync(store, { recursive: true });
  } catch (error) {
    throw unusableStore(store, error.code ?? error.message, error);
  }
  return withStoreLock(store, root, () => captureChecks({ root, registry, baseline, out: store, env }, { head, tree }));
}

/**
 * The candidate as observed after the checks ran. Equality with the starting
 * identity shows only that the endpoints match, not that nothing changed and
 * was restored in between.
 */
function observeAfter(root, env, before) {
  try {
    const { head, tree } = candidateIdentity(root, { env });
    return { head, tree, stable: head === before.head && tree === before.tree };
  } catch (error) {
    return { error: { code: error.code ?? null, message: error.message }, stable: false };
  }
}

function captureChecks({ root, registry, baseline, out, env }, { head, tree }) {
  const checkout = fs.realpathSync.native(root);
  const sequence = nextCaptureSequence(out, checkout);
  const selection = literalSelection(registry);
  const runtime = captureRuntime();
  const digest = selectionDigest(selection, checkout, runtime);
  // The attempt is private until published by renaming it to its final name;
  // its attempt file names what it proves before any check runs.
  const name = attemptName(sequence, randomUUID());
  const directory = path.join(out, `${name}${PARTIAL_SUFFIX}`);
  fs.mkdirSync(directory);
  const attempt = { checkout, sequence, head, indexTree: tree, selectionDigest: digest };
  return withAbortRecord(directory, attempt, () =>
    runAndPublishAttempt({
      root,
      registry,
      baseline,
      env,
      directory,
      published: path.join(out, name),
      attempt,
      selection,
      runtime,
    }),
  );
}

function runAndPublishAttempt({ root, registry, baseline, env, directory, published, attempt, selection, runtime }) {
  const { checkout, sequence, head, indexTree: tree, selectionDigest: digest } = attempt;
  writeMetadata(path.join(directory, ATTEMPT_FILE), { schema: 'verification-attempt', version: 1, ...attempt });
  const logs = path.join(directory, LOGS_DIRECTORY);
  fs.mkdirSync(logs);
  const beforeGit = retainGitBefore(root, directory, env);
  const inputs = inputFacts(root, env);

  const outcomes = [];
  const suite = [];
  const open = [];
  const executed = new Set();
  const checkEnvironment = verificationEnvironment(env);
  const started = new Date();
  // A failure to open a check's log is the collector's, not the check's: it
  // must abort the attempt rather than become a check outcome, even an
  // advisory one. Later checks are not started once the record is unusable.
  let collectorFailure;
  const openLog = (check, stream) => {
    if (collectorFailure) throw collectorFailure;
    try {
      const descriptor = fs.openSync(path.join(directory, checkLog(check.name, stream)), 'wx');
      open.push(descriptor);
      return descriptor;
    } catch (error) {
      collectorFailure = error;
      throw error;
    }
  };
  let status;
  try {
    status = runCheckSuite(registry, [], {
      env: checkEnvironment,
      log: (line) => suite.push(line),
      observe: (event) => outcomes.push(event),
      stdio: (check) => {
        const streams = [openLog(check, 'stdout'), openLog(check, 'stderr')];
        executed.add(check.name);
        return ['ignore', ...streams];
      },
    });
  } finally {
    for (const descriptor of open) fs.closeSync(descriptor);
  }
  if (collectorFailure) throw collectorFailure;
  fs.writeFileSync(path.join(directory, SUITE_LOG), suite.map((line) => `${line}\n`).join(''));
  writeMetadata(path.join(directory, SELECTION_FILE), selection);

  const after = observeAfter(root, env, { head, tree });
  const afterStatus = retainGitAfter(root, directory, env);
  const { stable, ...afterFacts } = after;
  const treeStable = stable && afterStatus.available;
  if (!afterStatus.available) afterFacts.statusError = afterStatus.reason;
  const result = !treeStable ? 'invalid' : status === 0 ? 'pass' : 'fail';
  const finished = new Date();
  const facts = {
    schema: 'verification-facts',
    version: 1,
    ...environmentFacts(checkEnvironment),
    ...inputs,
    git: { ...beforeGit, afterStatus },
    timing: {
      startedAt: started.toISOString(),
      finishedAt: finished.toISOString(),
      durationMs: Math.max(0, finished.getTime() - started.getTime()),
    },
  };
  fs.writeFileSync(path.join(directory, FACTS_FILE), `${JSON.stringify(facts, null, 2)}\n`);
  const record = {
    schema: RECORD_SCHEMA,
    version: RECORD_VERSION,
    checkout,
    sequence,
    head,
    indexTree: tree,
    result,
    treeStable,
    baseline,
    selection,
    selectionDigest: digest,
    runtime,
    after: afterFacts,
    outcomes,
  };
  fs.writeFileSync(path.join(directory, SUMMARY_FILE), renderSummary(record, facts, executed));
  record.artifacts = artifactManifest(directory);
  // The record's exact bytes are checked against the metadata bound before it
  // is written, so an attempt is never published with a record its consumers
  // would refuse; an oversized record aborts the attempt unpublished.
  writeMetadata(path.join(directory, RECORD_FILE), record);
  fs.renameSync(directory, published);
  return { directory: published, record };
}
