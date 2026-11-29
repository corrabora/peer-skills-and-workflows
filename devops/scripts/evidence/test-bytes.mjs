// Planted-byte fixtures shared by evidence tests: a buffer with chosen bytes
// in place of a marker, byte sequences that are not valid UTF-8, and a value
// whose serialized metadata holds an exact number of bytes. No production
// module imports this one.
import assert from 'node:assert/strict';
import { serializeMetadata } from './metadata-files.mjs';

/** `text` with the bytes of its `marker` replaced by `bytes`, as a buffer. */
export function withBytes(text, marker, bytes) {
  const whole = Buffer.from(text, 'utf8');
  const at = whole.indexOf(marker);
  assert.ok(at >= 0, `${marker} is in the text`);
  return Buffer.concat([whole.subarray(0, at), Buffer.from(bytes), whole.subarray(at + Buffer.byteLength(marker))]);
}

// Byte sequences that are not valid UTF-8, planted inside a string member of
// an otherwise well-formed file: an invalid byte, a truncated three-byte
// sequence and an overlong encoding of `/`.
export const INVALID_UTF8 = [
  ['an invalid byte', [0xff]],
  ['a truncated sequence', [0xe2, 0x82]],
  ['an overlong sequence', [0xc0, 0xaf]],
];

/**
 * A value whose two-space serialization plus final newline holds exactly
 * `bytes` UTF-8 bytes: `build(padding)` places a padding string, two-byte
 * characters included, where the value admits one. By default the value is
 * `{ padding }`.
 */
export function paddedTo(bytes, build = (padding) => ({ padding })) {
  const base = serializeMetadata(build('')).length;
  assert.ok(bytes >= base, `${bytes} bytes cannot hold the value`);
  const padded = build('é'.repeat(Math.floor((bytes - base) / 2)) + ' '.repeat((bytes - base) % 2));
  assert.equal(serializeMetadata(padded).length, bytes);
  return padded;
}
