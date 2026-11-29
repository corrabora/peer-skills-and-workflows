// The authoring toolchain capability: whether every root development
// dependency resolves, so checks that load it can be blocked with the install
// command instead of each failing on the same missing package.
import { createRequire } from 'node:module';
import path from 'node:path';
import { LINT_INSTALL } from '../../tools/lib/lint.mjs';

/** Prove every root development dependency resolves, without running any of them. */
export function checkToolchain({ root, out }) {
  const manifest = path.join(root, 'package.json');
  const resolve = createRequire(manifest).resolve;
  const { devDependencies = {} } = createRequire(manifest)('./package.json');
  const missing = Object.keys(devDependencies).filter((name) => {
    try {
      resolve(name);
      return false;
    } catch {
      return true;
    }
  });
  if (missing.length) {
    out.error(`toolchain: cannot load ${missing.join(', ')}; run ${LINT_INSTALL}`);
    return false;
  }
  out.info(`toolchain: ${Object.keys(devDependencies).length} authoring dependencies resolve`);
  return true;
}
