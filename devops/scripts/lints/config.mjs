// Per-lint configuration: devops/scripts/<lint>.json, validated before use.

const SETTINGS = {
  'module-root-lint': [],
  'holding-pen-lint': ['maxConcerns', 'containerStems'],
  'no-plan-refs-lint': ['planWords', 'planRoots'],
  'no-external-refs-lint': [],
  'no-transcript-refs-lint': ['transcripts'],
  'no-finding-refs-lint': [],
};

// The shape checks the JSON readers of the lints share, each importing what it
// uses: the configuration reader here; the allowlist reader in
// `allowances.mjs` (`record`, `nonempty`, `pointerPart`); the package manifest
// reader in `javascript-files.mjs` (`record`); and the outcome report in
// `report.mjs` (`nonempty` only).
/** Whether `value` is a JSON object: not null, not an array. */
export const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** Whether `value` is a string with a character other than whitespace. */
export const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
/** `key` as one JSON Pointer segment, with `~` and `/` escaped. */
export const pointerPart = (key) => key.replaceAll('~', '~0').replaceAll('/', '~1');

// Portable, deliberately bounded glob syntax: *, ?, and whole-segment **.
// Accepting a richer dialect without implementing it would silently change scope.
function validGlob(value) {
  if (!nonempty(value) || /[\\[\]{}:]/u.test(value)) return false;
  return value
    .split('/')
    .every((part) => part !== '' && part !== '.' && part !== '..' && (!part.includes('**') || part === '**'));
}

// Lints whose rule no configuration may narrow: the only exclusions they accept
// are trees that are not authored here, verified by their own checks instead.
const FIXED_EXCLUSIONS = {
  'no-finding-refs-lint': ['tools/vendor/**', 'plugins/peer/**'],
};

function transcriptRoot(value) {
  if (!nonempty(value)) return null;
  const root = value.trim().replaceAll('\\', '/').replace(/\/+$/u, '');
  if (root.includes(':') || root.split('/').some((part) => !part || part === '.' || part === '..')) return null;
  return root;
}

/** Validate the configuration text of `lint` read from `file`; `text` is null when the file is absent. */
export function readLintConfig(lint, text, file) {
  const result = { config: { exclude: [] }, findings: [], complete: true };
  const add = (code, pointer, message) => result.findings.push({ code, path: file, line: 1, pointer, message });
  if (!Object.hasOwn(SETTINGS, lint)) {
    add('config-unknown-lint', '', `No configuration schema is registered for ${lint}; fields not validated.`);
    result.complete = false;
    return result;
  }
  if (text === null) return result;
  let source;
  try {
    source = JSON.parse(text);
  } catch (error) {
    add('config-parse-error', '', `Could not parse configuration: ${error.message}; fields not validated.`);
    result.complete = false;
    return result;
  }
  if (!record(source)) {
    add('config-invalid-value', '', 'Configuration must be a JSON object; field validation stopped.');
    result.complete = false;
    return result;
  }
  for (const key of Object.keys(source)) {
    if (!['exclude', ...SETTINGS[lint]].includes(key)) {
      add('config-unknown-key', `/${pointerPart(key)}`, `Unknown setting ${JSON.stringify(key)} for ${lint}.`);
    }
  }
  if (Object.hasOwn(source, 'exclude')) {
    if (!Array.isArray(source.exclude))
      add('config-invalid-value', '/exclude', 'Exclusions must be an array of {glob, reason} records.');
    else
      source.exclude.forEach((row, index) => {
        const pointer = `/exclude/${index}`;
        if (!record(row)) {
          add(
            'config-invalid-value',
            pointer,
            'Each exclusion must be a {glob, reason} record; its fields were not validated.',
          );
          return;
        }
        for (const key of Object.keys(row)) {
          if (!['glob', 'reason'].includes(key))
            add(
              'config-unknown-key',
              `${pointer}/${pointerPart(key)}`,
              `Unknown exclusion field ${JSON.stringify(key)}.`,
            );
        }
        const globOK = validGlob(row.glob);
        const reasonOK = nonempty(row.reason);
        if (!globOK)
          add(
            'exclusion-glob-invalid',
            `${pointer}/glob`,
            'Use a repository-relative forward-slash glob with *, ?, or whole-segment **; no bracket, brace, dot or empty segments.',
          );
        if (!reasonOK) add('exclusion-reason-missing', `${pointer}/reason`, 'An exclusion needs a nonempty reason.');
        const fixed = FIXED_EXCLUSIONS[lint];
        if (globOK && fixed && !fixed.includes(row.glob)) {
          add(
            'exclusion-not-permitted',
            `${pointer}/glob`,
            `${lint} accepts only the exclusions ${fixed.join(' and ')}; fix the content instead of excluding it.`,
          );
          return;
        }
        if (globOK && reasonOK) result.config.exclude.push({ glob: row.glob, reason: row.reason.trim() });
      });
  }
  for (const setting of SETTINGS[lint]) {
    if (!Object.hasOwn(source, setting)) continue;
    const value = source[setting];
    if (setting === 'maxConcerns') {
      if (!Number.isInteger(value) || value < 1)
        add('config-invalid-value', '/maxConcerns', 'maxConcerns must be a positive integer.');
      else result.config.maxConcerns = value;
      continue;
    }
    const transcript = setting === 'transcripts';
    const code = transcript ? 'transcript-root-invalid' : 'config-invalid-value';
    if (!Array.isArray(value)) {
      add(code, `/${setting}`, `${setting} must be an array of nonempty strings; entries were not validated.`);
      continue;
    }
    result.config[setting] = [];
    value.forEach((item, index) => {
      const normalized = transcript ? transcriptRoot(item) : nonempty(item) ? item.trim() : null;
      if (normalized === null) {
        add(
          code,
          `/${setting}/${index}`,
          transcript
            ? 'Name a nonempty repository-relative transcript root without dot segments.'
            : 'Use a nonempty string.',
        );
      } else result.config[setting].push(normalized);
    });
  }
  return result;
}
