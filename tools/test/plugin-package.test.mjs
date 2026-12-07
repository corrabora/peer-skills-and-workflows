import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { runCheck } from '../../devops/scripts/check.mjs';
import { registry, runCheckSuite } from '../../devops/scripts/lint.mjs';
import { archiveReleaseUrl, SEMVER, SHA256_HEX } from '../lib/plugin-archive-format.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (relative) => {
  const file = path.join(root, relative);
  assert.ok(fs.existsSync(file), `Git package requires ${relative}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};

test('root catalogs and payload follow the hybrid release-archive and Git-backed contract', () => {
  const payload = 'plugins/peer';
  const codex = read(`${payload}/.codex-plugin/plugin.json`);
  const claude = read(`${payload}/.claude-plugin/plugin.json`);
  const antigravity = read(`${payload}/.antigravity-plugin/plugin.json`);
  const codexCatalog = read('.agents/plugins/marketplace.json');
  const claudeCatalog = read('.claude-plugin/marketplace.json');
  const antigravityCatalog = read('.antigravity-plugin/marketplace.json');
  for (const value of [codex, claude, antigravity, codexCatalog, claudeCatalog, antigravityCatalog]) {
    assert.equal(value.name, 'peer');
  }
  for (const catalog of [codexCatalog, claudeCatalog, antigravityCatalog]) {
    assert.equal(catalog.plugins.length, 1);
    assert.equal(catalog.plugins[0].name, 'peer');
  }
  assert.deepEqual(codexCatalog.plugins[0].source, { source: 'local', path: `./${payload}` });
  assert.equal(claudeCatalog.plugins[0].source.source, 'archive');
  assert.match(antigravity.version, SEMVER);
  assert.equal(claude.version, antigravity.version);
  assert.equal(codex.version, undefined, 'Codex release identity comes from Git');
  assert.equal(claudeCatalog.plugins[0].source.url, antigravityCatalog.plugins[0].source.url);
  assert.equal(claudeCatalog.plugins[0].source.sha256, antigravityCatalog.plugins[0].source.sha256);
  assert.match(claudeCatalog.plugins[0].source.sha256, SHA256_HEX);
  assert.equal(codex.skills, './skills/');
  for (const base of ['', payload]) {
    assert.equal(fs.existsSync(path.join(root, base, 'plugin.json')), false);
    assert.equal(fs.existsSync(path.join(root, base, 'hooks/hooks.json')), false);
  }
  for (const [engine, manifest, variable] of [
    ['codex', codex, 'PLUGIN_ROOT'],
    ['claude', claude, 'CLAUDE_PLUGIN_ROOT'],
  ]) {
    assert.equal(manifest.hooks, `./hooks/${engine}.json`);
    const hooks = read(path.posix.join(payload, manifest.hooks)).hooks;
    assert.deepEqual(Object.keys(hooks).sort(), ['SessionStart', 'Stop', 'UserPromptSubmit']);
    for (const groups of Object.values(hooks)) {
      assert.deepEqual(groups, [
        {
          hooks: [
            {
              type: 'command',
              command: `node "\${${variable}}/tools/successor.mjs" hook --engine ${engine}`,
            },
          ],
        },
      ]);
    }
  }
});

test('the offline gate validates the native package and rejects drift', async (t) => {
  const validator = path.join(root, 'tools/lib/plugin-package.mjs');
  assert.ok(fs.existsSync(validator), 'the package needs an offline plugin package validator');
  assert.equal(
    runCheckSuite(registry, ['--only=plugin-package']),
    0,
    'the canonical gate runs the native package validator',
  );
  const { checkPluginPackage } = await import(validator);
  const errors = [];
  const out = {
    info() {},
    error(message) {
      errors.push(message);
    },
  };
  assert.equal(checkPluginPackage({ sourceRoot: root, out }), true, errors.join('\n'));
  const edit = (file, change) => (copy) => {
    const target = path.join(copy, file);
    const value = JSON.parse(fs.readFileSync(target, 'utf8'));
    change(value);
    fs.writeFileSync(target, JSON.stringify(value));
  };
  const mutations = {
    name: edit('plugins/peer/.claude-plugin/plugin.json', (v) => {
      v.name = 'peer2';
    }),
    escapingHooks: edit('plugins/peer/.codex-plugin/plugin.json', (v) => {
      v.hooks = './../hooks/codex.json';
    }),
    catalogSource: edit('.claude-plugin/marketplace.json', (v) => {
      v.plugins[0].source = './';
    }),
    archiveUrlMismatch: edit('.antigravity-plugin/marketplace.json', (v) => {
      v.plugins[0].source.url = archiveReleaseUrl('9.9.9');
    }),
    archiveShaMismatch: edit('.antigravity-plugin/marketplace.json', (v) => {
      v.plugins[0].source.sha256 = 'f'.repeat(64);
    }),
    archiveHttpUrl: edit('.claude-plugin/marketplace.json', (v) => {
      v.plugins[0].source.url = v.plugins[0].source.url.replace(/^https:/, 'http:');
    }),
    antigravityMissingVersion: edit('plugins/peer/.antigravity-plugin/plugin.json', (v) => {
      delete v.version;
    }),
    antigravityVersionMismatch: edit('plugins/peer/.antigravity-plugin/plugin.json', (v) => {
      v.version = '9.9.9';
    }),
    claudeMissingVersion: edit('plugins/peer/.claude-plugin/plugin.json', (v) => {
      delete v.version;
    }),
    catalogField: edit('.agents/plugins/marketplace.json', (v) => {
      delete v.plugins[0].policy;
    }),
    missingComponent: edit('plugins/peer/.codex-plugin/plugin.json', (v) => {
      v.skills = './missing/';
    }),
    wrongEngine: edit('plugins/peer/hooks/claude.json', (v) => {
      v.hooks.Stop[0].hooks[0].command = v.hooks.Stop[0].hooks[0].command.replace('--engine claude', '--engine codex');
    }),
    version: edit('plugins/peer/.codex-plugin/plugin.json', (v) => {
      v.version = '1.0.0';
    }),
    portableManifest: (copy) => fs.writeFileSync(path.join(copy, 'plugins/peer/plugin.json'), '{"name":"peer"}'),
    defaultHooks: (copy) => fs.writeFileSync(path.join(copy, 'plugins/peer/hooks/hooks.json'), '{}'),
    payloadGit: (copy) => fs.mkdirSync(path.join(copy, 'plugins/peer/.git')),
    linkedHooks: (copy) => {
      fs.renameSync(path.join(copy, 'plugins/peer/hooks'), `${copy}-hooks`);
      fs.symlinkSync(
        `${copy}-hooks`,
        path.join(copy, 'plugins/peer/hooks'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    },
    straySkill: (copy) => {
      fs.mkdirSync(path.join(copy, 'plugins/peer/skills/stray'));
      fs.writeFileSync(path.join(copy, 'plugins/peer/skills/stray/SKILL.md'), '---\nname: stray\n---\n');
    },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    await t.test(name, async () => {
      const copy = fs.mkdtempSync(path.join(os.tmpdir(), `peer-package-${name}-`));
      try {
        for (const part of ['.antigravity-plugin', '.claude-plugin', '.agents', 'plugins']) {
          fs.cpSync(path.join(root, part), path.join(copy, part), {
            recursive: true,
            filter: (source) => path.basename(source) !== 'node_modules',
          });
        }
        errors.length = 0;
        assert.equal(
          checkPluginPackage({ sourceRoot: copy, out }),
          true,
          `unmodified ${name} fixture: ${errors.join('\n')}`,
        );
        mutate(copy);
        errors.length = 0;
        assert.equal(checkPluginPackage({ sourceRoot: copy, out }), false, `${name} must fail package validation`);
        assert.ok(errors.length, `${name} needs an actionable diagnostic`);
        if (name === 'name') {
          errors.length = 0;
          assert.equal(await runCheck(['plugin-package'], { root: copy, out }), 1);
          assert.deepEqual(errors, [
            'FAIL    plugin package (plugins/peer): .claude-plugin/plugin.json: name must be peer',
          ]);
        }
      } finally {
        fs.rmSync(copy, { recursive: true, force: true });
        fs.rmSync(`${copy}-hooks`, { recursive: true, force: true });
      }
    });
  }
});
