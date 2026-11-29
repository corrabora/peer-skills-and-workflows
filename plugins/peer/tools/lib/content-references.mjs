// The single definition of references repository content must not carry,
// shared by the content lint and the commit-message validator.

const RULES = [
  {
    code: 'dev-machine-path',
    pattern: /(?:^|[\s"'`(<,=])((?:\/Users\/|\/home\/|\/Volumes\/|\/private\/var\/folders\/)[^\s"'`)\]>]+)/gu,
    message: 'absolute dev-machine path',
  },
  {
    code: 'windows-user-profile',
    pattern: /([a-z]:[\\/]+users[\\/]+[a-z0-9._-]+)/giu,
    message: 'home location naming an account',
  },
  {
    code: 'tilde-account',
    pattern: /(~[a-z][a-z0-9._-]*\/)/giu,
    message: 'home location naming an account',
  },
  {
    code: 'flattened-home-slug',
    pattern: /(?:^|[\s"'`(<,=])(-(?:users|home)-[a-z0-9._]+-)/giu,
    message: 'home location naming an account',
  },
];

/** Codes of the machine-local rules, for callers that classify their findings. */
export const MACHINE_LOCAL_CODES = Object.freeze(RULES.map(({ code }) => code));

// A path-shaped token: at least one directory separator and a file extension.
// Capture group 1 is the path. Bare words, URLs and extensionless directory
// names are not considered, so ordinary prose does not match. The expression
// is global and so carries a search position; it stays private so no caller
// shares that state.
const PATH_TOKEN = /(?:^|[\s"'`(<,=])((?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+\.[A-Za-z0-9]+)/gu;

/**
 * Every path-shaped token in `text`, as `matchAll` matches whose capture
 * group 1 is the path. Each call iterates on its own, independent of any
 * other iteration, finished or not.
 */
export function pathTokens(text) {
  return text.matchAll(PATH_TOKEN);
}

/** Blank public URL spans without changing source offsets. */
export function maskPublicUrls(text) {
  return text.replace(/https?:\/\/[^\s)\]"'`>]+/gu, (url) => ' '.repeat(url.length));
}

/** Machine-local references in `text`, one finding per match. */
export function findMachineLocalReferences(text) {
  const findings = [];
  text.split(/\r?\n/u).forEach((raw, index) => {
    const masked = maskPublicUrls(raw);
    const onLine = [];
    for (const rule of RULES) {
      for (const match of masked.matchAll(rule.pattern)) {
        const excerpt = match[1];
        onLine.push({
          column: match.index + match[0].indexOf(excerpt),
          finding: { code: rule.code, line: index + 1, excerpt, message: rule.message },
        });
      }
    }
    findings.push(...onLine.sort((a, b) => a.column - b.column).map(({ finding }) => finding));
  });
  return findings;
}
