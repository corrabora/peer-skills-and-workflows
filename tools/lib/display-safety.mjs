// The one rule for which characters a line-oriented diagnostic must not
// display as they are. Every diagnostic that shows stored or decoded text
// judges each character by it, whether it escapes the character or refuses
// the text.

/**
 * Whether the Unicode code point `code` must not be displayed in a
 * line-oriented diagnostic: a C0 control (U+0000–U+001F), DEL or a C1 control
 * (U+007F–U+009F), or the line and paragraph separators (U+2028, U+2029).
 * These exact code points are the rule; a Unicode category would admit or
 * refuse a different set.
 */
export function isLineUnsafe(code) {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
}

const SHORT_ESCAPES = { '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/**
 * `text` as one displayable line: LF, CR and TAB display as `\n`, `\r` and
 * `\t`, and every other line-unsafe code point as a lowercase `\uXXXX`.
 * Backslashes, quotes and ordinary Unicode are left as they are, so native
 * path spelling is unchanged and the display is not a reversible encoding: a
 * literal `\n` in stored text looks the same as an escaped line break. This is
 * a display rule only; the stored text and the values a command returns keep
 * their bytes.
 */
export function singleLine(text) {
  let displayed = '';
  for (const character of text) {
    const code = character.codePointAt(0);
    displayed += isLineUnsafe(code)
      ? (SHORT_ESCAPES[character] ?? `\\u${code.toString(16).padStart(4, '0')}`)
      : character;
  }
  return displayed;
}
