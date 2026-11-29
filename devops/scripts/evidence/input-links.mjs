// The real locations a checkout's linked inputs point to. A link among the
// checkout's ignored inputs (such as a linked node_modules) or a tracked link
// makes its target an input of the checks, even when the target lies outside
// the checkout, so no capture store may be placed inside it.
import fs from 'node:fs';
import path from 'node:path';
import { IGNORED_ARGUMENTS, gitBytes } from './git.mjs';

const entries = (bytes) => bytes.toString('utf8').split('\0').filter(Boolean);

/** Checkout-relative paths of ignored input locations and of tracked links. */
function linkCandidates(checkout, env) {
  const ignored = entries(gitBytes(checkout, IGNORED_ARGUMENTS, env)).map((entry) => entry.replace(/\/$/u, ''));
  const tracked = entries(gitBytes(checkout, ['ls-files', '-s', '-z'], env))
    .filter((entry) => entry.startsWith('120000 '))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1));
  return [...new Set([...ignored, ...tracked])];
}

/**
 * Canonical targets of every link among the checkout's ignored input
 * locations and tracked files. A link whose target cannot be resolved throws
 * `store-location`, since the input it names cannot be shown to be elsewhere,
 * with the system error as its cause.
 */
export function linkedInputTargets(checkout, env) {
  const targets = [];
  for (const relative of linkCandidates(checkout, env)) {
    const file = path.join(checkout, ...relative.split('/'));
    let stat;
    try {
      stat = fs.lstatSync(file);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (!stat.isSymbolicLink()) continue;
    try {
      targets.push(fs.realpathSync.native(file));
    } catch (error) {
      throw Object.assign(
        new Error(`linked input ${relative} cannot be resolved (${error.code ?? error.message})`, { cause: error }),
        { code: 'store-location' },
      );
    }
  }
  return targets;
}
