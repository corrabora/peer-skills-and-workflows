// Lower-level format and release-URL primitives shared by plugin package
// validation, deterministic archive building and release workflow gates.

export const ARCHIVE_REPOSITORY = 'corrabora/peer-skills-and-workflows';
export const ARCHIVE_PREFIX = 'peer';
// Full-string SemVer 2.0.0 grammar (no leading zeros on numeric core or
// prerelease identifiers, no empty dot-separated prerelease/build segments;
// build metadata identifiers may carry leading zeros).
export const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
export const SHA256_HEX = /^[0-9a-f]{64}$/;

export const ARCHIVE_CATALOGS = Object.freeze([
  '.antigravity-plugin/marketplace.json',
  '.claude-plugin/marketplace.json',
]);

export const VERSIONED_MANIFESTS = Object.freeze(['.antigravity-plugin/plugin.json', '.claude-plugin/plugin.json']);

export function archiveFileName(version) {
  return `${ARCHIVE_PREFIX}-v${version}.zip`;
}

export function archiveReleaseUrl(version, repository = ARCHIVE_REPOSITORY) {
  return `https://github.com/${repository}/releases/download/v${version}/${archiveFileName(version)}`;
}

/** Parse a GitHub Release archive URL for this repository, returning `{ version }` or null. */
export function parseArchiveReleaseUrl(url, repository = ARCHIVE_REPOSITORY) {
  if (typeof url !== 'string') return null;
  const prefix = `https://github.com/${repository}/releases/download/v`;
  if (!url.startsWith(prefix)) return null;
  const rest = url.slice(prefix.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return null;
  const version = rest.slice(0, slash);
  const file = rest.slice(slash + 1);
  if (!SEMVER.test(version) || file !== archiveFileName(version)) return null;
  return { version };
}
