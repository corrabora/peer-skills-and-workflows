// Exercise the public installer in disposable homes, never the operator's settings.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hookConfig } from '../lib/successor.mjs';
import { HOOK_RECEIPT_NAME, INSTALL_ENGINES, supportHookScopes } from '../lib/install-engines.mjs';
import { runInstall } from '../install.mjs';

const root = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'));
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aw support é-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const receiptName = '.peer-skills-and-workflows-successor-hooks.json';
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
};
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const settings = (home) => [path.join(home, '.codex/hooks.json'), path.join(home, '.claude/settings.json')];
function run(home, action, set = 'workflow', overrides = {}) {
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    PATH: '',
    Path: '',
    CODEX_HOME: '',
    CLAUDE_CONFIG_DIR: '',
    ...overrides,
  };
  return spawnSync(
    process.execPath,
    [path.join(root, 'tools/install.mjs'), action, ...(set ? [set] : []), '--engine', 'codex', '--engine', 'claude'],
    {
      env,
      encoding: 'utf8',
    },
  );
}
const success = (result) => assert.equal(result.status, 0, result.stderr);
const foreignGroup = { matcher: '*', hooks: [{ type: 'command', command: 'echo unrelated' }] };

test('workflow installs user hooks, preserves other settings and uninstalls only its entries', () => {
  const home = path.join(scratch, 'merge');
  const originals = settings(home).map((file) => {
    const config = { description: 'user metadata', permissions: { allow: ['Read'] }, hooks: { Stop: [foreignGroup] } };
    write(file, config);
    return config;
  });
  const toml = path.join(home, '.codex/config.toml');
  fs.writeFileSync(toml, '# existing trust and settings\n');
  const linked = run(home, 'link');
  success(linked);
  assert.match(linked.stdout, /open \/hooks/);
  for (const [index, file] of settings(home).entries()) {
    const config = read(file);
    assert.deepEqual(config.permissions, originals[index].permissions);
    assert.equal(config.description, originals[index].description);
    const expected = hookConfig(index === 0 ? 'codex' : 'claude', path.join(root, 'tools/successor.mjs')).hooks;
    for (const [event, groups] of Object.entries(expected))
      assert.ok(config.hooks[event].some((g) => JSON.stringify(g) === JSON.stringify(groups[0])));
    // A later user hook after the managed group stays in that position on relink.
    config.hooks.Stop.push({ hooks: [{ type: 'command', command: 'echo added-later' }] });
    write(file, config);
  }
  const before = settings(home).map((f) => fs.readFileSync(f, 'utf8'));
  success(run(home, 'link'));
  success(run(home, 'check'));
  assert.deepEqual(
    settings(home).map((f) => fs.readFileSync(f, 'utf8')),
    before,
    'idempotent install does not reorder or rewrite settings',
  );
  success(run(home, 'unlink'));
  for (const [index, file] of settings(home).entries()) {
    const expected = structuredClone(originals[index]);
    expected.hooks.Stop.push({ hooks: [{ type: 'command', command: 'echo added-later' }] });
    assert.deepEqual(read(file), expected);
    assert.equal(fs.existsSync(path.join(path.dirname(file), receiptName)), false);
  }
  assert.equal(fs.readFileSync(toml, 'utf8'), '# existing trust and settings\n');
});

test('writing-only operations neither install nor check or remove workflow hooks', () => {
  const home = path.join(scratch, 'writing');
  success(run(home, 'link', 'writing'));
  success(run(home, 'check', 'writing'));
  success(run(home, 'unlink', 'writing'));
  for (const file of settings(home)) assert.equal(fs.existsSync(file), false);
  success(run(home, 'link'));
  const before = settings(home).map((f) => fs.readFileSync(f, 'utf8'));
  success(run(home, 'unlink', 'writing'));
  assert.deepEqual(
    settings(home).map((f) => fs.readFileSync(f, 'utf8')),
    before,
  );
});

test('check is read-only and catches missing hooks; link repairs a removed definition', () => {
  const home = path.join(scratch, 'repair');
  success(run(home, 'link'));
  const file = settings(home)[0];
  const config = read(file);
  delete config.hooks.Stop;
  write(file, config);
  const before = fs.readFileSync(file, 'utf8');
  const checked = run(home, 'check');
  assert.equal(checked.status, 1);
  assert.match(checked.stderr, /Stop: missing/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  success(run(home, 'link'));
  success(run(home, 'check'));
});

test('edited and duplicate hook definitions are reported without overwriting them', () => {
  for (const kind of ['edited', 'duplicate']) {
    const home = path.join(scratch, kind);
    success(run(home, 'link'));
    const file = settings(home)[0];
    const config = read(file);
    if (kind === 'edited') config.hooks.Stop[0].hooks[0].async = true;
    else config.hooks.Stop.push(structuredClone(config.hooks.Stop[0]));
    write(file, config);
    const before = fs.readFileSync(file, 'utf8');
    for (const action of ['check', 'link', 'unlink']) {
      const result = run(home, action);
      assert.equal(result.status, 1, `${action}: ${result.stderr}`);
      assert.equal(fs.readFileSync(file, 'utf8'), before);
    }
    assert.ok(fs.existsSync(path.join(home, '.agents/skills/successor')), 'failed hook removal keeps skill links');
  }
});

test('pre-existing identical hooks are used without duplication or claiming their ownership', () => {
  const home = path.join(scratch, 'pre-existing');
  for (const [i, file] of settings(home).entries())
    write(file, hookConfig(i === 0 ? 'codex' : 'claude', path.join(root, 'tools/successor.mjs')));
  const before = settings(home).map((f) => fs.readFileSync(f, 'utf8'));
  success(run(home, 'link'));
  success(run(home, 'check'));
  success(run(home, 'unlink'));
  assert.deepEqual(
    settings(home).map((f) => fs.readFileSync(f, 'utf8')),
    before,
  );
});

test('invalid settings, ownership receipts and file symlinks are preserved', (t) => {
  for (const kind of ['invalid-json', 'invalid-hooks', 'receipt', 'symlink']) {
    const home = path.join(scratch, kind);
    const file = settings(home)[0];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (kind === 'invalid-json') fs.writeFileSync(file, '{ broken');
    if (kind === 'invalid-hooks') write(file, { hooks: { Stop: 'broken' } });
    if (kind === 'receipt') {
      write(file, {});
      write(path.join(path.dirname(file), receiptName), { version: 999 });
    }
    if (kind === 'symlink') {
      const target = path.join(home, 'foreign.json');
      write(target, { keep: true });
      try {
        fs.symlinkSync(target, file);
      } catch (error) {
        if (error.code === 'EPERM') {
          t.diagnostic('file symlink unavailable; other preservation cases exercised');
          continue;
        }
        throw error;
      }
    }
    const before = fs.readFileSync(file, 'utf8');
    const result = run(home, 'link');
    assert.equal(result.status, 1, kind);
    assert.match(result.stderr, /hooks FAIL/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  }
});

test('configuration-directory overrides affect hooks without relocating Codex skill discovery', () => {
  const home = path.join(scratch, 'override home');
  const env = {
    CODEX_HOME: path.join(scratch, 'custom codex'),
    CLAUDE_CONFIG_DIR: path.join(scratch, 'custom claude'),
  };
  success(run(home, 'link', 'workflow', env));
  success(run(home, 'check', 'workflow', env));
  assert.ok(fs.existsSync(path.join(env.CODEX_HOME, 'hooks.json')));
  assert.ok(fs.existsSync(path.join(env.CODEX_HOME, HOOK_RECEIPT_NAME)));
  assert.ok(fs.existsSync(path.join(env.CLAUDE_CONFIG_DIR, 'settings.json')));
  assert.ok(fs.existsSync(path.join(env.CLAUDE_CONFIG_DIR, HOOK_RECEIPT_NAME)));
  assert.ok(fs.existsSync(path.join(home, '.agents/skills/successor')));
  for (const file of settings(home)) {
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.existsSync(path.join(path.dirname(file), HOOK_RECEIPT_NAME)), false);
  }
  success(run(home, 'unlink', 'workflow', env));
  assert.equal(fs.existsSync(path.join(env.CODEX_HOME, HOOK_RECEIPT_NAME)), false);
  assert.equal(fs.existsSync(path.join(env.CLAUDE_CONFIG_DIR, HOOK_RECEIPT_NAME)), false);
});

test('CLI pipeline writes, checks, discovers and removes both hook settings and receipt at a nondefault descriptor-resolved location', () => {
  const home = path.join(scratch, 'custom-descriptor');
  const customSkillDir = path.join(home, 'custom-skills');
  const customSettingsFile = path.join(home, 'custom-settings', 'engine-hooks.json');
  const customReceiptFile = path.join(home, 'custom-receipts', 'custom-ownership-receipt.json');
  fs.mkdirSync(home, { recursive: true });

  const descriptors = INSTALL_ENGINES.map((engine) =>
    engine.id !== 'claude'
      ? engine
      : {
          ...engine,
          skillDir: () => customSkillDir,
          configDirs: () => [path.join(home, 'custom-config')],
          hookScope: () => ({
            engine: 'claude',
            file: customSettingsFile,
            receiptFile: customReceiptFile,
          }),
        },
  );
  const host = { platform: process.platform, env: {}, home };
  const runCustom = (argv) => {
    const stdout = [];
    const stderr = [];
    const status = runInstall(argv, {
      host,
      sourceRoot: root,
      descriptors,
      hasCommand: () => false,
      out: { info: (line) => stdout.push(line), error: (line) => stderr.push(line) },
    });
    return { status, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
  };

  const linked = runCustom(['link', 'workflow', '--engine', 'claude']);
  assert.equal(linked.status, 0, linked.stderr);
  assert.equal(fs.existsSync(customSettingsFile), true, 'hook settings written to descriptor-resolved file');
  assert.equal(fs.existsSync(customReceiptFile), true, 'receipt written to descriptor-resolved receiptFile');
  assert.equal(
    fs.existsSync(path.join(path.dirname(customSettingsFile), HOOK_RECEIPT_NAME)),
    false,
    'installer must not invent a sibling default receipt beside customSettingsFile',
  );
  assert.equal(fs.existsSync(path.join(home, '.claude')), false, 'default ~/.claude remains untouched');

  // Auto-detect check discovers claude via the descriptor-resolved custom receipt and skill links.
  const checked = runCustom(['check', 'workflow']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /engines detected: claude \(existing ownership receipt, existing skill links\)/);

  const unlinked = runCustom(['unlink', 'workflow']);
  assert.equal(unlinked.status, 0, unlinked.stderr);
  assert.equal(fs.existsSync(customReceiptFile), false, 'custom receipt removed on unlink');
  assert.deepEqual(read(customSettingsFile), {});
});

test('installer lock refuses overlap without modifying settings or removing the other lock', () => {
  const home = path.join(scratch, 'locked');
  success(run(home, 'link'));
  const file = settings(home)[0];
  const lock = path.join(path.dirname(file), receiptName + '.lock');
  const before = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(lock, 'another installer');
  const result = run(home, 'link');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /EEXIST/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'another installer');
});

test('installed command works outside the source repository and stays inert for an unregistered session', () => {
  const home = path.join(scratch, 'portable');
  success(run(home, 'link', undefined));
  const elsewhere = path.join(scratch, 'another repo');
  fs.mkdirSync(elsewhere);
  for (const file of settings(home)) {
    const command = read(file).hooks.UserPromptSubmit[0].hooks[0].command;
    const result = spawnSync(command, {
      shell: true,
      cwd: elsewhere,
      input: JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        session_id: 'installer-unregistered-probe',
        cwd: elsewhere,
      }),
      env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: '', CLAUDE_CONFIG_DIR: '' },
      encoding: 'utf8',
    });
    success(result);
    assert.deepEqual(JSON.parse(result.stdout), {});
    assert.equal(result.stderr, '');
  }
});

test('user hook destinations follow native platform rules and explicit config homes', () => {
  // external-ref: the fixture names a synthetic home path to test platform-specific path handling
  assert.deepEqual(supportHookScopes({ platform: 'win32', home: 'C:\\Users\\Ada', env: {} }), [
    {
      engine: 'codex',
      // external-ref: the fixture names a synthetic home path to test platform-specific path handling
      file: 'C:\\Users\\Ada\\.codex\\hooks.json',
      // external-ref: the fixture names a synthetic home path to test platform-specific path handling
      receiptFile: `C:\\Users\\Ada\\.codex\\${HOOK_RECEIPT_NAME}`,
    },
    {
      engine: 'claude',
      // external-ref: the fixture names a synthetic home path to test platform-specific path handling
      file: 'C:\\Users\\Ada\\.claude\\settings.json',
      // external-ref: the fixture names a synthetic home path to test platform-specific path handling
      receiptFile: `C:\\Users\\Ada\\.claude\\${HOOK_RECEIPT_NAME}`,
    },
    {
      engine: 'antigravity',
      // external-ref: the fixture names a synthetic home path to test platform-specific path handling
      file: 'C:\\Users\\Ada\\.gemini\\config\\hooks.json',
      // external-ref: the fixture names a synthetic home path to test platform-specific path handling
      receiptFile: path.win32.join('C:\\Users\\Ada', '.gemini', 'config', HOOK_RECEIPT_NAME),
    },
  ]);
  assert.deepEqual(
    supportHookScopes({
      platform: 'linux',
      // external-ref: the fixture names a synthetic home path to test platform-specific path handling
      home: '/home/a',
      env: { CODEX_HOME: '/cfg/codex', CLAUDE_CONFIG_DIR: '/cfg/claude' },
    }),
    [
      { engine: 'codex', file: '/cfg/codex/hooks.json', receiptFile: `/cfg/codex/${HOOK_RECEIPT_NAME}` },
      { engine: 'claude', file: '/cfg/claude/settings.json', receiptFile: `/cfg/claude/${HOOK_RECEIPT_NAME}` },
      {
        engine: 'antigravity',
        // external-ref: the fixture names a synthetic home path to test platform-specific path handling
        file: '/home/a/.gemini/config/hooks.json',
        // external-ref: the fixture names a synthetic home path to test platform-specific path handling
        receiptFile: path.posix.join('/home/a', '.gemini', 'config', HOOK_RECEIPT_NAME),
      },
    ],
  );
  assert.throws(
    // external-ref: the fixture names a synthetic home path to test platform-specific path handling
    () => supportHookScopes({ platform: 'linux', home: '/home/a', env: { CODEX_HOME: 'relative' } }),
    /must be absolute/,
  );
});

test('antigravity linked installer manages named hooks in ~/.gemini/config/hooks.json while preserving unrelated entries and reporting conflicts', () => {
  const home = path.join(scratch, 'antigravity-linked');
  const file = path.join(home, '.gemini', 'config', 'hooks.json');
  const receipt = path.join(home, '.gemini', 'config', receiptName);
  const unrelated = { 'other-hook': { Stop: [{ type: 'command', command: 'echo unrelated' }] } };
  write(file, unrelated);

  const runAgy = (action) =>
    spawnSync(process.execPath, [path.join(root, 'tools/install.mjs'), action, 'workflow', '--engine', 'antigravity'], {
      env: { ...process.env, HOME: home, USERPROFILE: home, PATH: '', Path: '', CODEX_HOME: '', CLAUDE_CONFIG_DIR: '' },
      encoding: 'utf8',
    });

  success(runAgy('link'));
  const linked = read(file);
  assert.deepEqual(linked['other-hook'], unrelated['other-hook']);
  const owned = linked['peer-successor'];
  assert.ok(owned, 'peer-successor named hook group should be installed');
  assert.deepEqual(Object.keys(owned).sort(), ['PreInvocation', 'SessionStart', 'Stop']);
  for (const event of ['SessionStart', 'PreInvocation', 'Stop']) {
    assert.equal(owned[event].length, 1);
    assert.equal(owned[event][0].type, 'command');
    assert.match(owned[event][0].command, /hook --engine antigravity$/);
  }
  assert.ok(fs.existsSync(receipt));

  const beforeRepeat = fs.readFileSync(file, 'utf8');
  success(runAgy('link'));
  success(runAgy('check'));
  assert.equal(fs.readFileSync(file, 'utf8'), beforeRepeat);

  const edited = structuredClone(linked);
  edited['peer-successor'].Stop[0].command += ' --edited';
  write(file, edited);
  const editedBytes = fs.readFileSync(file, 'utf8');
  assert.equal(runAgy('check').status, 1);
  assert.equal(runAgy('unlink').status, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), editedBytes);

  fs.writeFileSync(file, beforeRepeat);
  success(runAgy('unlink'));
  assert.deepEqual(read(file), unrelated);
  assert.equal(fs.existsSync(receipt), false);

  const existing = { ...unrelated, 'user-managed-successor': owned };
  write(file, existing);
  const existingBytes = fs.readFileSync(file, 'utf8');
  success(runAgy('link'));
  success(runAgy('check'));
  assert.deepEqual(read(receipt).ownedHooks, {});
  success(runAgy('unlink'));
  assert.equal(fs.readFileSync(file, 'utf8'), existingBytes);
});
