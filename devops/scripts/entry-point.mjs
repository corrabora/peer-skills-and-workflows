// Shared direct-invocation check for executable modules that are also imported by tests.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Whether the module whose own `import.meta.url` is `url` is the process entry point; false when there is no entry script or a path cannot be resolved. */
export function invokedDirectly(url) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(url));
  } catch {
    return false;
  }
}
