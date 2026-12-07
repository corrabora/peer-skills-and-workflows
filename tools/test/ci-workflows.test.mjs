// CI runs the same complete gate as a commit, so it installs the authoring
// toolchain that the gate's first check, lint, requires.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LINT_INSTALL } from '../lib/lint.mjs';
import { parseYaml } from '../lib/yaml.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const workflow = (name) => parseYaml(fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8'));

test('the CI gate installs the authoring toolchain before running the complete gate', () => {
  const steps = workflow('gate.yml').jobs.gate.steps;
  const install = steps.findIndex((step) => step.run?.trim() === LINT_INSTALL);
  const verify = steps.findIndex((step) => step.run?.trim() === 'node tools/verify.mjs');
  assert.ok(install >= 0, `a gate step runs exactly: ${LINT_INSTALL}`);
  assert.ok(verify > install, 'verification runs after the toolchain is installed');
});

test('a separate least-privilege workflow runs only the live security review', () => {
  const security = workflow('security.yml');
  assert.ok(security.on.schedule?.length, 'a schedule catches newly published advisories');
  assert.ok('workflow_dispatch' in security.on, 'the review can be started manually');
  const paths = security.on.pull_request?.paths ?? [];
  for (const file of [
    'package.json',
    'package-lock.json',
    '.npmrc',
    'tools/vendor/package.json',
    'tools/vendor/package-lock.json',
    'tools/security-review.mjs',
    'tools/lib/security-*.mjs',
    'tools/test/security-*.test.mjs',
    '.github/workflows/security.yml',
  ]) {
    assert.ok(paths.includes(file), `pull requests changing ${file} run the review`);
  }
  assert.deepEqual(security.permissions, { contents: 'read' });
  const { steps } = security.jobs.security;
  const gateUses = workflow('gate.yml')
    .jobs.gate.steps.map((step) => step.uses)
    .filter(Boolean);
  assert.deepEqual(steps.map((step) => step.uses).filter(Boolean), gateUses, 'the same pinned actions as the gate');
  const runs = steps.map((step) => step.run?.trim()).filter(Boolean);
  assert.ok(runs.includes(LINT_INSTALL), 'the development graph is installed for its signature scan');
  assert.equal(runs.at(-1), 'node tools/security-review.mjs');
  assert.ok(!runs.some((run) => run.includes('verify.mjs') || run.includes('--test')), 'the offline gate is not rerun');
  assert.ok(
    !JSON.stringify(workflow('gate.yml')).includes('security-review'),
    'security stays out of the offline gate',
  );
});

/** Repository files the security command loads, following relative imports from its entry point. */
function importClosure(entry) {
  const seen = new Set();
  const visit = (file) => {
    const relative = path.relative(root, file).split(path.sep).join('/');
    if (seen.has(relative)) return;
    seen.add(relative);
    const text = fs.readFileSync(file, 'utf8');
    for (const [, specifier] of text.matchAll(/^import[^'"]*['"](\.{1,2}\/[^'"]+)['"]/gm)) {
      visit(path.resolve(path.dirname(file), specifier));
    }
  };
  visit(path.join(root, entry));
  return [...seen].sort();
}

const matchesFilter = (file, pattern) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`).test(file);

test('pull requests changing any module the security command loads run the review', () => {
  const paths = workflow('security.yml').on.pull_request.paths;
  const closure = importClosure('tools/security-review.mjs');
  assert.ok(closure.includes('tools/lib/vendor.mjs') && closure.includes('tools/lib/plugin-payload.mjs'));
  const uncovered = closure.filter((file) => !paths.some((pattern) => matchesFilter(file, pattern)));
  assert.deepEqual(uncovered, [], 'every loaded module is a security workflow trigger');
});

test('the collector workflow keeps its three operating systems, both Node versions and its collector test files', () => {
  const job = workflow('evidence-collector.yml').jobs.collector;
  assert.deepEqual(job.strategy.matrix.os, ['ubuntu-latest', 'macos-latest', 'windows-latest']);
  assert.deepEqual(job.strategy.matrix.node, ['22', '24']);
  const command = job.steps.map((step) => step.run?.trim()).find((run) => run?.startsWith('node --test'));
  assert.ok(command, 'a step runs the collector tests with node --test');
  const files = command
    .split(/\s+/u)
    .slice(2)
    .map((file) => file.replaceAll('"', ''));
  assert.deepEqual(files, [
    'devops/scripts/runner.test.mjs',
    'devops/scripts/evidence.test.mjs',
    'devops/scripts/lint.test.mjs',
    'devops/scripts/test-spawn.test.mjs',
    'devops/scripts/lints/test-modules.test.mjs',
    'devops/scripts/evidence/**/*.test.mjs',
  ]);
  for (const file of files.filter((name) => !name.includes('*')))
    assert.ok(fs.existsSync(path.join(root, file)), `${file} exists`);
});

test('the PR merge gate enforces archive digest parity on release PRs while staying read-only', () => {
  const gate = workflow('gate.yml');
  assert.deepEqual(gate.permissions, { contents: 'read' });
  const steps = gate.jobs.gate.steps;
  const parity = steps.find((step) =>
    step.run?.includes('node tools/check-release-pr.mjs --base "$BASE_SHA" --repo "${GITHUB_REPOSITORY}"'),
  );
  assert.ok(parity, 'gate runs fail-closed release PR check with hosted repository lookup on release PRs');
  assert.match(parity.if ?? '', /pull_request/);
  assert.ok(parity.env?.GH_TOKEN, 'read-only PR gate passes GH_TOKEN for GitHub release asset lookup');
});

test('the post-merge release workflow publishes deterministic archives on main with least privilege and pinned actions', () => {
  const release = workflow('release.yml');
  assert.deepEqual(release.on.push.branches, ['main']);
  assert.ok('workflow_dispatch' in release.on);
  assert.equal(
    release.jobs.release.if,
    "github.ref == 'refs/heads/main'",
    'release job is guarded to refs/heads/main even on manual workflow_dispatch',
  );
  assert.deepEqual(release.permissions, { contents: 'read' });
  assert.deepEqual(release.jobs.release.permissions, { contents: 'write' });
  const gateUses = workflow('gate.yml')
    .jobs.gate.steps.map((step) => step.uses)
    .filter(Boolean);
  const releaseSteps = release.jobs.release.steps;
  assert.deepEqual(
    releaseSteps.map((step) => step.uses).filter(Boolean),
    gateUses,
    'release workflow uses the same pinned actions as the gate',
  );
  const runs = releaseSteps.map((step) => step.run ?? '').join('\n');
  assert.ok(runs.includes(LINT_INSTALL), 'installs authoring toolchain before verification');
  assert.ok(runs.includes('node tools/verify.mjs'), 'runs full offline verification before publishing');
  assert.ok(runs.includes('node tools/check-release-state.mjs'), 'verifies confirmed release absence and tag target');
  assert.ok(runs.includes('node tools/package-plugin.mjs --check-release --tag'), 'fails closed on digest mismatch');
  assert.ok(runs.includes('gh release create'), 'publishes release zip and SHA256SUMS to GitHub Releases');
  const buildStep = releaseSteps.find((step) => step.name === 'Build deterministic release archive');
  const publishStep = releaseSteps.find((step) => step.name === 'Publish GitHub Release');
  assert.ok(
    buildStep?.run?.includes('--out "${RUNNER_TEMP}/release/${{ steps.check.outputs.asset }}"'),
    'build step consumes canonical asset output from check-release-state',
  );
  assert.ok(
    publishStep?.run?.includes('"${RUNNER_TEMP}/release/${{ steps.check.outputs.asset }}"'),
    'publish step consumes canonical asset output from check-release-state',
  );
  assert.equal(
    runs.includes('peer-${{ steps.check.outputs.tag }}.zip'),
    false,
    'release workflow does not reconstruct the archive filename outside check-release-state',
  );
});
