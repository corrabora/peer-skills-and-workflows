#!/usr/bin/env node
// The repository's single aggregate check registry.
//
// Adding a check is one entry here; the developer, npm, the commit hook and CI
// all run this registry. Each entry spells its arguments once. Checks that need
// the authoring toolchain require only the cheap `toolchain` capability check,
// never a clean verdict from another check, so one failure hides no other.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { invokedDirectly } from './entry-point.mjs';
import { LINT_NAMES } from './lints/names.mjs';
import { main } from './runner.mjs';

// The canonical spelling, so that the selection digest does not depend on how
// the path to these tools was spelled.
const checkout = fs.realpathSync.native(path.resolve(fileURLToPath(new URL('../..', import.meta.url))));
const script = (relative) => path.join(checkout, ...relative.split('/'));
// This module owns the registry: an entry, its arguments and its prerequisites
// are frozen so that no importer can alter what another caller then runs.
// A caller composes its own array to run more, as evidence capture does.
const node = (name, args, options = {}) => {
  const entry = { name, command: process.execPath, args: Object.freeze(args), cwd: checkout, ...options };
  if (entry.requires) entry.requires = Object.freeze([...entry.requires]);
  return Object.freeze(entry);
};
const check = (name, options) => node(name, [script('devops/scripts/check.mjs'), name], options);
const requiresToolchain = { requires: ['toolchain'] };
// The house lints that load the authoring toolchain: the two that parse
// JavaScript and TypeScript structure, the one that reads Markdown links, and
// the one that reads the comments of JavaScript, TypeScript, TOML and Markdown
// files through the toolchain's parsers.
const LOADS_TOOLCHAIN = new Set([
  'module-root-lint',
  'holding-pen-lint',
  'no-external-refs-lint',
  'no-transcript-refs-lint',
]);

export const registry = Object.freeze([
  check('toolchain'),
  check('javascript-lint', requiresToolchain),
  node('skill-metadata', [script('tools/validate.mjs')]),
  node('writing-references', [script('tools/generate-writing-references.mjs'), '--check']),
  check('vendored-dependencies'),
  check('plugin-package'),
  check('payload-lint-coverage'),
  node('plugin-payload', [script('tools/generate-plugin.mjs'), '--check']),
  check('package-references'),
  ...LINT_NAMES.map((name) =>
    node(name, [script('devops/scripts/lints/cli.mjs'), name], LOADS_TOOLCHAIN.has(name) ? requiresToolchain : {}),
  ),
  node('tests', ['--test'], requiresToolchain),
]);

// Checks outside the offline baseline, which a capture runs only when explicitly
// requested. Security review reaches the network; the gate never runs it.
export const evidenceAdditions = Object.freeze({
  security: node('security-review', [script('tools/security-review.mjs')]),
});

export { runCheckSuite } from './runner.mjs';

if (invokedDirectly(import.meta.url)) main(registry);
