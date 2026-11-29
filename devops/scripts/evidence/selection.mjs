// The checks registered for execution, with registry defaults made explicit,
// and a digest of their portable form, which describes the checkout-relative
// command without relying on the location of the checkout or Node executable.
import path from 'node:path';
import { bytesDigest } from './artifacts.mjs';

/** The file beside the record that states the literal selection, which must equal the record's. */
export const SELECTION_FILE = 'selection.json';

/** The portable name of the Node executable that runs the registry's scripts. */
const PORTABLE_NODE_COMMAND = 'node';

/** Each check registered for execution, with registry defaults made explicit. */
export function literalSelection(registry) {
  return registry.map(({ name, command, args = [], cwd = null, requires = [], advisory = false }) => ({
    name,
    command,
    args,
    cwd,
    requires,
    advisory,
  }));
}

/** A path inside `root` as `{ checkout: <relative POSIX path> }`; anything else unchanged. */
function portablePath(value, root, paths) {
  if (typeof value !== 'string' || !paths.isAbsolute(value)) return value;
  const relative = paths.relative(root, value);
  if (relative === '..' || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative)) return value;
  return { checkout: relative.split(paths.sep).join('/') || '.' };
}

function portableCheck({ name, command, args, cwd, requires, advisory }, root, { execPath, paths }) {
  return {
    name,
    command: command === execPath ? PORTABLE_NODE_COMMAND : portablePath(command, root, paths),
    args: args.map((arg) => portablePath(arg, root, paths)),
    cwd: portablePath(cwd, root, paths),
    requires,
    advisory,
  };
}

/**
 * The `sha256:<hex>` digest of the selection's portable form for the checkout
 * at `root`. `runtime` names the Node executable and platform the selection
 * ran with, so a record can be re-derived on another machine; it defaults to
 * this process.
 */
export function selectionDigest(selection, root, runtime = captureRuntime()) {
  const context = { execPath: runtime.execPath, paths: runtime.platform === 'win32' ? path.win32 : path.posix };
  const portable = selection.map((check) => portableCheck(check, root, context));
  return bytesDigest(JSON.stringify(portable));
}

/** The execution context a capture records so its selection digest can be re-derived elsewhere. */
export function captureRuntime() {
  return { platform: process.platform, execPath: process.execPath };
}
