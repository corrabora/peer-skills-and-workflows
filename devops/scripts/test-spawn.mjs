// The limit tests put on a child process they spawn, shared by the evidence
// tests and the lint tests.
import { spawnSync } from 'node:child_process';

/**
 * How long a test lets a spawned child run before killing it. The limit guards
 * against a hung child, one that would otherwise stall the suite; it does not
 * bound a slow run, so it is generous enough for a heavily loaded machine.
 */
export const SPAWN_LIMIT_MS = 180_000;

/**
 * `spawnSync(command, args, options)` under `options.timeout`, by default
 * `SPAWN_LIMIT_MS`. A child killed at its limit, or ended by any signal, or
 * one that could not be run, has no exit status and no output, which would
 * surface only as an unrelated mismatch; this throws instead, naming the
 * command, the limit and the cause. The error carries `limit`, the limit in
 * milliseconds, only when the child was killed at it, so a caller can word
 * that case apart from every other. Otherwise it returns the result.
 */
export function spawnLimited(command, args, options = {}) {
  const timeout = options.timeout ?? SPAWN_LIMIT_MS;
  const result = spawnSync(command, args, { ...options, timeout });
  if (result.error || result.signal) {
    const causes = [result.error?.code ?? result.error?.message, result.signal && `signal ${result.signal}`];
    const failure = new Error(
      `${[command, ...args].join(' ')} ended without an exit status under its ${timeout} ms limit: ${causes.filter(Boolean).join(', ')}`,
      { cause: result.error },
    );
    if (result.error?.code === 'ETIMEDOUT') failure.limit = timeout;
    throw failure;
  }
  return result;
}
