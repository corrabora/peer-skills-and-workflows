// The parsed metadata files of a capture, their byte bound and their decoding.
// `record.json`, `attempt.json`, `aborted.json` and `selection.json` are
// written as serialized JSON and read back whole to be decoded, so each is
// held to one exact size, `METADATA_FILE_LIMIT`, at the writer and at every
// reader: the writer checks the exact bytes it would store, formatting and
// final newline included, before writing, and a reader observes at most one
// byte more than the bound before refusing to convert or decode. The bytes
// within the bound are decoded by one rule, `decodeMetadata`, at every
// consumer, the store's lock included. Raw artifacts such as logs and the
// streamed Git output are not parsed and have no bound here.
import fs from 'node:fs';
import path from 'node:path';
import { repeatedMember } from '../../../tools/lib/json-members.mjs';

/** The most bytes a parsed metadata file may hold: 16 MiB. */
export const METADATA_FILE_LIMIT = 16 * 1024 * 1024;
/** Thrown by a writer whose serialized value would exceed the bound; `file`, `bytes` and `limit` are attached. */
export const METADATA_TOO_LARGE = 'metadata-too-large';

const CHUNK = 64 * 1024;
// Strict: an invalid, truncated or overlong sequence is an error, never a
// replacement character; a byte order mark is kept as the character it
// encodes, so JSON decoding refuses it.
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * The value the in-bound `bytes` of a parsed metadata file hold: the bytes
 * must be valid UTF-8 and that text must be one JSON value. Bytes that are
 * not valid UTF-8 are refused with the decoder's error, as malformed JSON is
 * refused with the parser's; nothing is decoded with replacement characters.
 * A byte order mark, an empty file and trailing content are refused as JSON.
 * An object that names the same member twice, at any depth, is refused with a
 * `SyntaxError`, because readers that keep the first or the last value, or
 * refuse, would disagree about what the file states; member names are compared
 * after their escapes are decoded. Otherwise valid text, an encoded U+FFFD
 * included, is admitted as the characters it encodes; no normalization or
 * surrogate rule applies. The caller owns the bound, hashes the same bytes
 * where a receipt needs them, and maps the thrown error to its own refusal.
 */
export function decodeMetadata(bytes) {
  const text = STRICT_UTF8.decode(bytes);
  const value = JSON.parse(text);
  const repeated = repeatedMember(text);
  if (repeated)
    throw new SyntaxError(
      `Repeated member name ${JSON.stringify(repeated.name)} in JSON at position ${repeated.position}`,
    );
  return value;
}

/** The exact bytes a writer stores for `value`: two-space JSON and a final newline, as UTF-8. */
export function serializeMetadata(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/**
 * Write `value` to `file` as the writers store it, after checking that its
 * exact serialized bytes fit the bound; nothing is written when they do not.
 * `options` pass to the write, such as `{ flag: 'wx' }`. Returns the byte count.
 */
export function writeMetadata(file, value, options = {}) {
  const bytes = serializeMetadata(value);
  if (bytes.length > METADATA_FILE_LIMIT)
    throw Object.assign(
      new Error(
        `${path.basename(file)} would hold ${bytes.length} bytes, more than the ${METADATA_FILE_LIMIT}-byte bound ` +
          `for parsed metadata, so it was not written: ${file}`,
      ),
      { code: METADATA_TOO_LARGE, file, bytes: bytes.length, limit: METADATA_FILE_LIMIT },
    );
  fs.writeFileSync(file, bytes, options);
  return bytes.length;
}

/**
 * Read `file` within the bound: `{ bytes, overflow: false }` with its bytes as
 * one buffer, or `{ bytes: null, overflow: true }` once more than the bound
 * has been read. At most `METADATA_FILE_LIMIT + 1` bytes are observed, and
 * nothing is converted or decoded here. The caller admits the
 * entry by type before calling; a read error is thrown as it occurs.
 */
export function readMetadata(file) {
  const descriptor = fs.openSync(file, 'r');
  try {
    const chunks = [];
    let total = 0;
    while (total <= METADATA_FILE_LIMIT) {
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK, METADATA_FILE_LIMIT + 1 - total));
      const count = fs.readSync(descriptor, chunk, 0, chunk.length, null);
      if (count === 0) return { bytes: Buffer.concat(chunks, total), overflow: false };
      chunks.push(chunk.subarray(0, count));
      total += count;
    }
    return { bytes: null, overflow: true };
  } finally {
    fs.closeSync(descriptor);
  }
}

/**
 * The value `file` holds, read within the bound and decoded by the shared
 * rule, as a tagged result its caller maps to its own refusal:
 * `{ kind: 'value', value, bytes }` with the exact bytes the value was
 * decoded from, `{ kind: 'too-large' }` when the file holds more than the
 * bound (nothing is decoded), `{ kind: 'undecodable', error }` with the
 * decoder's error, or `{ kind: 'unreadable', error }` with the read error as
 * it occurred. The caller admits the entry by type before calling.
 */
export function readMetadataValue(file) {
  let read;
  try {
    read = readMetadata(file);
  } catch (error) {
    return { kind: 'unreadable', error };
  }
  if (read.overflow) return { kind: 'too-large' };
  try {
    return { kind: 'value', value: decodeMetadata(read.bytes), bytes: read.bytes };
  } catch (error) {
    return { kind: 'undecodable', error };
  }
}
