// Runner for the repository's aggregate check suite; the registry lives in lint.mjs.
//
// A registry entry is { name, command, args?, cwd?, advisory?, applies?, requires? }.
// `cwd` is the directory the check's command runs in; without it the command
// runs in the caller's current directory. `applies()`, when given, returns
// `true` (or `{ applies: true }`) to run the check, or `{ applies: false,
// rationale }` to skip it; a skip without a nonempty rationale, or an
// `applies()` that throws, fails the check.
// The runner considers every selected check in registry order and reports an
// outcome for each, passed, failed, blocked or skipped, and the suite fails at
// the end if any required check failed or was blocked, so one run reports
// every independent failure. A check that names an earlier check in
// `requires` is blocked, not run, when a selected prerequisite's outcome in
// this run is failed (an applicability decision that failed included) or
// blocked; it reports why instead of failing for the same cause. A
// prerequisite that is skipped or not selected does not block it by itself.
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const USAGE = 'usage: lint [--only=<name>]... [--skip=<name>]...';

/** Every independent defect in the registry, so one edit fixes them all. */
function registryProblems(registry) {
  const problems = [];
  const seen = new Set();
  for (const [index, check] of registry.entries()) {
    const label = check?.name ? check.name : `entry ${index + 1}`;
    if (typeof check?.name !== 'string' || !check.name.trim()) {
      problems.push(`registry entry ${index + 1} needs a non-empty name`);
    } else if (seen.has(check.name)) {
      problems.push(`duplicate check name ${check.name}`);
    }
    if (typeof check?.name === 'string') seen.add(check.name);
    if (typeof check?.command !== 'string' || !check.command) problems.push(`check ${label} needs a command`);
    if (
      check?.args !== undefined &&
      !(Array.isArray(check.args) && Array.from(check.args).every((arg) => typeof arg === 'string'))
    ) {
      problems.push(`check ${label} needs args to be an array of strings`);
    }
    if (check?.advisory !== undefined && typeof check.advisory !== 'boolean') {
      problems.push(`check ${label} needs advisory to be a boolean`);
    }
    // `requires` holds check names, so each member follows the name rule above.
    // A malformed value is one defect of this entry; its order is not judged.
    const requires = check?.requires;
    if (requires === undefined) continue;
    if (
      !Array.isArray(requires) ||
      !Array.from(requires).every((prerequisite) => typeof prerequisite === 'string' && prerequisite.trim())
    ) {
      problems.push(`check ${label} needs requires to be an array of check names`);
      continue;
    }
    for (const prerequisite of requires) {
      if (!registry.slice(0, index).some((earlier) => earlier?.name === prerequisite)) {
        problems.push(`check ${label} requires ${prerequisite}, which is not registered before it`);
      }
    }
  }
  return problems;
}

/** Parse selection arguments; returns { only, skip, problems }. */
function selection(argv, registry) {
  const only = new Set();
  const skip = new Set();
  const problems = [];
  for (const arg of argv) {
    const match = /^--(only|skip)=(.+)$/u.exec(arg);
    if (!match) {
      problems.push(`unknown argument ${arg}`);
      continue;
    }
    const [, kind, name] = match;
    if (!registry.some((check) => check?.name === name)) problems.push(`no registered check named ${name}`);
    (kind === 'only' ? only : skip).add(name);
  }
  return { only, skip, problems };
}

// A check decides for itself whether it applies, and a skip must say which
// signals were absent: an unexplained skip hides a scope decision, so it fails
// the suite rather than passing quietly.
function applicability(check) {
  if (typeof check.applies !== 'function') return { applies: true };
  const verdict = check.applies();
  if (verdict === true || verdict?.applies === true) return { applies: true };
  const rationale = typeof verdict?.rationale === 'string' ? verdict.rationale.trim() : '';
  return { applies: false, rationale };
}

/**
 * Run the registered checks selected by `argv`; returns the exit status.
 *
 * Each executed check runs in its entry's `cwd`, or the caller's current
 * directory when the entry has none. For a selected check, `--skip=<name>`
 * takes precedence and reports the rationale `requested by --skip=<name>`
 * without evaluating `applies()` or spawning the check. An `applies()`
 * callback can also skip a check by returning a verdict other than `true` or
 * `{ applies: true }` with a nonempty `rationale`. A verdict that would skip
 * without a rationale, or an `applies()` that throws, fails the check (and
 * the suite, unless the check is advisory).
 *
 * Optional `io.log(line)` receives every line of the suite's text; by default
 * it writes to standard error. Optional `io.spawn(command, args, options)`
 * starts each check and returns a `spawnSync`-shaped result; by default it is
 * `spawnSync`. Optional `io.observe(event)` receives one event per considered check, in
 * registry order: { name, outcome ('passed' | 'failed' | 'blocked' |
 * 'skipped'), advisory, status, signal, durationMs } plus `rationale` for a
 * skip and `error` when the check could not be evaluated or started. Optional
 * `io.stdio(check)` supplies the spawn `stdio` for each executed check. Neither
 * changes the suite's text or exit status. `io.env` supplies the child
 * environment; by default it is the caller's, without NODE_TEST_CONTEXT.
 */
export function runCheckSuite(registry, argv = [], io = {}) {
  const log = io.log ?? ((line) => console.error(line));
  const spawn = io.spawn ?? spawnSync;
  const observe = io.observe ?? (() => {});
  const stdioFor = io.stdio ?? (() => 'inherit');

  const invalid = registryProblems(registry);
  const { only, skip, problems } = selection(argv, registry);
  if (invalid.length || problems.length) {
    for (const problem of [...invalid, ...problems]) log(`lint: ${problem}`);
    if (problems.length) log(USAGE);
    return 1;
  }

  // Outcome per check that was considered: 'passed', 'failed' or 'blocked'.
  const outcome = new Map();
  const failures = [];
  let ran = 0;
  let skipped = 0;
  const fail = (check, line) => {
    log(line);
    if (check.advisory) return;
    failures.push(check.name);
  };
  const report = (check, outcomeName, details = {}) =>
    observe({
      name: check.name,
      outcome: outcomeName,
      advisory: Boolean(check.advisory),
      status: null,
      signal: null,
      durationMs: 0,
      ...details,
    });

  for (const check of registry) {
    if (only.size > 0 && !only.has(check.name)) continue;
    if (skip.has(check.name)) {
      log(`lint: skipped ${check.name} (requested by --skip=${check.name})`);
      skipped += 1;
      report(check, 'skipped', { rationale: `requested by --skip=${check.name}` });
      continue;
    }

    const unmet = (check.requires ?? []).filter((name) => ['failed', 'blocked'].includes(outcome.get(name)));
    if (unmet.length) {
      outcome.set(check.name, 'blocked');
      fail(check, `lint: ${check.name} not run; prerequisite ${unmet.join(', ')} did not pass`);
      report(check, 'blocked', { rationale: `prerequisite ${unmet.join(', ')} did not pass` });
      continue;
    }

    let verdict;
    try {
      verdict = applicability(check);
    } catch (error) {
      outcome.set(check.name, 'failed');
      fail(check, `lint: ${check.name} applicability cannot be determined: ${error.message}`);
      report(check, 'failed', { error: `applicability cannot be determined: ${error.message}` });
      continue;
    }
    if (!verdict.applies) {
      skipped += 1;
      if (verdict.rationale) {
        log(`lint: skipped ${check.name}; ${verdict.rationale}`);
        report(check, 'skipped', { rationale: verdict.rationale });
      } else {
        outcome.set(check.name, 'failed');
        fail(
          check,
          `lint: ${check.name} skipped without a rationale; an inapplicable check must name the absent signals`,
        );
        report(check, 'failed', { error: 'skipped without a rationale' });
      }
      continue;
    }

    let result;
    const started = performance.now();
    try {
      // Each check runs from its registered directory with a fresh environment;
      // a check spawned from inside a Node test run must not inherit that run's context.
      const env = { ...(io.env ?? process.env) };
      delete env.NODE_TEST_CONTEXT;
      result = spawn(check.command, check.args ?? [], { stdio: stdioFor(check), cwd: check.cwd, env });
    } catch (error) {
      result = { error };
    }
    ran += 1;
    const timing = {
      status: result.status ?? null,
      signal: result.signal ?? null,
      durationMs: Math.max(0, performance.now() - started),
    };
    if (result.error || result.status !== 0) {
      outcome.set(check.name, 'failed');
      const problem = result.error ? `could not start: ${result.error.message}` : 'failed';
      const disposition = check.advisory ? ' (advisory; not failing the suite)' : '';
      fail(check, `lint: ${check.name} ${problem}${disposition}`);
      report(check, 'failed', result.error ? { ...timing, error: problem } : timing);
    } else {
      outcome.set(check.name, 'passed');
      report(check, 'passed', timing);
    }
  }

  const tally = `${ran} check(s) ran, ${skipped} skipped`;
  if (failures.length) {
    log(`lint: ${tally}; failed: ${failures.join(', ')}`);
    return 1;
  }
  log(`lint: ${tally}; all passed`);
  return 0;
}

/** Run `registry` with the process arguments and publish the suite's status as the exit code. */
export function main(registry, argv = process.argv.slice(2)) {
  process.exitCode = runCheckSuite(registry, argv);
  return process.exitCode;
}
