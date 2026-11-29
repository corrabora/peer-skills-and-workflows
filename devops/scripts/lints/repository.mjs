// The repository a lint run reads: its file inventory from Git, its declared
// submodule boundaries, and a lazy content reader confined to the checkout.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { REPOSITORY_VARIABLES } from '../../../tools/lib/lint.mjs';

// Repository-wide output can exceed Node's default capture; surface overflow as a capture failure.
const MAX_BUFFER = 256 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });

function gitRunner(root, environment) {
  // Variables through which a hook or caller can point Git at another
  // repository or index are dropped, so the inventory is the requested root's.
  const env = { ...environment, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' };
  for (const name of REPOSITORY_VARIABLES) delete env[name];
  return (args) => {
    const result = spawnSync('git', args, { cwd: root, env, encoding: 'utf8', maxBuffer: MAX_BUFFER });
    if (result.error) throw new Error(`cannot run Git: ${result.error.message}`, { cause: result.error });
    return result;
  };
}

const list = (output) => output.split('\0').filter(Boolean);

/**
 * Read the checkout at `repoRoot`: tracked and unignored files (staged
 * deletions omitted), submodule paths from `.gitmodules` and gitlinks, input
 * findings, notes, and `read(file)`, which returns strict UTF-8 text of a
 * repository-relative file and throws ENOENT for an absent one. Throws when
 * `repoRoot` is not the top of a Git work tree.
 */
export function repositoryInput(repoRoot, { env = process.env } = {}) {
  let realRoot;
  try {
    realRoot = fs.realpathSync.native(repoRoot);
  } catch (error) {
    throw new Error(`repository input: ${repoRoot} cannot be resolved (${error.message})`, { cause: error });
  }
  const git = gitRunner(realRoot, env);
  const top = git(['rev-parse', '--show-toplevel']);
  if (top.status !== 0 || fs.realpathSync.native(top.stdout.trim()) !== realRoot) {
    throw new Error(`repository input: ${repoRoot} is not the top of a Git work tree`);
  }

  const inventory = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  const deleted = git(['ls-files', '--deleted', '-z']);
  const staged = git(['ls-files', '--stage', '-z']);
  for (const result of [inventory, deleted, staged]) {
    if (result.status !== 0) throw new Error(`repository input: git ls-files failed: ${result.stderr.trim()}`);
  }
  const gone = new Set(list(deleted.stdout));
  const files = [...new Set(list(inventory.stdout))].filter((file) => !gone.has(file)).sort();

  const findings = [];
  const notes = [];
  const submodules = new Set(
    list(staged.stdout)
      .filter((entry) => entry.startsWith('160000 '))
      .map((entry) => entry.slice(entry.indexOf('\t') + 1)),
  );
  if (fs.existsSync(path.join(realRoot, '.gitmodules'))) {
    const declared = git(['config', '--file', '.gitmodules', '-z', '--get-regexp', '^submodule\\..*\\.path$']);
    // Status 1 means a valid file that declares no paths.
    if (declared.status === 0) {
      for (const entry of list(declared.stdout)) submodules.add(entry.slice(entry.indexOf('\n') + 1));
    } else if (declared.status !== 1) {
      findings.push({
        code: 'submodule-config-error',
        path: '.gitmodules',
        line: 1,
        message: `Git cannot read the submodule declarations: ${declared.stderr.trim() || `status ${declared.status}`}`,
      });
      notes.push('repository input incomplete: submodule boundaries are unknown, so no lint examined content');
    }
  }

  const read = (file) => {
    const relative = String(file).replaceAll('\\', '/');
    if (path.isAbsolute(file) || /^[A-Za-z]:/u.test(relative) || relative.split('/').includes('..')) {
      throw new Error(`${file} is not a repository-relative path inside the checkout`);
    }
    const target = fs.realpathSync.native(path.join(realRoot, ...relative.split('/')));
    const inside = path.relative(realRoot, target);
    if (inside === '' || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) {
      throw new Error(`${file} resolves outside the checkout through a link`);
    }
    try {
      return decoder.decode(fs.readFileSync(target));
    } catch (error) {
      if (error instanceof TypeError) throw new Error(`${file} is not valid UTF-8 text`, { cause: error });
      throw error;
    }
  };

  return { repoRoot: realRoot, files, submodules: [...submodules].sort(), findings, notes, read };
}
