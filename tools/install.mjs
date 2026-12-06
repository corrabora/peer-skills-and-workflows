#!/usr/bin/env node
// Link, check or unlink the package's skills for detected or explicitly
// selected engines: Codex and Antigravity share ~/.agents/skills; Claude uses
// ~/.claude/skills (or $CLAUDE_CONFIG_DIR/skills when that is an absolute path;
// a relative value is ignored in favor of the default).
//
//   node tools/install.mjs link [<set>] [--engine <codex|claude|antigravity|all>]...
//   node tools/install.mjs check [<set>] [--engine <codex|claude|antigravity|all>]...
//   node tools/install.mjs unlink [<set>] [--engine <codex|claude|antigravity|all>]...
//
// Without --engine, engines are auto-detected from CLIs on PATH, config
// directories, and existing ownership receipts or checkout-owned skill links.
// link/check workflow includes its writing dependency and user-level successor
// hooks for selected hook-bearing engines. unlink removes only the named set
// and its owned support hooks; without a set every skill is installed, checked
// or removed. Hook trust stays human-owned.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkLinks, checkReferences, link, SKILL_SETS, unlink } from './lib/install.mjs';
import { terminal as defaultOut, sourceRoot as defaultSourceRoot } from './lib/cli.mjs';
import { INSTALL_ENGINES, resolveEngines, sharedUnlinkConflicts, supportHookScopes } from './lib/install-engines.mjs';
import { hostContext } from './lib/paths.mjs';
import { supportHooks } from './lib/install-support.mjs';

function formatUsage(descriptors) {
  const validEngines = [...descriptors.map((engine) => engine.id), 'all'].join('|');
  return {
    validEngines,
    usageLine: `node tools/install.mjs link|check|unlink [${Object.keys(SKILL_SETS).join('|')}] [--engine <${validEngines}>]...`,
  };
}

/** Run the installer CLI pipeline with injectable host/descriptor seams; returns exit status. */
export function runInstall(
  argv,
  {
    host = hostContext(),
    sourceRoot = defaultSourceRoot,
    descriptors = INSTALL_ENGINES,
    out = defaultOut,
    hasCommand,
    fsOps,
    hasOwnedLink,
    canonicalPath,
    executable = process.execPath,
  } = {},
) {
  const { validEngines, usageLine } = formatUsage(descriptors);
  const usageError = () => {
    out.error(`usage: ${usageLine}`);
    return 2;
  };

  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') return usageError();

  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: rest,
      options: {
        engine: { type: 'string', multiple: true },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: true,
      strict: true,
    }));
  } catch (error) {
    out.error(`error   ${error.message}`);
    return usageError();
  }

  if (values.help || positionals.length > 1) return usageError();
  const set = positionals[0];
  if (set !== undefined && !Object.hasOwn(SKILL_SETS, set)) return usageError();
  if (!['link', 'check', 'unlink'].includes(command)) return usageError();

  const includeOrphanShared = command === 'check' || command === 'unlink';
  let selection;
  try {
    selection = resolveEngines({
      requested: values.engine ?? [],
      host,
      sourceRoot,
      hasCommand,
      fsOps,
      hasOwnedLink,
      includeOrphanShared,
      descriptors,
    });
  } catch (error) {
    out.error(`error   ${error.message}`);
    return usageError();
  }

  const selectedIds = selection.engines.map((entry) => entry.id);
  if (selection.engines.length === 0 && selection.skillScopes.length === 0) {
    out.error('error   no supported engines detected on this host');
    for (const skipped of selection.skipped) out.error(`skipped ${skipped.id}: ${skipped.reason}`);
    out.error(`help    specify one or more engines explicitly with --engine <${validEngines}>`);
    return 1;
  }

  const needsHooks = set === undefined || set === 'workflow';
  let hookScopes = [];
  if (needsHooks) {
    try {
      hookScopes = supportHookScopes(host, selectedIds, descriptors);
    } catch (error) {
      out.error(`error   ${error.message}`);
      return 1;
    }
  }

  if (selection.engines.length > 0) {
    const summary = selection.engines.map((entry) => `${entry.id} (${entry.reasons.join(', ')})`).join('; ');
    out.info(`engines ${selection.mode === 'auto' ? 'detected' : 'selected'}: ${summary}`);
  } else if (selection.orphanedSharedLinks) {
    out.info('engines detected: shared ~/.agents/skills (existing skill links)');
  }
  if (selection.skipped.length > 0) {
    out.info(`engines skipped: ${selection.skipped.map((entry) => `${entry.id} (${entry.reason})`).join('; ')}`);
  }

  const context = {
    sourceRoot,
    scopes: selection.skillScopes,
    sets: set === undefined ? undefined : [set],
    platform: host.platform,
    host,
    engines: selectedIds,
    hookScopes,
    descriptors,
    executable,
    out,
  };

  let ok;
  switch (command) {
    case 'link': {
      const codexSelected = selectedIds.includes('codex');
      let instructionPath = null;
      let instructions = null;
      if (codexSelected) {
        instructionPath = path.join(sourceRoot, 'docs', 'guidance', 'codex-session-instructions.txt');
        instructions = fs.readFileSync(instructionPath, 'utf8').trim();
        if (instructions === '') throw new Error(`empty Codex session instruction: ${instructionPath}`);
      }
      ok = link(context);
      ok = supportHooks({ ...context, action: 'link' }) && ok;
      if (ok && codexSelected) {
        out.info(`Codex environment from ${instructionPath}`);
        out.info(
          "Add this top-level setting to ~/.codex/config.toml or a trusted project's .codex/config.toml; preserve any existing developer_instructions. See README.md#codex-environment. Codex session instructions were not changed.",
        );
        out.info(`developer_instructions = ${JSON.stringify(instructions)}`);
      }
      break;
    }
    case 'unlink': {
      // Preflight shared-scope protection: refuse before modifying any links or
      // hook settings if this unlink would remove an owned skill link used by a
      // detected engine outside the selection (single-engine or mixed), or if an
      // unexpected lookup error leaves directory overlap indeterminate.
      const conflicts = sharedUnlinkConflicts({
        selectedIds,
        scopes: context.scopes,
        sets: context.sets,
        host,
        sourceRoot,
        hasCommand,
        fsOps,
        hasOwnedLink,
        canonicalPath,
        descriptors,
      });
      if (conflicts.length > 0) {
        for (const { dir, peerIds, indeterminate } of conflicts) {
          const label = peerIds.join(', ');
          if (indeterminate) {
            out.error(
              `error   refusing unlink: cannot verify whether ${dir} overlaps detected engine(s) ${label} ` +
                `(failed to resolve ${indeterminate.path}: ${indeterminate.code}); ` +
                'no skill links or hook settings were changed',
            );
            out.error(
              `help    resolve the filesystem error at ${indeterminate.path}, or include ${label} with --engine (or omit --engine / use --engine all) to unlink shared skills intentionally`,
            );
            continue;
          }
          out.error(
            `error   refusing unlink: ${dir} is shared with detected engine(s) ${label} outside the selection; ` +
              'no skill links or hook settings were changed',
          );
          out.error(
            `help    include ${label} with --engine (or omit --engine / use --engine all) to unlink shared skills intentionally`,
          );
        }
        return 1;
      }
      ok = supportHooks({ ...context, action: 'unlink' });
      if (ok) {
        ok = unlink(context);
      }
      break;
    }
    case 'check': {
      const references = checkReferences(context);
      const links = checkLinks(context);
      ok = supportHooks({ ...context, action: 'check' }) && links && references;
      break;
    }
  }
  return ok ? 0 : 1;
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  fs.realpathSync.native(path.resolve(process.argv[1])) === fs.realpathSync.native(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  process.exitCode = runInstall(process.argv.slice(2));
}
