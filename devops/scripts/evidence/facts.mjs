// Facts about the environment a capture ran in. Each tool version is probed
// from the tool itself; a probe that cannot answer is recorded as unavailable
// with its reason rather than guessed. Versions identify the tools that were
// found; they do not prove what a check loaded.
import { spawnSync } from 'node:child_process';

export const FACTS_FILE = 'facts.json';
const PROBE_TIMEOUT_MS = 30_000;

/**
 * The first output line of `command --version`, or a reason it is unavailable:
 * a probe that has not answered within `timeout` milliseconds is stopped, and
 * the timeout is its reason.
 */
function probe(command, env, timeout) {
  // npm is a command script on Windows, which only a shell can start. The
  // shell receives one constant command line, so it adds no injected input,
  // and no argument array, which Node 24 warns about alongside a shell.
  const options = { env, encoding: 'utf8', timeout, windowsHide: true };
  const result =
    command === 'npm' && process.platform === 'win32'
      ? spawnSync(`${command} --version`, { ...options, shell: true })
      : spawnSync(command, ['--version'], { ...options, shell: false });
  if (result.error) return { reason: result.error.message };
  if (result.status !== 0) return { reason: `exited ${result.status ?? result.signal}: ${result.stderr.trim()}` };
  const line = result.stdout.trim().split(/\r?\n/u)[0];
  return line ? { value: line } : { reason: 'printed no version' };
}

/**
 * Node, npm, Git, platform and architecture facts for checks run with `env`;
 * returns { environment, unavailable }, where `unavailable` names each fact
 * that could not be probed and why. Each probe may take `probeTimeout`
 * milliseconds, 30 seconds unless the caller gives another limit.
 */
export function environmentFacts(env, { probeTimeout = PROBE_TIMEOUT_MS } = {}) {
  const environment = { node: process.version, platform: process.platform, arch: process.arch };
  const unavailable = [];
  for (const [fact, command] of [
    ['npm', 'npm'],
    ['git', 'git'],
  ]) {
    const { value, reason } = probe(command, env, probeTimeout);
    environment[fact] = value ?? null;
    if (reason) unavailable.push({ fact, reason });
  }
  return { environment, unavailable };
}
