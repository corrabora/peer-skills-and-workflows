// The names of the house lints, in the order the registry runs them. This
// module imports nothing, so the registry can list the lints without loading
// any of them, their parsers or the modules those need.

/** Every house lint's name; `collect.mjs` defines one lint under each. */
export const LINT_NAMES = Object.freeze([
  'module-root-lint',
  'holding-pen-lint',
  'no-plan-refs-lint',
  'no-external-refs-lint',
  'no-transcript-refs-lint',
  'no-finding-refs-lint',
]);
