// Engine detection, explicit --engine overrides, shared ~/.agents/skills
// deduplication, hook scoping and zero-engine refusal for tools/install.mjs.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  commandOnPath,
  deduplicateSkillScopes,
  detectEngines,
  HOOK_RECEIPT_NAME,
  INSTALL_ENGINES,
  resolveEngines,
  sharedUnlinkConflicts,
  supportHookScopes,
} from '../lib/install-engines.mjs';
import { runInstall } from '../install.mjs';
import * as pathsModule from '../lib/paths.mjs';
import { PACKAGE_SKILLS } from '../lib/install.mjs';

const root = fs.realpathSync.native(path.resolve(fileURLToPath(new URL('../../', import.meta.url))));
const installer = path.join(root, 'tools', 'install.mjs');
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aw engines é-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function runCli(home, args, envOverrides = {}) {
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    PATH: '',
    Path: '',
    CODEX_HOME: '',
    CLAUDE_CONFIG_DIR: '',
    ...envOverrides,
  };
  return spawnSync(process.execPath, [installer, ...args], { env, encoding: 'utf8' });
}

test('detectEngines recognizes CLI on PATH, config directories, ownership receipts and existing links', () => {
  const home = path.join(scratch, 'detect-signals');
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', HOOK_RECEIPT_NAME), '{}');
  const host = { platform: process.platform, env: {}, home };

  const detected = detectEngines({
    host,
    sourceRoot: root,
    hasCommand: (cmd) => cmd === 'claude',
  });

  assert.deepEqual(
    detected.engines.map((entry) => [entry.id, entry.reasons]),
    [
      ['codex', ['config directory', 'existing ownership receipt']],
      ['claude', ["cli 'claude' on PATH"]],
      ['antigravity', ['config directory']],
    ],
  );
  assert.deepEqual(detected.skipped, []);
  // Codex and Antigravity share ~/.agents/skills and deduplicate to one scope.
  assert.equal(detected.skillScopes.length, 2);
  assert.deepEqual(detected.skillScopes[0].engines, ['codex', 'antigravity']);
  assert.deepEqual(detected.skillScopes[1].engines, ['claude']);
  assert.deepEqual(detected.hookEngines, ['codex', 'claude', 'antigravity']);
});

test('detectEngines simulates Windows Path/PATHEXT lookup and deduplicates shared scopes across platforms', () => {
  const fakeFiles = new Set(['c:\\tools\\agy.cmd', 'c:\\tools\\claude.exe']);
  const fakeFs = {
    statSync(target) {
      if (fakeFiles.has(target.toLowerCase())) return { isFile: () => true, isDirectory: () => false };
      const err = new Error('ENOENT');
      err.code = 'ENOENT';
      throw err;
    },
    accessSync() {},
  };
  const winHost = {
    platform: 'win32',
    env: { Path: 'C:\\Tools', PATHEXT: '.EXE;.CMD' },
    // external-ref: synthetic home path exercising cross-platform Windows path rules
    home: 'C:\\Users\\a',
  };
  assert.equal(commandOnPath('agy', winHost, fakeFs), true);
  assert.equal(commandOnPath('claude', winHost, fakeFs), true);
  assert.equal(commandOnPath('codex', winHost, fakeFs), false);

  const scopes = deduplicateSkillScopes(['codex', 'antigravity', 'claude'], winHost);
  assert.deepEqual(
    scopes.map((s) => [s.dir, s.engines]),
    [
      // external-ref: synthetic home path exercising cross-platform Windows path rules
      ['C:\\Users\\a\\.agents\\skills', ['codex', 'antigravity']],
      // external-ref: synthetic home path exercising cross-platform Windows path rules
      ['C:\\Users\\a\\.claude\\skills', ['claude']],
    ],
  );

  // Descriptor scopes honor an absolute CLAUDE_CONFIG_DIR and paths.mjs no longer exports a duplicate skillScopes helper.
  const customClaudeScopes = deduplicateSkillScopes(['codex', 'claude'], {
    platform: 'linux',
    env: { CLAUDE_CONFIG_DIR: '/cfg/claude' },
    // external-ref: synthetic Linux home path exercising custom CLAUDE_CONFIG_DIR rules
    home: '/home/a',
  });
  assert.deepEqual(
    customClaudeScopes.map((s) => [s.dir, s.engines]),
    [
      // external-ref: synthetic Linux home path exercising custom CLAUDE_CONFIG_DIR rules
      ['/home/a/.agents/skills', ['codex']],
      ['/cfg/claude/skills', ['claude']],
    ],
  );
  assert.equal('skillScopes' in pathsModule, false, 'unused paths.skillScopes helper is removed');
});

test('resolveEngines deduplicates explicit --engine names, expands all, and refuses unknown engines', () => {
  // external-ref: synthetic Linux home path for cross-platform engine-resolution test
  const host = { platform: 'linux', env: {}, home: '/home/tester' };
  const deduped = resolveEngines({ requested: ['claude', 'claude', 'antigravity'], host });
  assert.deepEqual(
    deduped.engines.map((e) => e.id),
    ['claude', 'antigravity'],
  );
  assert.deepEqual(
    deduped.skipped.map((e) => e.id),
    ['codex'],
  );

  const all = resolveEngines({ requested: ['all', 'codex'], host });
  assert.deepEqual(
    all.engines.map((e) => e.id),
    ['codex', 'claude', 'antigravity'],
  );
  assert.equal(all.skillScopes.length, 2, 'all deduplicates shared ~/.agents/skills');

  assert.throws(() => resolveEngines({ requested: ['gemini'], host }), /unknown engine 'gemini'/);
});

test('built-in engine descriptors are deeply frozen while replacement descriptor lists resolve cleanly', () => {
  assert.equal(Object.isFrozen(INSTALL_ENGINES), true);
  for (const descriptor of INSTALL_ENGINES) {
    assert.equal(Object.isFrozen(descriptor), true, `descriptor '${descriptor.id}' must be frozen`);
  }
  assert.throws(() => {
    INSTALL_ENGINES[0].hasSupportHooks = false;
  }, TypeError);

  // external-ref: synthetic Linux home path for frozen-descriptor immutability check
  const host = { platform: 'linux', env: {}, home: '/home/tester' };
  assert.deepEqual(
    supportHookScopes(host).map((scope) => scope.engine),
    ['codex', 'claude', 'antigravity'],
  );

  const customDescriptors = [
    Object.freeze({
      id: 'custom',
      cli: 'custom',
      hasSupportHooks: true,
      sharedSkillScope: false,
      skillDir: ({ home }) => path.posix.join(home, '.custom', 'skills'),
      configDirs: ({ home }) => [path.posix.join(home, '.custom')],
      hookScope: ({ home }) => ({
        engine: 'custom',
        file: path.posix.join(home, '.custom', 'hooks.json'),
        receiptFile: path.posix.join(home, '.custom', 'receipt.json'),
      }),
      unsupportedHookNote: null,
    }),
  ];
  const resolved = resolveEngines({ requested: ['custom'], host, descriptors: customDescriptors });
  assert.deepEqual(
    resolved.engines.map((entry) => entry.id),
    ['custom'],
  );
  assert.deepEqual(supportHookScopes(host, ['custom'], customDescriptors), [
    {
      engine: 'custom',
      // external-ref: synthetic Linux home path for replacement descriptor check
      file: '/home/tester/.custom/hooks.json',
      // external-ref: synthetic Linux home path for replacement descriptor check
      receiptFile: '/home/tester/.custom/receipt.json',
    },
  ]);
});

test('detectEngines requires directories for config paths and regular files for receipts via injected stat', (t) => {
  // external-ref: synthetic Linux home path for cross-platform stat entry-kind test
  const host = { platform: 'linux', env: {}, home: '/home/tester' };
  const entries = new Map([
    // Wrong kinds: file where config dir expected, directory where receipt file expected.
    // external-ref: synthetic Linux path for entry-kind detection test
    ['/home/tester/.claude', 'file'],
    // external-ref: synthetic Linux path for entry-kind detection test
    ['/home/tester/.gemini/config', 'file'],
    // external-ref: synthetic Linux path for entry-kind detection test
    ['/home/tester/.codex', 'dir'],
    // external-ref: synthetic Linux path for entry-kind detection test
    [`/home/tester/.codex/${HOOK_RECEIPT_NAME}`, 'dir'],
  ]);
  const fakeFs = {
    statSync(target) {
      const kind = entries.get(target);
      if (!kind) {
        const err = new Error('ENOENT');
        err.code = 'ENOENT';
        throw err;
      }
      return { isDirectory: () => kind === 'dir', isFile: () => kind === 'file' };
    },
  };

  const detected = detectEngines({
    host,
    sourceRoot: '/repo',
    hasCommand: () => false,
    fsOps: fakeFs,
    hasOwnedLink: () => false,
  });
  assert.deepEqual(detected.engines, [{ id: 'codex', reasons: ['config directory'] }]);
  assert.deepEqual(
    detected.skipped.map((entry) => entry.id),
    ['claude', 'antigravity'],
  );

  // Real filesystem symlink-to-valid-target semantics stay preserved via statSync.
  const home = path.join(scratch, 'symlink-targets');
  const realCodex = path.join(scratch, 'real-codex-dir');
  const realReceipt = path.join(scratch, 'real-receipt.json');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(realCodex, { recursive: true });
  fs.writeFileSync(realReceipt, '{}');
  let symlinksAllowed = true;
  try {
    fs.symlinkSync(realCodex, path.join(home, '.codex'), 'junction');
    fs.symlinkSync(realReceipt, path.join(realCodex, HOOK_RECEIPT_NAME));
  } catch (error) {
    if (error.code === 'EPERM') {
      symlinksAllowed = false;
      t.diagnostic(`symlinks unavailable: ${error.message}`);
    } else throw error;
  }
  if (symlinksAllowed) {
    const realDetected = detectEngines({
      host: { platform: process.platform, env: {}, home },
      sourceRoot: root,
      hasCommand: () => false,
      hasOwnedLink: () => false,
    });
    assert.deepEqual(realDetected.engines, [
      { id: 'codex', reasons: ['config directory', 'existing ownership receipt'] },
    ]);
  }
});

test('owned-link detection is injectable for Claude and shared-scope positive, foreign and absent branches', () => {
  // external-ref: synthetic Linux home path for owned-link seam test
  const host = { platform: 'linux', env: {}, home: '/home/tester' };
  const absentFs = {
    statSync() {
      const err = new Error('ENOENT');
      err.code = 'ENOENT';
      throw err;
    },
  };

  // Claude positive ownership.
  const claudeOwned = detectEngines({
    host,
    sourceRoot: '/repo',
    hasCommand: () => false,
    fsOps: absentFs,
    hasOwnedLink: (linkPath, targetPath) =>
      // external-ref: synthetic Linux path for owned-link seam test
      linkPath === '/home/tester/.claude/skills/peer-review' && targetPath === '/repo/skills/peer-review',
  });
  assert.deepEqual(claudeOwned.engines, [{ id: 'claude', reasons: ['existing skill links'] }]);

  // Claude foreign or absent ownership (predicate returns false).
  const claudeForeign = detectEngines({
    host,
    sourceRoot: '/repo',
    hasCommand: () => false,
    fsOps: absentFs,
    hasOwnedLink: (linkPath, targetPath) => targetPath.startsWith('/other-checkout/') && linkPath.includes('.claude'),
  });
  assert.deepEqual(claudeForeign.engines, []);

  // Shared-scope positive ownership (when includeOrphanShared is true).
  const sharedOwned = resolveEngines({
    requested: [],
    host,
    sourceRoot: '/repo',
    hasCommand: () => false,
    fsOps: absentFs,
    includeOrphanShared: true,
    hasOwnedLink: (linkPath, targetPath) =>
      // external-ref: synthetic Linux path for owned-link seam test
      linkPath === '/home/tester/.agents/skills/peer-review' && targetPath === '/repo/skills/peer-review',
  });
  assert.equal(sharedOwned.orphanedSharedLinks, true);
  assert.deepEqual(sharedOwned.engines, []);
  assert.deepEqual(sharedOwned.hookEngines, []);
  assert.equal(sharedOwned.skillScopes.length, 1);
  // external-ref: synthetic Linux path for owned-link seam test
  assert.equal(sharedOwned.skillScopes[0].dir, '/home/tester/.agents/skills');

  // Shared-scope foreign/absent ownership yields no orphan scope.
  const sharedForeign = resolveEngines({
    requested: [],
    host,
    sourceRoot: '/repo',
    hasCommand: () => false,
    fsOps: absentFs,
    includeOrphanShared: true,
    hasOwnedLink: () => false,
  });
  assert.equal(sharedForeign.orphanedSharedLinks, false);
  assert.deepEqual(sharedForeign.skillScopes, []);

  // sharedUnlinkConflicts owns the read-only conflict decision for single- and mixed-engine selections.
  const sharedDir = '/home/tester/.agents/skills'; // external-ref: synthetic Linux path for conflict decision test
  // external-ref: synthetic Linux path for CLAUDE_CONFIG_DIR shared-conflict test
  const overrideHost = { ...host, env: { CLAUDE_CONFIG_DIR: '/home/tester/.agents' } };

  // With commands, config and receipt signals absent, sharedUnlinkConflicts forwards injected hasOwnedLink
  // to peer detection and identifies Claude from its owned-link signal on the overlapping shared directory.
  let ownedLinkCalls = 0;
  const detectedByOwnedLink = sharedUnlinkConflicts({
    selectedIds: ['antigravity'],
    scopes: deduplicateSkillScopes(['antigravity'], overrideHost),
    sets: ['workflow'],
    host: overrideHost,
    sourceRoot: '/repo',
    hasCommand: () => false,
    fsOps: absentFs,
    hasOwnedLink: (dest) => {
      ownedLinkCalls += 1;
      return dest === `${sharedDir}/plan-reviewer`;
    },
  });
  assert.deepEqual(detectedByOwnedLink, [{ dir: sharedDir, peerIds: ['claude'] }]);
  assert.ok(ownedLinkCalls > 9, 'sharedUnlinkConflicts forwards injected hasOwnedLink to peer detection');

  const mixedScopes = deduplicateSkillScopes(['codex', 'claude'], host);
  const conflictWithOwned = sharedUnlinkConflicts({
    selectedIds: ['codex', 'claude'],
    scopes: mixedScopes,
    sets: ['writing'],
    host,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    hasOwnedLink: (dest) => dest === `${sharedDir}/write-for-humans`,
  });
  assert.deepEqual(conflictWithOwned, [{ dir: sharedDir, peerIds: ['antigravity'] }]);

  const conflictNoOwned = sharedUnlinkConflicts({
    selectedIds: ['codex', 'claude'],
    scopes: mixedScopes,
    sets: ['writing'],
    host,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    hasOwnedLink: () => false,
  });
  assert.deepEqual(conflictNoOwned, []);

  // Claude redirected via CLAUDE_CONFIG_DIR onto ~/.agents collides with detected sharing peers.
  const overrideScopes = deduplicateSkillScopes(['claude'], overrideHost);
  const overrideConflict = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: overrideScopes,
    sets: ['workflow'],
    host: overrideHost,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    hasOwnedLink: (dest) => dest === `${sharedDir}/plan-reviewer`,
  });
  assert.deepEqual(overrideConflict, [{ dir: sharedDir, peerIds: ['antigravity'] }]);

  const overrideNoOwned = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: overrideScopes,
    sets: ['workflow'],
    host: overrideHost,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    hasOwnedLink: () => false,
  });
  assert.deepEqual(overrideNoOwned, []);

  // Unequal spellings compare via injected canonicalPath: aliases match, confirmed absence stays distinct,
  // unexpected lookup errors return an indeterminate conflict only when owned removals exist.
  // external-ref: synthetic Linux path for alias identity seam test
  const aliasHost = { ...host, env: { CLAUDE_CONFIG_DIR: '/home/tester/agents-alias' } };
  const aliasScopes = deduplicateSkillScopes(['claude'], aliasHost);
  // external-ref: synthetic Linux path for alias identity seam test
  const aliasDir = '/home/tester/agents-alias/skills';
  const aliasConflict = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: aliasScopes,
    sets: ['workflow'],
    host: aliasHost,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    hasOwnedLink: (dest) => dest === `${aliasDir}/plan-reviewer`,
    canonicalPath: (target) => (target === aliasDir || target === sharedDir ? sharedDir : null),
  });
  assert.deepEqual(aliasConflict, [{ dir: aliasDir, peerIds: ['antigravity'] }]);

  // Confirmed absence (ENOENT -> null or ENOTDIR error) keeps resolved spelling and does not falsely match.
  const absentConflict = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: deduplicateSkillScopes(['claude'], host),
    sets: ['workflow'],
    host,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    // external-ref: synthetic Linux path for confirmed-absence seam test
    hasOwnedLink: (dest) => dest === '/home/tester/.claude/skills/plan-reviewer',
    canonicalPath: (target) => {
      if (target === sharedDir) return null;
      return target;
    },
  });
  assert.deepEqual(absentConflict, []);

  const enotdirConflict = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: deduplicateSkillScopes(['claude'], host),
    sets: ['workflow'],
    host,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    // external-ref: synthetic Linux path for ENOTDIR confirmed-absence seam test
    hasOwnedLink: (dest) => dest === '/home/tester/.claude/skills/plan-reviewer',
    canonicalPath: (target) => {
      if (target === sharedDir) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
      return target;
    },
  });
  assert.deepEqual(enotdirConflict, []);

  // Unexpected lookup error (EACCES) refuses when owned removals exist, and is never called when none exist.
  let canonicalCalls = 0;
  const eaccesWithOwned = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: deduplicateSkillScopes(['claude'], host),
    sets: ['workflow'],
    host,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    // external-ref: synthetic Linux path for lookup-error seam test
    hasOwnedLink: (dest) => dest === '/home/tester/.claude/skills/plan-reviewer',
    canonicalPath: (target) => {
      canonicalCalls += 1;
      if (target === sharedDir) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return target;
    },
  });
  assert.equal(canonicalCalls > 0, true);
  assert.deepEqual(eaccesWithOwned, [
    {
      // external-ref: synthetic Linux path for lookup-error seam test
      dir: '/home/tester/.claude/skills',
      peerIds: ['antigravity'],
      indeterminate: { path: sharedDir, code: 'EACCES' },
    },
  ]);

  let zeroOwnedCanonicalCalls = 0;
  const eaccesNoOwned = sharedUnlinkConflicts({
    selectedIds: ['claude'],
    scopes: deduplicateSkillScopes(['claude'], host),
    sets: ['workflow'],
    host,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'agy',
    fsOps: absentFs,
    hasOwnedLink: () => false,
    canonicalPath: () => {
      zeroOwnedCanonicalCalls += 1;
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    },
  });
  assert.deepEqual(eaccesNoOwned, []);
  assert.equal(zeroOwnedCanonicalCalls, 0, 'zero owned removals must skip directory identity lookups');

  // Detected unselected Claude overlapping ~/.agents/skills (exact or alias) is protected on Antigravity/Codex unlinks.
  const reverseAntigravity = sharedUnlinkConflicts({
    selectedIds: ['antigravity'],
    scopes: deduplicateSkillScopes(['antigravity'], aliasHost),
    sets: ['writing'],
    host: aliasHost,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'claude',
    fsOps: absentFs,
    hasOwnedLink: (dest) => dest === `${sharedDir}/write-for-humans`,
    canonicalPath: (target) => (target === aliasDir || target === sharedDir ? sharedDir : null),
  });
  assert.deepEqual(reverseAntigravity, [{ dir: sharedDir, peerIds: ['claude'] }]);

  const reverseCodex = sharedUnlinkConflicts({
    selectedIds: ['codex'],
    scopes: deduplicateSkillScopes(['codex'], overrideHost),
    sets: ['workflow'],
    host: overrideHost,
    sourceRoot: '/repo',
    hasCommand: (cmd) => cmd === 'claude',
    fsOps: absentFs,
    hasOwnedLink: (dest) => dest === `${sharedDir}/plan-reviewer`,
  });
  assert.deepEqual(reverseCodex, [{ dir: sharedDir, peerIds: ['claude'] }]);
});

test('CLI refuses with exit 1 when zero engines are detected and creates no files', () => {
  const home = path.join(scratch, 'zero-engines');
  fs.mkdirSync(home, { recursive: true });
  const result = runCli(home, ['link']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no supported engines detected/);
  assert.match(result.stderr, /skipped codex: not detected/);
  assert.match(result.stderr, /skipped claude: not detected/);
  assert.match(result.stderr, /skipped antigravity: not detected/);
  assert.match(result.stderr, /--engine/);
  assert.deepEqual(fs.readdirSync(home), [], 'no directories or files created on zero-engine refusal');
});

test('CLI --engine antigravity links ~/.agents/skills without touching Codex/Claude hooks or printing Codex instructions', () => {
  const home = path.join(scratch, 'agy-only');
  fs.mkdirSync(home, { recursive: true });
  // Relative CODEX_HOME must not block an explicit --engine antigravity run.
  const linked = runCli(home, ['link', '--engine', 'antigravity'], { CODEX_HOME: 'relative/codex' });
  assert.equal(linked.status, 0, linked.stderr);
  assert.match(linked.stdout, /engines selected: antigravity \(explicit --engine\)/);
  assert.match(linked.stdout, /hooks installed .*\.gemini[/\\]config[/\\]hooks\.json/);
  assert.doesNotMatch(linked.stdout, /developer_instructions/);
  assert.equal(fs.existsSync(path.join(home, '.codex')), false, 'Codex dir untouched');
  assert.equal(fs.existsSync(path.join(home, '.claude')), false, 'Claude dir untouched');
  assert.equal(fs.readdirSync(path.join(home, '.agents', 'skills')).length, PACKAGE_SKILLS.length);

  // Supports --engine before <set> as well.
  const checked = runCli(home, ['check', '--engine', 'antigravity', 'workflow'], { CODEX_HOME: 'relative/codex' });
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /hooks ok .*\.gemini[/\\]config[/\\]hooks\.json/);

  // Orphaned shared ~/.agents/skills links must NOT supply a scope to `link`:
  // link refuses zero-engine hosts with no writes, while check/unlink retain reach without hooks.
  fs.rmSync(path.join(home, '.gemini'), { recursive: true });
  const orphanLink = runCli(home, ['link']);
  assert.equal(orphanLink.status, 1);
  assert.match(orphanLink.stderr, /no supported engines detected/);
  assert.equal(fs.existsSync(path.join(home, '.codex')), false);
  assert.equal(fs.existsSync(path.join(home, '.claude')), false);

  const orphanCheck = runCli(home, ['check']);
  assert.equal(orphanCheck.status, 0, orphanCheck.stderr);
  assert.match(orphanCheck.stdout, /shared ~\/\.agents\/skills \(existing skill links\)/);
  assert.equal(fs.existsSync(path.join(home, '.codex')), false);

  const unlinked = runCli(home, ['unlink']);
  assert.equal(unlinked.status, 0, unlinked.stderr);
  assert.deepEqual(fs.readdirSync(path.join(home, '.agents', 'skills')), []);
});

test('Claude-only link preserves Claude scope and ignores orphaned shared ~/.agents/skills links', () => {
  const home = path.join(scratch, 'claude-with-orphan');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const sharedDir = path.join(home, '.agents', 'skills');
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.symlinkSync(
    path.join(root, 'skills', 'write-for-humans'),
    path.join(sharedDir, 'write-for-humans'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );

  const linked = runCli(home, ['link', 'writing']);
  assert.equal(linked.status, 0, linked.stderr);
  assert.match(linked.stdout, /engines detected: claude \(config directory\)/);
  assert.equal(fs.readdirSync(path.join(home, '.claude', 'skills')).length, 7);
  assert.deepEqual(
    fs.readdirSync(sharedDir),
    ['write-for-humans'],
    'orphaned shared dir untouched by Claude-only link',
  );
  assert.equal(fs.existsSync(path.join(home, '.codex')), false);
});

test('unlink refuses before changing links or hook settings when an unselected detected sharing peer owns shared skills', () => {
  const home = path.join(scratch, 'shared-protect');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });

  // No-op unlink before any owned links exist proceeds without refusal.
  const noopBefore = runCli(home, ['unlink', 'writing', '--engine', 'antigravity']);
  assert.equal(noopBefore.status, 0, noopBefore.stderr);

  // Link all three detected engines (shared ~/.agents/skills + ~/.claude/skills + Codex & Claude hooks).
  const linked = runCli(home, ['link']);
  assert.equal(linked.status, 0, linked.stderr);
  assert.equal(fs.readdirSync(path.join(home, '.agents', 'skills')).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readdirSync(path.join(home, '.claude', 'skills')).length, PACKAGE_SKILLS.length);

  const codexHooksPath = path.join(home, '.codex', 'hooks.json');
  const codexReceiptPath = path.join(home, '.codex', HOOK_RECEIPT_NAME);
  const claudeSettingsPath = path.join(home, '.claude', 'settings.json');
  const claudeReceiptPath = path.join(home, '.claude', HOOK_RECEIPT_NAME);
  const codexHooksBefore = fs.readFileSync(codexHooksPath, 'utf8');
  const codexReceiptBefore = fs.readFileSync(codexReceiptPath, 'utf8');
  const claudeSettingsBefore = fs.readFileSync(claudeSettingsPath, 'utf8');
  const claudeReceiptBefore = fs.readFileSync(claudeReceiptPath, 'utf8');

  // 1. Codex-only unlink with Antigravity detected refuses before changing any links or hooks.
  const codexOnly = runCli(home, ['unlink', '--engine', 'codex']);
  assert.equal(codexOnly.status, 1);
  assert.match(codexOnly.stderr, /refusing unlink.*shared with detected engine\(s\) antigravity/);
  assert.equal(fs.readdirSync(path.join(home, '.agents', 'skills')).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(codexHooksPath, 'utf8'), codexHooksBefore);
  assert.equal(fs.readFileSync(codexReceiptPath, 'utf8'), codexReceiptBefore);

  // 2. Mixed Codex-plus-Claude unlink with Antigravity detected refuses before changing ANY links or hooks.
  const mixed = runCli(home, ['unlink', '--engine', 'codex', '--engine', 'claude']);
  assert.equal(mixed.status, 1);
  assert.match(mixed.stderr, /refusing unlink.*shared with detected engine\(s\) antigravity/);
  assert.equal(fs.readdirSync(path.join(home, '.agents', 'skills')).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readdirSync(path.join(home, '.claude', 'skills')).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(codexHooksPath, 'utf8'), codexHooksBefore);
  assert.equal(fs.readFileSync(codexReceiptPath, 'utf8'), codexReceiptBefore);
  assert.equal(fs.readFileSync(claudeSettingsPath, 'utf8'), claudeSettingsBefore);
  assert.equal(fs.readFileSync(claudeReceiptPath, 'utf8'), claudeReceiptBefore);

  // 3. Antigravity-only unlink with Codex detected refuses before changing links or hooks.
  const agyOnly = runCli(home, ['unlink', 'writing', '--engine', 'antigravity']);
  assert.equal(agyOnly.status, 1);
  assert.match(agyOnly.stderr, /refusing unlink.*shared with detected engine\(s\) codex/);
  assert.equal(fs.readdirSync(path.join(home, '.agents', 'skills')).length, PACKAGE_SKILLS.length);

  // 4. Claude-only unlink (no shared scope) succeeds without affecting ~/.agents/skills or Codex hooks.
  const claudeOnly = runCli(home, ['unlink', '--engine', 'claude']);
  assert.equal(claudeOnly.status, 0, claudeOnly.stderr);
  assert.deepEqual(fs.readdirSync(path.join(home, '.claude', 'skills')), []);
  assert.equal(fs.existsSync(claudeReceiptPath), false);
  assert.equal(fs.readdirSync(path.join(home, '.agents', 'skills')).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(codexHooksPath, 'utf8'), codexHooksBefore);

  // 5. Intentional unlink naming both sharing engines succeeds cleanly, and repeating is a no-op.
  const bothShared = runCli(home, ['unlink', '--engine', 'codex', '--engine', 'antigravity']);
  assert.equal(bothShared.status, 0, bothShared.stderr);
  assert.deepEqual(fs.readdirSync(path.join(home, '.agents', 'skills')), []);
  assert.equal(fs.existsSync(codexReceiptPath), false);

  const noopAfter = runCli(home, ['unlink', 'writing', '--engine', 'antigravity']);
  assert.equal(noopAfter.status, 0, noopAfter.stderr);
});

test('unlink refuses Claude-only removal when CLAUDE_CONFIG_DIR targets detected Antigravity shared skills', () => {
  const home = path.join(scratch, 'claude-override-protect');
  const agentsDir = path.join(home, '.agents');
  const sharedSkillsDir = path.join(agentsDir, 'skills');
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: agentsDir };

  // No-owned-removal control: before any owned links exist, unlink proceeds without refusal.
  const noopBefore = runCli(home, ['unlink', 'workflow', '--engine', 'claude'], env);
  assert.equal(noopBefore.status, 0, noopBefore.stderr);

  // Install workflow (and its writing dependency) + Claude hooks under the override directory.
  const linked = runCli(home, ['link', 'workflow', '--engine', 'claude'], env);
  assert.equal(linked.status, 0, linked.stderr);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, PACKAGE_SKILLS.length);
  assert.equal(fs.lstatSync(path.join(sharedSkillsDir, 'plan-reviewer')).isSymbolicLink(), true);

  const claudeSettingsPath = path.join(agentsDir, 'settings.json');
  const claudeReceiptPath = path.join(agentsDir, HOOK_RECEIPT_NAME);
  const settingsBefore = fs.readFileSync(claudeSettingsPath, 'utf8');
  const receiptBefore = fs.readFileSync(claudeReceiptPath, 'utf8');

  // 1. Set-scoped Claude-only unlink refuses with exit 1 before changing links, settings or receipt.
  const refusedWorkflow = runCli(home, ['unlink', 'workflow', '--engine', 'claude'], env);
  assert.equal(refusedWorkflow.status, 1);
  assert.match(refusedWorkflow.stderr, /refusing unlink.*shared with detected engine\(s\) antigravity/);
  assert.match(refusedWorkflow.stderr, /include antigravity with --engine/);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, PACKAGE_SKILLS.length);
  assert.equal(fs.lstatSync(path.join(sharedSkillsDir, 'plan-reviewer')).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(claudeSettingsPath, 'utf8'), settingsBefore);
  assert.equal(fs.readFileSync(claudeReceiptPath, 'utf8'), receiptBefore);

  // 2. Full-set Claude-only unlink also refuses before changing links, settings or receipt.
  const refusedAll = runCli(home, ['unlink', '--engine', 'claude'], env);
  assert.equal(refusedAll.status, 1);
  assert.match(refusedAll.stderr, /refusing unlink.*shared with detected engine\(s\) antigravity/);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(claudeSettingsPath, 'utf8'), settingsBefore);
  assert.equal(fs.readFileSync(claudeReceiptPath, 'utf8'), receiptBefore);

  // 3. Intentional shared removal naming both engines succeeds and cleans up workflow links and receipt.
  const intentionalWorkflow = runCli(
    home,
    ['unlink', 'workflow', '--engine', 'claude', '--engine', 'antigravity'],
    env,
  );
  assert.equal(intentionalWorkflow.status, 0, intentionalWorkflow.stderr);
  assert.equal(fs.existsSync(path.join(sharedSkillsDir, 'plan-reviewer')), false);
  assert.equal(fs.existsSync(claudeReceiptPath), false);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, 7, 'writing dependency links remain intact');

  const intentionalRemaining = runCli(home, ['unlink', '--engine', 'claude', '--engine', 'antigravity'], env);
  assert.equal(intentionalRemaining.status, 0, intentionalRemaining.stderr);
  assert.deepEqual(fs.readdirSync(sharedSkillsDir), []);
});

test('unlink detects symlink and case aliases of ~/.agents/skills and preserves confirmed-absence controls', (t) => {
  // 1. Symlink alias: CLAUDE_CONFIG_DIR -> symlink pointing at ~/.agents.
  const symHome = path.join(scratch, 'claude-symlink-alias');
  const symAgents = path.join(symHome, '.agents');
  const symAlias = path.join(symHome, 'agents-alias');
  fs.mkdirSync(path.join(symHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(symAgents, { recursive: true });
  let symlinksAllowed = true;
  try {
    fs.symlinkSync(symAgents, symAlias, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error.code === 'EPERM') {
      symlinksAllowed = false;
      t.diagnostic(`directory symlinks unavailable: ${error.message}`);
    } else throw error;
  }
  if (symlinksAllowed) {
    const symEnv = { CLAUDE_CONFIG_DIR: symAlias };
    const linked = runCli(symHome, ['link', 'workflow', '--engine', 'claude'], symEnv);
    assert.equal(linked.status, 0, linked.stderr);
    const sharedSkills = path.join(symAgents, 'skills');
    const settingsPath = path.join(symAgents, 'settings.json');
    const receiptPath = path.join(symAgents, HOOK_RECEIPT_NAME);
    const settingsBefore = fs.readFileSync(settingsPath, 'utf8');
    const receiptBefore = fs.readFileSync(receiptPath, 'utf8');
    assert.equal(fs.readdirSync(sharedSkills).length, PACKAGE_SKILLS.length);

    const refused = runCli(symHome, ['unlink', 'workflow', '--engine', 'claude'], symEnv);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /refusing unlink.*shared with detected engine\(s\) antigravity/);
    assert.equal(fs.readdirSync(sharedSkills).length, PACKAGE_SKILLS.length);
    assert.equal(fs.lstatSync(path.join(sharedSkills, 'plan-reviewer')).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), settingsBefore);
    assert.equal(fs.readFileSync(receiptPath, 'utf8'), receiptBefore);

    const intentional = runCli(
      symHome,
      ['unlink', 'workflow', '--engine', 'claude', '--engine', 'antigravity'],
      symEnv,
    );
    assert.equal(intentional.status, 0, intentional.stderr);
    assert.equal(fs.existsSync(path.join(sharedSkills, 'plan-reviewer')), false);
    assert.equal(fs.existsSync(receiptPath), false);
    assert.equal(fs.readdirSync(sharedSkills).length, 7);
  }

  // 2. Case-insensitive-volume alias: CLAUDE_CONFIG_DIR=$HOME/.AGENTS on macOS/Windows APFS/NTFS.
  const caseHome = path.join(scratch, 'claude-case-alias');
  const lowerAgents = path.join(caseHome, '.agents');
  const upperAgents = path.join(caseHome, '.AGENTS');
  fs.mkdirSync(path.join(caseHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(lowerAgents, { recursive: true });
  if (fs.existsSync(upperAgents)) {
    const caseEnv = { CLAUDE_CONFIG_DIR: upperAgents };
    const linked = runCli(caseHome, ['link', 'workflow', '--engine', 'claude'], caseEnv);
    assert.equal(linked.status, 0, linked.stderr);
    const sharedSkills = path.join(lowerAgents, 'skills');
    const settingsPath = path.join(lowerAgents, 'settings.json');
    const receiptPath = path.join(lowerAgents, HOOK_RECEIPT_NAME);
    const settingsBefore = fs.readFileSync(settingsPath, 'utf8');
    const receiptBefore = fs.readFileSync(receiptPath, 'utf8');
    assert.equal(fs.readdirSync(sharedSkills).length, PACKAGE_SKILLS.length);

    const refused = runCli(caseHome, ['unlink', 'workflow', '--engine', 'claude'], caseEnv);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /refusing unlink.*shared with detected engine\(s\) antigravity/);
    assert.equal(fs.readdirSync(sharedSkills).length, PACKAGE_SKILLS.length);
    assert.equal(fs.lstatSync(path.join(sharedSkills, 'plan-reviewer')).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), settingsBefore);
    assert.equal(fs.readFileSync(receiptPath, 'utf8'), receiptBefore);

    const intentional = runCli(
      caseHome,
      ['unlink', 'workflow', '--engine', 'claude', '--engine', 'antigravity'],
      caseEnv,
    );
    assert.equal(intentional.status, 0, intentional.stderr);
    assert.equal(fs.existsSync(path.join(sharedSkills, 'plan-reviewer')), false);
    assert.equal(fs.existsSync(receiptPath), false);
    assert.equal(fs.readdirSync(sharedSkills).length, 7);
  } else {
    t.diagnostic('volume is case-sensitive; skipping live OS case-alias probe');
  }

  // 3. Confirmed-absence controls (ENOENT and ENOTDIR on detected peer's ~/.agents/skills) still allow isolated Claude unlink.
  const enoentHome = path.join(scratch, 'claude-peer-enoent');
  fs.mkdirSync(path.join(enoentHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(enoentHome, '.claude'), { recursive: true });
  assert.equal(runCli(enoentHome, ['link', 'workflow', '--engine', 'claude']).status, 0);
  const enoentUnlink = runCli(enoentHome, ['unlink', 'workflow', '--engine', 'claude']);
  assert.equal(enoentUnlink.status, 0, enoentUnlink.stderr);
  assert.equal(fs.existsSync(path.join(enoentHome, '.claude', HOOK_RECEIPT_NAME)), false);

  const enotdirHome = path.join(scratch, 'claude-peer-enotdir');
  fs.mkdirSync(path.join(enotdirHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(enotdirHome, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(enotdirHome, '.agents'), 'not-a-directory');
  assert.equal(runCli(enotdirHome, ['link', 'workflow', '--engine', 'claude']).status, 0);
  const enotdirUnlink = runCli(enotdirHome, ['unlink', 'workflow', '--engine', 'claude']);
  assert.equal(enotdirUnlink.status, 0, enotdirUnlink.stderr);
  assert.equal(fs.existsSync(path.join(enotdirHome, '.claude', HOOK_RECEIPT_NAME)), false);
});

test('unlink refuses with diagnostics on unexpected directory-identity lookup errors only when owned links would be removed', () => {
  const home = path.join(scratch, 'lookup-error-control');
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const host = { platform: process.platform, env: {}, home };
  const makeOut = () => {
    const stdout = [];
    const stderr = [];
    return {
      stdout,
      stderr,
      info: (line) => stdout.push(line),
      error: (line) => stderr.push(line),
    };
  };

  // Without owned removals, an unexpected lookup error must not block unlink or invoke canonicalPath.
  let preLinkCalls = 0;
  const noOwnedOut = makeOut();
  const noOwnedStatus = runInstall(['unlink', 'workflow', '--engine', 'claude'], {
    host,
    sourceRoot: root,
    out: noOwnedOut,
    hasCommand: () => false,
    canonicalPath: () => {
      preLinkCalls += 1;
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    },
  });
  assert.equal(noOwnedStatus, 0, noOwnedOut.stderr.join('\n'));
  assert.equal(preLinkCalls, 0);

  // Link workflow for Claude, then trigger an unexpected EACCES lookup error on Antigravity's ~/.agents/skills.
  const linkOut = makeOut();
  assert.equal(
    runInstall(['link', 'workflow', '--engine', 'claude'], {
      host,
      sourceRoot: root,
      out: linkOut,
      hasCommand: () => false,
    }),
    0,
    linkOut.stderr.join('\n'),
  );
  const claudeSkillsDir = path.join(home, '.claude', 'skills');
  const agentsSkillsDir = path.join(home, '.agents', 'skills');
  const settingsPath = path.join(home, '.claude', 'settings.json');
  const receiptPath = path.join(home, '.claude', HOOK_RECEIPT_NAME);
  const settingsBefore = fs.readFileSync(settingsPath, 'utf8');
  const receiptBefore = fs.readFileSync(receiptPath, 'utf8');

  const failOut = makeOut();
  const failStatus = runInstall(['unlink', 'workflow', '--engine', 'claude'], {
    host,
    sourceRoot: root,
    out: failOut,
    hasCommand: () => false,
    canonicalPath: (target) => {
      if (target === agentsSkillsDir) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return fs.realpathSync.native(target);
    },
  });
  assert.equal(failStatus, 1);
  const errText = failOut.stderr.join('\n');
  assert.match(errText, /refusing unlink: cannot verify whether/);
  assert.match(errText, /antigravity/);
  assert.equal(errText.includes(claudeSkillsDir), true, 'error names removal directory');
  assert.equal(errText.includes(agentsSkillsDir), true, 'error names failed path');
  assert.match(errText, /EACCES/);
  assert.match(errText, /no skill links or hook settings were changed/);
  assert.equal(fs.readdirSync(claudeSkillsDir).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(settingsPath, 'utf8'), settingsBefore);
  assert.equal(fs.readFileSync(receiptPath, 'utf8'), receiptBefore);
});

test('unlink protects a detected unselected Claude install overlapping the shared skills directory', () => {
  const home = path.join(scratch, 'claude-peer-protect');
  const agentsDir = path.join(home, '.agents');
  const sharedSkillsDir = path.join(agentsDir, 'skills');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(agentsDir, { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: agentsDir };

  // No-owned-removal controls before linking succeed cleanly.
  assert.equal(runCli(home, ['unlink', 'writing', '--engine', 'antigravity'], env).status, 0);
  assert.equal(runCli(home, ['unlink', 'workflow', '--engine', 'codex'], env).status, 0);

  // Link all three detected engines (Claude shares ~/.agents/skills via CLAUDE_CONFIG_DIR).
  const linked = runCli(home, ['link'], env);
  assert.equal(linked.status, 0, linked.stderr);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, PACKAGE_SKILLS.length);

  const codexHooksPath = path.join(home, '.codex', 'hooks.json');
  const codexReceiptPath = path.join(home, '.codex', HOOK_RECEIPT_NAME);
  const claudeSettingsPath = path.join(agentsDir, 'settings.json');
  const claudeReceiptPath = path.join(agentsDir, HOOK_RECEIPT_NAME);
  const codexHooksBefore = fs.readFileSync(codexHooksPath, 'utf8');
  const codexReceiptBefore = fs.readFileSync(codexReceiptPath, 'utf8');
  const claudeSettingsBefore = fs.readFileSync(claudeSettingsPath, 'utf8');
  const claudeReceiptBefore = fs.readFileSync(claudeReceiptPath, 'utf8');

  // 1. Antigravity-only unlink refuses naming codex and claude before changing links or hooks.
  const agyOnly = runCli(home, ['unlink', 'writing', '--engine', 'antigravity'], env);
  assert.equal(agyOnly.status, 1);
  assert.match(agyOnly.stderr, /refusing unlink.*shared with detected engine\(s\) codex, claude/);
  assert.match(agyOnly.stderr, /include codex, claude with --engine/);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(claudeSettingsPath, 'utf8'), claudeSettingsBefore);
  assert.equal(fs.readFileSync(claudeReceiptPath, 'utf8'), claudeReceiptBefore);

  // 2. Codex-only unlink refuses naming claude and antigravity before changing links or Codex/Claude hooks.
  const codexOnly = runCli(home, ['unlink', 'workflow', '--engine', 'codex'], env);
  assert.equal(codexOnly.status, 1);
  assert.match(codexOnly.stderr, /refusing unlink.*shared with detected engine\(s\) claude, antigravity/);
  assert.match(codexOnly.stderr, /include claude, antigravity with --engine/);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(codexHooksPath, 'utf8'), codexHooksBefore);
  assert.equal(fs.readFileSync(codexReceiptPath, 'utf8'), codexReceiptBefore);
  assert.equal(fs.readFileSync(claudeSettingsPath, 'utf8'), claudeSettingsBefore);
  assert.equal(fs.readFileSync(claudeReceiptPath, 'utf8'), claudeReceiptBefore);

  // 3. Mixed Codex + Antigravity unlink still refuses because detected Claude overlaps ~/.agents/skills.
  const mixedNoClaude = runCli(home, ['unlink', '--engine', 'codex', '--engine', 'antigravity'], env);
  assert.equal(mixedNoClaude.status, 1);
  assert.match(mixedNoClaude.stderr, /refusing unlink.*shared with detected engine\(s\) claude/);
  assert.match(mixedNoClaude.stderr, /include claude with --engine/);
  assert.equal(fs.readdirSync(sharedSkillsDir).length, PACKAGE_SKILLS.length);
  assert.equal(fs.readFileSync(codexHooksPath, 'utf8'), codexHooksBefore);
  assert.equal(fs.readFileSync(codexReceiptPath, 'utf8'), codexReceiptBefore);
  assert.equal(fs.readFileSync(claudeSettingsPath, 'utf8'), claudeSettingsBefore);
  assert.equal(fs.readFileSync(claudeReceiptPath, 'utf8'), claudeReceiptBefore);

  // 4. Intentional cleanup including all overlapping engines succeeds cleanly.
  const intentionalAll = runCli(
    home,
    ['unlink', '--engine', 'codex', '--engine', 'claude', '--engine', 'antigravity'],
    env,
  );
  assert.equal(intentionalAll.status, 0, intentionalAll.stderr);
  assert.deepEqual(fs.readdirSync(sharedSkillsDir), []);
  assert.equal(fs.existsSync(codexReceiptPath), false);
  assert.equal(fs.existsSync(claudeReceiptPath), false);

  // 5. Antigravity-only with ONLY Claude overlapping (no Codex present) also refuses naming claude alone,
  //    while an isolated Claude config dir is unaffected.
  const agyClaudeHome = path.join(scratch, 'agy-claude-only');
  const agyAgentsDir = path.join(agyClaudeHome, '.agents');
  fs.mkdirSync(path.join(agyClaudeHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(agyAgentsDir, { recursive: true });
  const agyEnv = { CLAUDE_CONFIG_DIR: agyAgentsDir };
  assert.equal(runCli(agyClaudeHome, ['link', '--engine', 'antigravity', '--engine', 'claude'], agyEnv).status, 0);
  const agyRefused = runCli(agyClaudeHome, ['unlink', 'writing', '--engine', 'antigravity'], agyEnv);
  assert.equal(agyRefused.status, 1);
  assert.match(agyRefused.stderr, /refusing unlink.*shared with detected engine\(s\) claude/);
  assert.equal(fs.readdirSync(path.join(agyAgentsDir, 'skills')).length, PACKAGE_SKILLS.length);

  // Isolated Claude control: separate CLAUDE_CONFIG_DIR does not block Antigravity-only unlink.
  const isolatedHome = path.join(scratch, 'agy-isolated-claude');
  const isolatedClaudeDir = path.join(isolatedHome, 'isolated-claude');
  fs.mkdirSync(path.join(isolatedHome, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(isolatedClaudeDir, { recursive: true });
  const isoEnv = { CLAUDE_CONFIG_DIR: isolatedClaudeDir };
  assert.equal(runCli(isolatedHome, ['link'], isoEnv).status, 0);
  const agyIsolatedUnlink = runCli(isolatedHome, ['unlink', '--engine', 'antigravity'], isoEnv);
  assert.equal(agyIsolatedUnlink.status, 0, agyIsolatedUnlink.stderr);
  assert.deepEqual(fs.readdirSync(path.join(isolatedHome, '.agents', 'skills')), []);
  assert.equal(fs.readdirSync(path.join(isolatedClaudeDir, 'skills')).length, PACKAGE_SKILLS.length);
  assert.equal(fs.existsSync(path.join(isolatedClaudeDir, HOOK_RECEIPT_NAME)), true);
});

test('CLI rejects unknown --engine values and unknown flags with exit 2', () => {
  const home = path.join(scratch, 'bad-flags');
  fs.mkdirSync(home, { recursive: true });
  const badEngine = runCli(home, ['link', '--engine', 'gemini']);
  assert.equal(badEngine.status, 2);
  assert.match(badEngine.stderr, /unknown engine 'gemini'/);

  const badFlag = runCli(home, ['link', '--unknown']);
  assert.equal(badFlag.status, 2);
});
