// The reading step every collector shares before it examines a file, and the
// code of the finding that step records when a file cannot be read.

/** Code of the finding for a file the lint could not read; its analysis is incomplete. */
export const FILE_READ_ERROR = 'file-read-error';

/**
 * Read `source` through `read` as text. When it cannot be read, record a
 * `FILE_READ_ERROR` finding for `path` in `findings` and return undefined.
 * `reader` names the reader in the message for a non-text result; when
 * `absent` is given, an ENOENT failure returns it instead of a finding.
 */
export function readOrRecord(read, source, findings, { path = source, reader = 'the source reader', absent } = {}) {
  try {
    const text = read(source);
    if (typeof text !== 'string') throw new TypeError(`${reader} did not return text`);
    return text;
  } catch (error) {
    if (absent !== undefined && error?.code === 'ENOENT') return absent;
    findings.push({ code: FILE_READ_ERROR, path, line: 1, message: `cannot read: ${error.message}` });
    return undefined;
  }
}
