// Generation of the self-contained plugin payload distributed through the
// marketplace catalogs (Git-backed for Codex and deterministic release
// archives for Claude Code and Antigravity). Codex fingerprints every file of
// an installed plugin for hook trust, so the payload is a copy of the runtime
// package without the authoring checkout's Git metadata, tests or
// authoring-only tools.
import fs from 'node:fs';
import path from 'node:path';
import { lintTargets } from './lint.mjs';
import { antigravityHookDefinitions } from './successor-hook-events.mjs';
export { ANTIGRAVITY_HOOK_EVENTS, ANTIGRAVITY_HOOK_GROUP } from './successor-hook-events.mjs';

/** Payload directory, relative to the authoring checkout; Codex selects it directly and archive catalogs package it. */
export const PAYLOAD_DIRECTORY = 'plugins/peer';
export const ANTIGRAVITY_PLUGIN_HOOKS_FILE = 'hooks.json';
export const ANTIGRAVITY_PLUGIN_HOOK_COMMAND = 'node "tools/successor.mjs" hook --engine antigravity';

export function antigravityPluginHooksBytes() {
  const definition = antigravityHookDefinitions(ANTIGRAVITY_PLUGIN_HOOK_COMMAND);
  return Buffer.from(`${JSON.stringify(definition, null, 2)}\n`);
}

/** Authoring paths copied into the payload, with their relative layout preserved. */
export const PAYLOAD_PARTS = [
  'LICENSE',
  'README.md',
  'package.json',
  'defaults.yaml',
  '.antigravity-plugin/plugin.json',
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  'hooks',
  'skills',
  'workflow',
  'tools',
  'docs/installation.md',
  'docs/writing-guidance.md',
  'docs/guidance/adr-format.md',
  'docs/guidance/glossary-format.md',
  'docs/guidance/record-format-adoption.md',
];

/**
 * Paths under `PAYLOAD_PARTS` left out: tests, which `node --test` would
 * discover twice, and authoring-only tools, including this generator, which
 * must not copy itself into its own output.
 */
export const PAYLOAD_EXCLUSIONS = [
  'tools/lint.mjs',
  'tools/security-review.mjs',
  'tools/lib/lint.mjs',
  'tools/lib/security-review.mjs',
  'tools/lib/security-vendor.mjs',
  'tools/lib/security-repository.mjs',
  'tools/test',
  'tools/test-support',
  'tools/verify.mjs',
  'tools/commit-verify.mjs',
  'tools/install-hooks.mjs',
  'tools/generate-plugin.mjs',
  'tools/package-plugin.mjs',
  'tools/check-release-pr.mjs',
  'tools/check-release-state.mjs',
  'tools/lib/plugin-archive-format.mjs',
  'tools/lib/plugin-archive.mjs',
  'tools/lib/plugin-package.mjs',
  'tools/lib/plugin-payload.mjs',
  'tools/lib/release-workflows.mjs',
];

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const RUNTIME_MANIFEST_FIELDS = new Set(['name', 'private', 'license', 'description', 'engines']);
const DEVELOPMENT_MANIFEST_FIELDS = new Set(['devEngines', 'scripts', 'devDependencies', 'overrides']);

/** Derive the runtime manifest, refusing fields whose shipping policy is not classified. */
function runtimeManifestBytes(sourceRoot) {
  const manifest = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'package.json'), 'utf8'));
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('package.json must contain a manifest object');
  }
  const runtime = {};
  for (const [field, value] of Object.entries(manifest)) {
    if (RUNTIME_MANIFEST_FIELDS.has(field)) runtime[field] = value;
    else if (!DEVELOPMENT_MANIFEST_FIELDS.has(field)) {
      throw new Error(`package.json contains an unclassified manifest field: ${field}`);
    }
  }
  return Buffer.from(`${JSON.stringify(runtime, null, 2)}\n`);
}

/**
 * Throw unless each component of the POSIX path `relative` below `root` is a
 * real directory, so that no link redirects a read or write out of the
 * checkout. With `allowMissing`, an absent component ends the check.
 */
function requireRealDirectories(root, relative, { allowMissing = false } = {}) {
  let current = root;
  for (const name of relative.split('/')) {
    current = path.join(current, name);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (allowMissing && error.code === 'ENOENT') return;
      throw error;
    }
    if (!stat.isDirectory())
      throw new Error(
        `${path.relative(root, current)} is a link or not a directory; the plugin payload neither follows nor replaces links`,
      );
  }
}

/**
 * Throw unless the payload directory and its ancestors are absent or real
 * directories and every existing payload entry is a regular file or directory.
 */
function requireUnlinkedOutput(sourceRoot) {
  requireRealDirectories(sourceRoot, PAYLOAD_DIRECTORY, { allowMissing: true });
  const target = path.join(sourceRoot, ...PAYLOAD_DIRECTORY.split('/'));
  if (!fs.existsSync(target)) return;
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (!entry.isFile())
        throw new Error(
          `${path.relative(sourceRoot, full)} is not a regular file or directory; the plugin payload neither follows nor replaces links`,
        );
    }
  };
  visit(target);
}

/**
 * The payload's files as sorted POSIX paths relative to both roots. Every
 * selected entry must be a regular file or directory; anything else throws
 * before the caller writes.
 */
export function payloadFiles(sourceRoot) {
  const files = [];
  const visit = (relative) => {
    if (PAYLOAD_EXCLUSIONS.includes(relative)) return;
    const full = path.join(sourceRoot, ...relative.split('/'));
    const stat = fs.lstatSync(full);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(full).sort(byCodeUnit)) visit(`${relative}/${name}`);
    } else if (stat.isFile()) {
      files.push(relative);
    } else {
      throw new Error(
        `${relative} is not a regular file or directory; the plugin payload copies neither links nor special files`,
      );
    }
  };
  for (const part of PAYLOAD_PARTS) {
    const parent = path.posix.dirname(part);
    if (parent !== '.') requireRealDirectories(sourceRoot, parent);
    visit(part);
  }
  if (!files.includes(ANTIGRAVITY_PLUGIN_HOOKS_FILE)) files.push(ANTIGRAVITY_PLUGIN_HOOKS_FILE);
  return files.sort(byCodeUnit);
}

/** Authored JavaScript copied into the plugin; upstream node_modules bytes are manifest-pinned. */
export function payloadJavaScript(sourceRoot) {
  return payloadFiles(sourceRoot).filter(
    (file) => /\.[cm]?js$/.test(file) && !file.split('/').includes('node_modules'),
  );
}

/** Prove the gate's lint target set covers every authored JavaScript payload source. */
export function checkPayloadLintCoverage({ sourceRoot, out }) {
  try {
    const targets = new Set(lintTargets(sourceRoot));
    const uncovered = payloadJavaScript(sourceRoot).filter((file) => !targets.has(file));
    if (uncovered.length) {
      for (const file of uncovered) out.error(`FAIL    payload JavaScript is not a lint target: ${file}`);
      return false;
    }
    out.info('ok      every authored payload JavaScript source is a lint target');
    return true;
  } catch (error) {
    out.error(`FAIL    payload lint coverage: ${error.message}`);
    return false;
  }
}

/**
 * Replace the payload directory with a fresh copy of the selected files.
 * Links among the selected sources or the existing output throw before any write.
 */
export function generatePluginPayload(sourceRoot) {
  const files = payloadFiles(sourceRoot);
  const manifest = runtimeManifestBytes(sourceRoot);
  const antigravityHooks = antigravityPluginHooksBytes();
  requireUnlinkedOutput(sourceRoot);
  const target = path.join(sourceRoot, ...PAYLOAD_DIRECTORY.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(target), '.peer-'));
  try {
    for (const relative of files) {
      const destination = path.join(staging, ...relative.split('/'));
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      if (relative === ANTIGRAVITY_PLUGIN_HOOKS_FILE) {
        fs.writeFileSync(destination, antigravityHooks);
        continue;
      }
      fs.copyFileSync(path.join(sourceRoot, ...relative.split('/')), destination);
      if (relative === 'package.json') fs.writeFileSync(destination, manifest);
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(staging, target);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return files;
}

/** Read-only source parity, with the package manifest compared to its runtime derivation. */
export function checkPluginPayload({ sourceRoot, out }) {
  try {
    const expected = payloadFiles(sourceRoot);
    const manifest = runtimeManifestBytes(sourceRoot);
    const antigravityHooks = antigravityPluginHooksBytes();
    requireUnlinkedOutput(sourceRoot);
    const target = path.join(sourceRoot, ...PAYLOAD_DIRECTORY.split('/'));
    const directories = new Set(['']);
    for (const file of expected) {
      let parent = path.posix.dirname(file);
      while (parent !== '.') {
        directories.add(parent);
        parent = path.posix.dirname(parent);
      }
    }
    const actual = [];
    const visit = (relative) => {
      const full = path.join(target, relative);
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) {
        if (!directories.has(relative)) throw new Error(`unexpected directory ${relative}`);
        for (const name of fs.readdirSync(full).sort(byCodeUnit)) visit(relative ? `${relative}/${name}` : name);
      } else if (stat.isFile()) actual.push(relative);
      else throw new Error(`non-regular entry ${relative}`);
    };
    visit('');
    const actualSet = new Set(actual);
    const expectedSet = new Set(expected);
    for (const file of actual) if (!expectedSet.has(file)) throw new Error(`unexpected file ${file}`);
    for (const file of expected) {
      if (!actualSet.has(file)) throw new Error(`missing file ${file}`);
      const copy = path.join(target, file);
      if (file === ANTIGRAVITY_PLUGIN_HOOKS_FILE) {
        if (!antigravityHooks.equals(fs.readFileSync(copy))) throw new Error(`content differs: ${file}`);
        if ((fs.statSync(copy).mode & 0o111) !== 0) throw new Error(`executable mode differs: ${file}`);
        continue;
      }
      const original = path.join(sourceRoot, file);
      const bytes = file === 'package.json' ? manifest : fs.readFileSync(original);
      if (!bytes.equals(fs.readFileSync(copy))) throw new Error(`content differs: ${file}`);
      if ((fs.statSync(original).mode & 0o111) !== (fs.statSync(copy).mode & 0o111)) {
        throw new Error(`executable mode differs: ${file}`);
      }
    }
    out.info(`ok      ${PAYLOAD_DIRECTORY} matches its authoring sources (${expected.length} files)`);
    return true;
  } catch (error) {
    out.error(`FAIL    ${PAYLOAD_DIRECTORY}: ${error.message}; run node tools/generate-plugin.mjs`);
    return false;
  }
}
