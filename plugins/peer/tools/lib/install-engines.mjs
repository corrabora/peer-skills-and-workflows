// Engine descriptors and host detection for the linked checkout installer.
// Detection runs behind injectable command, filesystem and owned-link seams so
// offline tests stay deterministic independently of what exists on the host.

import fs from 'node:fs';
import { isOwnedLink, ownedLinksForUnlink, PACKAGE_SKILLS } from './install.mjs';
import { canonical, pathFor, requireHome } from './paths.mjs';

export const HOOK_RECEIPT_NAME = '.peer-skills-and-workflows-successor-hooks.json';

function claudeConfigDir({ platform, env, home }) {
  const p = pathFor(platform);
  requireHome(home, p);
  return env.CLAUDE_CONFIG_DIR && p.isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : p.join(home, '.claude');
}

function codexConfigDir({ platform, env, home }, { strict = false } = {}) {
  const p = pathFor(platform);
  requireHome(home, p);
  if (strict && env.CODEX_HOME && !p.isAbsolute(env.CODEX_HOME)) {
    throw new Error('CODEX_HOME must be absolute to install user hooks independently of the working directory');
  }
  return env.CODEX_HOME && p.isAbsolute(env.CODEX_HOME) ? env.CODEX_HOME : p.join(home, '.codex');
}

function agentsSkillDir({ platform, home }) {
  const p = pathFor(platform);
  requireHome(home, p);
  return p.join(home, '.agents', 'skills');
}

function antigravityConfigDir({ platform, home }) {
  const p = pathFor(platform);
  requireHome(home, p);
  return p.join(home, '.gemini', 'config');
}

/** Supported linked-installer engine descriptors in canonical reporting order. */
export const INSTALL_ENGINES = Object.freeze([
  Object.freeze({
    id: 'codex',
    cli: 'codex',
    hasSupportHooks: true,
    sharedSkillScope: true,
    skillDir: agentsSkillDir,
    configDirs: (host) => [codexConfigDir(host)],
    hookScope: (host, options) => {
      const dir = codexConfigDir(host, options);
      const p = pathFor(host.platform);
      return {
        engine: 'codex',
        file: p.join(dir, 'hooks.json'),
        receiptFile: p.join(dir, HOOK_RECEIPT_NAME),
      };
    },
    unsupportedHookNote: null,
  }),
  Object.freeze({
    id: 'claude',
    cli: 'claude',
    hasSupportHooks: true,
    sharedSkillScope: false,
    skillDir: (host) => pathFor(host.platform).join(claudeConfigDir(host), 'skills'),
    configDirs: (host) => [claudeConfigDir(host)],
    hookScope: (host) => {
      const dir = claudeConfigDir(host);
      const p = pathFor(host.platform);
      return {
        engine: 'claude',
        file: p.join(dir, 'settings.json'),
        receiptFile: p.join(dir, HOOK_RECEIPT_NAME),
      };
    },
    unsupportedHookNote: null,
  }),
  Object.freeze({
    id: 'antigravity',
    cli: 'agy',
    hasSupportHooks: true,
    sharedSkillScope: true,
    skillDir: agentsSkillDir,
    configDirs: ({ platform, home }) => {
      const p = pathFor(platform);
      requireHome(home, p);
      return [antigravityConfigDir({ platform, home }), p.join(home, '.gemini', 'antigravity-cli')];
    },
    hookScope: (host) => {
      const dir = antigravityConfigDir(host);
      const p = pathFor(host.platform);
      return {
        engine: 'antigravity',
        file: p.join(dir, 'hooks.json'),
        receiptFile: p.join(dir, HOOK_RECEIPT_NAME),
      };
    },
    unsupportedHookNote: null,
  }),
]);

export const INSTALL_ENGINE_IDS = Object.freeze(INSTALL_ENGINES.map((engine) => engine.id));
export const DEFAULT_HOOK_ENGINE_IDS = Object.freeze(
  INSTALL_ENGINES.filter((engine) => engine.hasSupportHooks).map((engine) => engine.id),
);

function descriptorMap(descriptors) {
  return new Map(descriptors.map((engine) => [engine.id, engine]));
}

/** Resolve user hook settings and ownership receipt paths from engine descriptors. */
export function supportHookScopes(host, engines = DEFAULT_HOOK_ENGINE_IDS, descriptors = INSTALL_ENGINES) {
  requireHome(host.home, pathFor(host.platform));
  const selected = new Set(engines);
  const scopes = [];
  for (const descriptor of descriptors) {
    if (!selected.has(descriptor.id) || !descriptor.hasSupportHooks || typeof descriptor.hookScope !== 'function') {
      continue;
    }
    scopes.push(descriptor.hookScope(host, { strict: true }));
  }
  return scopes;
}

/** Notices for selected engines whose descriptors do not manage successor support hooks. */
export function unsupportedHookNotes(engines, descriptors = INSTALL_ENGINES) {
  const selected = new Set(engines);
  const notes = [];
  for (const descriptor of descriptors) {
    if (!selected.has(descriptor.id) || descriptor.hasSupportHooks) continue;
    notes.push(
      descriptor.unsupportedHookNote ??
        `hooks note ${descriptor.id}: successor support hooks are not managed for ${descriptor.id} yet`,
    );
  }
  return notes;
}

/** True when `command` resolves to an executable file on `host.env.PATH`. */
export function commandOnPath(command, host, fsOps = fs) {
  const p = pathFor(host.platform);
  const rawPath = host.platform === 'win32' ? (host.env.PATH ?? host.env.Path ?? '') : (host.env.PATH ?? '');
  if (!rawPath) return false;
  const directories = rawPath.split(p.delimiter).filter(Boolean);
  const extensions =
    host.platform === 'win32'
      ? (host.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
          .split(';')
          .map((ext) => ext.trim())
          .filter(Boolean)
      : [''];
  for (const dir of directories) {
    for (const ext of extensions) {
      const candidate = p.join(dir, `${command}${ext}`);
      try {
        const stat = fsOps.statSync(candidate);
        if (!stat.isFile()) continue;
        if (host.platform === 'win32') return true;
        fsOps.accessSync(candidate, fs.constants.X_OK);
        return true;
      } catch {
        continue;
      }
    }
  }
  return false;
}

function isDirectory(target, fsOps = fs) {
  try {
    return fsOps.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isRegularFile(target, fsOps = fs) {
  try {
    return fsOps.statSync(target).isFile();
  } catch {
    return false;
  }
}

function hasOwnedSkillLinks(dir, sourceRoot, platform, hasOwnedLink = isOwnedLink) {
  if (!sourceRoot) return false;
  const p = pathFor(platform);
  for (const skill of PACKAGE_SKILLS) {
    if (hasOwnedLink(p.join(dir, skill), p.join(sourceRoot, 'skills', skill), platform)) return true;
  }
  return false;
}

/** Deduplicate personal skill directories while preserving canonical engine order. */
export function deduplicateSkillScopes(engineIds, host, descriptors = INSTALL_ENGINES) {
  const byId = descriptorMap(descriptors);
  const byDir = new Map();
  for (const id of engineIds) {
    const descriptor = byId.get(id);
    if (!descriptor) continue;
    const dir = descriptor.skillDir(host);
    const existing = byDir.get(dir);
    if (existing) existing.engines.push(id);
    else byDir.set(dir, { engine: id, engines: [id], dir });
  }
  return [...byDir.values()];
}

/**
 * Detect installed engines on `host` from CLI availability, config directories,
 * existing hook ownership receipts and existing checkout-owned skill links.
 * Orphaned shared `~/.agents/skills` links are included only when requested
 * (`includeOrphanShared`, used by `check` and `unlink` — never `link`).
 */
export function detectEngines({
  host,
  sourceRoot = null,
  hasCommand = commandOnPath,
  fsOps = fs,
  hasOwnedLink = isOwnedLink,
  includeOrphanShared = false,
  descriptors = INSTALL_ENGINES,
}) {
  const byId = descriptorMap(descriptors);
  const detected = [];
  const skipped = [];
  for (const engine of descriptors) {
    const reasons = [];
    if (hasCommand(engine.cli, host, fsOps)) reasons.push(`cli '${engine.cli}' on PATH`);
    if (engine.configDirs(host).some((dir) => isDirectory(dir, fsOps))) reasons.push('config directory');
    if (engine.hasSupportHooks && typeof engine.hookScope === 'function') {
      const hook = engine.hookScope(host, { strict: false });
      if (hook?.receiptFile && isRegularFile(hook.receiptFile, fsOps)) {
        reasons.push('existing ownership receipt');
      }
    }
    if (
      !engine.sharedSkillScope &&
      hasOwnedSkillLinks(engine.skillDir(host), sourceRoot, host.platform, hasOwnedLink)
    ) {
      reasons.push('existing skill links');
    }
    if (reasons.length > 0) detected.push({ id: engine.id, reasons });
    else skipped.push({ id: engine.id, reason: 'not detected' });
  }

  const engineIds = detected.map((entry) => entry.id);
  const skillScopes = deduplicateSkillScopes(engineIds, host, descriptors);

  // Preserve check/unlink continuity when checkout-owned links remain in the
  // shared ~/.agents/skills scope after Codex/Antigravity CLIs are removed,
  // without inventing Codex hook management or supplying a scope to `link`.
  const sharedPresent = engineIds.some((id) => byId.get(id)?.sharedSkillScope);
  let orphanedSharedLinks = false;
  if (includeOrphanShared && !sharedPresent) {
    const sharedDir = agentsSkillDir(host);
    if (hasOwnedSkillLinks(sharedDir, sourceRoot, host.platform, hasOwnedLink)) {
      orphanedSharedLinks = true;
      skillScopes.unshift({ engine: 'shared', engines: [], dir: sharedDir, reasons: ['existing skill links'] });
    }
  }

  const hookEngines = engineIds.filter((id) => byId.get(id)?.hasSupportHooks);
  return {
    mode: 'auto',
    engines: detected,
    skipped,
    skillScopes,
    hookEngines,
    orphanedSharedLinks,
  };
}

/**
 * Resolve explicit `--engine` selections or auto-detect engines when omitted.
 * Duplicate explicit engine names deduplicate into canonical order.
 */
export function resolveEngines({
  requested = [],
  host,
  sourceRoot = null,
  hasCommand = commandOnPath,
  fsOps = fs,
  hasOwnedLink = isOwnedLink,
  includeOrphanShared = false,
  descriptors = INSTALL_ENGINES,
}) {
  if (requested.length === 0) {
    return detectEngines({ host, sourceRoot, hasCommand, fsOps, hasOwnedLink, includeOrphanShared, descriptors });
  }
  const byId = descriptorMap(descriptors);
  const ids = descriptors.map((engine) => engine.id);
  const chosen = new Set();
  for (const raw of requested) {
    if (raw === 'all') {
      for (const id of ids) chosen.add(id);
      continue;
    }
    if (!byId.has(raw)) {
      throw new Error(`unknown engine '${raw}'; supported: ${[...ids, 'all'].join(', ')}`);
    }
    chosen.add(raw);
  }
  const ordered = ids.filter((id) => chosen.has(id));
  const engines = ordered.map((id) => ({ id, reasons: ['explicit --engine'] }));
  const skipped = ids.filter((id) => !chosen.has(id)).map((id) => ({ id, reason: 'not selected' }));
  const skillScopes = deduplicateSkillScopes(ordered, host, descriptors);
  const hookEngines = ordered.filter((id) => byId.get(id)?.hasSupportHooks);
  return {
    mode: 'explicit',
    engines,
    skipped,
    skillScopes,
    hookEngines,
    orphanedSharedLinks: false,
  };
}

function lookupDirectoryIdentity(resolvedDir, cache, canonicalPath) {
  if (cache.has(resolvedDir)) return cache.get(resolvedDir);
  let entry;
  try {
    const real = canonicalPath(resolvedDir);
    // Confirmed absent (ENOENT/ENOTDIR -> null) keeps its resolved spelling.
    entry = { ok: true, id: real ?? resolvedDir };
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      entry = { ok: true, id: resolvedDir };
    } else {
      entry = { ok: false, path: resolvedDir, code: error?.code ?? error?.message ?? 'UNKNOWN' };
    }
  }
  cache.set(resolvedDir, entry);
  return entry;
}

function compareDirectories(targetDir, peerDir, cache, canonicalPath) {
  if (targetDir === peerDir) return { status: 'match' };
  const targetId = lookupDirectoryIdentity(targetDir, cache, canonicalPath);
  if (!targetId.ok) return { status: 'indeterminate', path: targetId.path, code: targetId.code };
  const peerId = lookupDirectoryIdentity(peerDir, cache, canonicalPath);
  if (!peerId.ok) return { status: 'indeterminate', path: peerId.path, code: peerId.code };
  return targetId.id === peerId.id ? { status: 'match' } : { status: 'distinct' };
}

/**
 * Read-only preflight conflict decision for `unlink`: checks owned removals
 * first and returns immediately when nothing owned would be removed. Otherwise
 * matches equal resolved strings directly and compares unequal spellings via
 * native `canonical()` directory identity against every detected unselected
 * supported engine. Confirmed absent directories (`ENOENT`/`ENOTDIR`) keep
 * their resolved spelling; any other lookup failure yields an indeterminate
 * conflict entry `{ dir, peerIds, indeterminate: { path, code } }`.
 */
export function sharedUnlinkConflicts({
  selectedIds,
  scopes,
  sets,
  host,
  sourceRoot,
  hasCommand = commandOnPath,
  fsOps = fs,
  hasOwnedLink = isOwnedLink,
  canonicalPath = canonical,
  descriptors = INSTALL_ENGINES,
}) {
  const wouldRemove = ownedLinksForUnlink({
    sourceRoot,
    scopes,
    sets,
    platform: host.platform,
    hasOwnedLink,
  });
  if (wouldRemove.length === 0) return [];

  const p = pathFor(host.platform);
  const removalDirs = [...new Set(wouldRemove.map((entry) => p.resolve(entry.dir)))];
  const byId = descriptorMap(descriptors);
  const selectedSet = new Set(selectedIds);
  const detected = detectEngines({
    host,
    sourceRoot,
    hasCommand,
    fsOps,
    hasOwnedLink,
    includeOrphanShared: false,
    descriptors,
  }).engines.map((entry) => entry.id);

  const candidatePeers = detected
    .filter((id) => !selectedSet.has(id))
    .map((id) => byId.get(id))
    .filter(Boolean);
  if (candidatePeers.length === 0) return [];

  const canonicalCache = new Map();
  const knownByDir = new Map();
  const indeterminateByKey = new Map();

  for (const removalDir of removalDirs) {
    for (const peer of candidatePeers) {
      const peerDir = p.resolve(peer.skillDir(host));
      const relation = compareDirectories(removalDir, peerDir, canonicalCache, canonicalPath);
      if (relation.status === 'match') {
        const list = knownByDir.get(removalDir) ?? [];
        list.push(peer.id);
        knownByDir.set(removalDir, list);
      } else if (relation.status === 'indeterminate') {
        const key = `${removalDir}\0${relation.path}\0${relation.code}`;
        const existing = indeterminateByKey.get(key);
        if (existing) {
          existing.peerIds.push(peer.id);
        } else {
          indeterminateByKey.set(key, {
            dir: removalDir,
            peerIds: [peer.id],
            indeterminate: { path: relation.path, code: relation.code },
          });
        }
      }
    }
  }

  return [...[...knownByDir.entries()].map(([dir, peerIds]) => ({ dir, peerIds })), ...indeterminateByKey.values()];
}
