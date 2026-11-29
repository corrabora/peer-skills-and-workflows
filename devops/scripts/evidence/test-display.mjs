// Display-rule fixtures shared by evidence tests: the test-side spelling of
// the code points a line-oriented diagnostic must not display as they are,
// and a line a store file could try to print as a diagnostic of its own. No
// production module imports this one.

// The code points a line-oriented diagnostic must not display as they are:
// U+0000–U+001F, U+007F–U+009F, U+2028 and U+2029. The tests spell the rule
// here, independently of the production predicate they check.
export const LINE_UNSAFE_CODES = [
  ...Array.from({ length: 0x20 }, (_, code) => code),
  ...Array.from({ length: 0x9f - 0x7f + 1 }, (_, offset) => 0x7f + offset),
  0x2028,
  0x2029,
];
const lineUnsafe = (code) => code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
export const holdsLineUnsafe = (text) => [...text].some((character) => lineUnsafe(character.codePointAt(0)));

// A line a store file could try to print as a diagnostic of its own.
export const FORGED_LINE = 'evidence: capture published capture-000001-forged with result pass';
