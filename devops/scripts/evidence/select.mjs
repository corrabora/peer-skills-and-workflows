// Select current completed evidence from a live store; copied-record validation
// remains separate and never implies this live-store observation happened.
import fs from 'node:fs';
import { captureAttempts } from './store-history.mjs';
import { requireUsableStore } from './store-location.mjs';
import { storeLockFile } from './store-lock.mjs';
import { validateEvidence } from './validate.mjs';

function selectionRefusal(code, message, details = {}) {
  return Object.assign(new Error(message), { code, ...details });
}

// An unidentified unpublished attempt may still be written by a capture of any
// checkout sharing the store, so the way out starts there.
const UNIDENTIFIED_NEXT_STEP =
  'establish that no capture of any checkout sharing the store is still writing it, then restore it or ' +
  'move it out of the store, or capture into another --out; select refuses until then';

// Only select needs the order two matching records with one sequence leave
// unknown: capture numbers after both, so another capture also clears it.
const DUPLICATE_NEXT_STEP =
  'inspect the named entries, then move one out of the store, or capture again, which numbers after both; ' +
  'select refuses until then, and capture is not blocked';

// The next steps of the refusals that name a condition and nothing else. Each
// is the guide's own recovery: its selection rules and lock recovery say why.
const NOT_FOUND_NEXT_STEP = 'capture the staged candidate, or check --head, --tree, --security and --out';
const LOCK_NEXT_STEP =
  "wait for that capture to end, and follow the guide's lock recovery only once you have established that no capture " +
  'of this checkout is still running';
const INCOMPLETE_NEXT_STEP =
  'wait for that capture to end; once you have confirmed nothing is still writing it, keep it as failure ' +
  'evidence and capture again, or move it out of the store';
const ABORTED_NEXT_STEP = 'resolve the failure it names, then capture again';
const CHANGED_NEXT_STEP = 'wait for any capture writing to the store to end, then select again';
const NOT_PASS_NEXT_STEP = 'read its summary.md and logs, resolve what they report, then capture again';

const matches = (identity, { head, tree, selectionDigest, checkout }) =>
  identity.head === head &&
  identity.indexTree === tree &&
  identity.selectionDigest === selectionDigest &&
  (checkout === undefined || identity.checkout === checkout);

// The attempts in one listing of `store` that match `expected`, after refusing
// an unidentified incomplete attempt, which could belong to any checkout.
function matchingAttempts(store, expected) {
  const attempts = captureAttempts(store);
  const unidentified = attempts.find(({ complete, identity }) => !complete && identity === null);
  if (unidentified)
    throw selectionRefusal(
      'refresh-pending',
      `the store holds an unidentified incomplete capture, whose identity cannot be read: ${unidentified.directory}` +
        (unidentified.reason ? ` (${unidentified.reason})` : '') +
        `; ${UNIDENTIFIED_NEXT_STEP}`,
    );
  return attempts.filter(({ identity }) => matches(identity, expected));
}

const checkoutsOf = (attempts) => [...new Set(attempts.map(({ identity }) => identity.checkout))].sort();

/**
 * Select the latest matching completed capture and bind the exact record
 * bytes read by the deciding listing. The latest matching attempt decides.
 * An incomplete latest attempt, an unidentified incomplete attempt or a held
 * lock for the checkout is a pending refresh that blocks fallback to an
 * older pass.
 *
 * The store is listed twice. The first listing finds the checkout whose lock
 * applies; the lock is then observed, and a second listing, taken after it,
 * decides every remaining rule. A capture that publishes and releases its lock
 * between the first listing and the lock check is therefore seen by the second
 * listing. If no matching capture remains or the matches no longer belong
 * only to the checkout first found, the store changed during selection and
 * the refresh is pending.
 */
export function selectEvidence({ store, head, tree, selectionDigest, checkout }) {
  const expected = { head, tree, selectionDigest, checkout };
  requireUsableStore(store);
  const discovered = matchingAttempts(store, expected);
  if (!discovered.length)
    throw selectionRefusal(
      'evidence-not-found',
      `no capture matches the expected candidate and selection; ${NOT_FOUND_NEXT_STEP}`,
    );
  const [owner, ...others] = checkoutsOf(discovered);
  if (others.length)
    throw selectionRefusal(
      'store-scope-ambiguous',
      'matching captures belong to different checkouts; keep one store per checkout, using --out to give each ' +
        'checkout its own, and select from that store',
    );
  // A held checkout lock means a capture may be starting or still finishing
  // after publication, so no published result is known to be the latest.
  const lock = storeLockFile(store, owner);
  if (fs.existsSync(lock))
    throw selectionRefusal('refresh-pending', `a capture of this checkout holds ${lock}; ${LOCK_NEXT_STEP}`);
  const matching = matchingAttempts(store, expected);
  const decided = checkoutsOf(matching);
  if (decided.length !== 1 || decided[0] !== owner)
    throw selectionRefusal(
      'refresh-pending',
      'the store changed during selection: no matching capture remains or the matches no longer belong only to ' +
        `the checkout first found; ${CHANGED_NEXT_STEP}`,
    );
  matching.sort((a, b) => b.identity.sequence - a.identity.sequence);
  const [latest, previous] = matching;
  if (previous?.identity.sequence === latest.identity.sequence) {
    const sharing = matching
      .filter(({ identity }) => identity.sequence === latest.identity.sequence)
      .map(({ directory }) => directory)
      .sort();
    throw selectionRefusal(
      'store-record-order',
      `matching captures have duplicate sequence numbers: ${sharing.join(' and ')}; ${DUPLICATE_NEXT_STEP}`,
    );
  }
  if (latest.abort)
    throw selectionRefusal(
      'latest-aborted',
      `the latest matching capture aborted at ${latest.directory}: ${latest.abort.error.code ?? 'error'}: ${latest.abort.error.message}; ${ABORTED_NEXT_STEP}`,
    );
  if (!latest.complete)
    throw selectionRefusal(
      'refresh-pending',
      `the latest matching capture has not completed: ${latest.directory}; ${INCOMPLETE_NEXT_STEP}`,
    );
  const { directory, record, recordDigest } = latest;
  if (record.result !== 'pass')
    throw selectionRefusal(
      'latest-not-pass',
      `the latest matching capture has result ${record.result}; ${NOT_PASS_NEXT_STEP}`,
    );
  const validation = validateEvidence(directory, { head, tree, selectionDigest, record: recordDigest });
  // The refusal carries the directory and every validation finding, so the
  // cause can be read without a second validation; no older pass is substituted.
  if (!validation.ok)
    throw selectionRefusal(
      'latest-invalid',
      'the latest matching capture does not validate; resolve each finding named above, then capture again',
      { directory, findings: validation.findings },
    );
  return {
    directory,
    receipt: {
      schema: 'verification-selection',
      version: 1,
      record: recordDigest,
      head,
      tree,
      selectionDigest,
      checkout: record.checkout,
      sequence: record.sequence,
      selectedAt: new Date().toISOString(),
    },
  };
}
