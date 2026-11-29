// Source selection and package metadata shared by the JavaScript structure lints.
import { record } from './config.mjs';

export const JAVASCRIPT = /\.[cm]?js$/u;
/** Code of the finding for a package manifest that cannot be parsed as a JSON object. */
export const MANIFEST_PARSE_ERROR = 'manifest-parse-error';
const TEST_TREES = new Set(['test', 'tests', '__tests__', 'benches']);
/** Whether a forward-slash `file` path has a directory named `test`, `tests`, `__tests__` or `benches`. */
export const inTestTree = (file) => file.split('/').some((part) => TEST_TREES.has(part));
/** The directory part of a forward-slash `file` path: everything before its last `/`, or '' at the root. */
export const directoryOf = (file) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');

/** Package directory -> parsed manifest, or null when dependent analysis cannot proceed. */
export function readPackageManifests(files, readText, outcome) {
  const packages = new Map();
  for (const file of [...files].filter((name) => /(?:^|\/)package\.json$/u.test(name)).sort()) {
    if (inTestTree(file)) continue;
    const text = readText(file);
    let manifest = null;
    if (text !== null) {
      try {
        manifest = JSON.parse(text);
        if (!record(manifest)) throw new TypeError('the manifest is not a JSON object');
      } catch (error) {
        outcome.findings.push({ code: MANIFEST_PARSE_ERROR, path: file, line: 1, message: error.message });
        manifest = null;
      }
    }
    packages.set(directoryOf(file), manifest);
  }
  return packages;
}

/** Explicit modes for .mjs/.cjs; nearest package type for .js; null when that package is unreadable. */
export function moduleType(file, packages) {
  if (file.endsWith('.mjs')) return 'module';
  if (file.endsWith('.cjs')) return 'commonjs';
  for (let directory = directoryOf(file); ; directory = directoryOf(directory)) {
    if (packages.has(directory)) {
      const manifest = packages.get(directory);
      if (manifest === null) return null;
      return manifest.type === 'module' ? 'module' : 'commonjs';
    }
    if (directory === '') return 'commonjs';
  }
}
