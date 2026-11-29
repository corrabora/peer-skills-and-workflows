// Preserve an observed capture failure in its unpublished attempt. Unsafe or
// incomplete output stays quarantined; it is never promoted to passing evidence.
import fs from 'node:fs';
import path from 'node:path';
import { writeMetadata } from './metadata-files.mjs';
import { ABORT_FILE, ABORT_SCHEMA, ABORT_VERSION } from './store-history.mjs';

/**
 * Keep the original failure and a terminal marker; hard kills cannot write
 * one. The rethrown failure carries `attemptDirectory` only when the abort
 * record was written there. When it could not be, because the attempt is not
 * a real directory, the file already exists or the record would exceed the
 * metadata bound, the thrown aggregate names the attempted path in its
 * message and carries no retained directory: nothing says an artifact survives.
 */
export function withAbortRecord(directory, identity, run) {
  try {
    return run();
  } catch (error) {
    const abort = {
      schema: ABORT_SCHEMA,
      version: ABORT_VERSION,
      ...identity,
      recordedAt: new Date().toISOString(),
      error: { code: error?.code ?? null, message: error?.message ?? String(error) },
    };
    try {
      if (!fs.lstatSync(directory).isDirectory())
        throw new Error(`attempt is not a real directory: ${directory}`, { cause: error });
      writeMetadata(path.join(directory, ABORT_FILE), abort, { flag: 'wx' });
    } catch (retentionError) {
      throw Object.assign(
        new AggregateError(
          [error, retentionError],
          `capture failed and its abort record could not be retained at ${directory}`,
          {
            cause: retentionError,
          },
        ),
        { code: error?.code ?? 'capture-aborted' },
      );
    }
    if (error && typeof error === 'object' && Object.isExtensible(error)) error.attemptDirectory = directory;
    throw error;
  }
}
