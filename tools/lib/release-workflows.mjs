// Fail-closed helpers for the PR release-parity gate and the post-merge
// GitHub Release workflow. Both accept injectable command runners so every
// branch (comparison failure, clean skip, reused URL digest mutation, hosted
// release asset verification, release lookup failure, matching-tag recovery
// and conflicting tag) is locally testable.

import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  ARCHIVE_CATALOGS,
  ARCHIVE_REPOSITORY,
  archiveFileName,
  parseArchiveReleaseUrl,
  SEMVER,
  VERSIONED_MANIFESTS,
} from './plugin-archive-format.mjs';
import { checkReleaseParity } from './plugin-archive.mjs';

export const RELEASE_WATCHED_PATHS = Object.freeze([...ARCHIVE_CATALOGS, ...VERSIONED_MANIFESTS]);
/** Maximum archive payload accepted by the hosted binary asset fallback (64 MiB). */
export const MAX_ARCHIVE_DOWNLOAD_BYTES = 64 * 1024 * 1024;
const COMMIT_SHA = /^[0-9a-f]{40}$/i;
const GITHUB_ASSET_SHA256 = /^sha256:([0-9a-f]{64})$/i;

function defaultRunGit(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return {
    status: result.status,
    signal: result.signal ?? null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ?? null,
  };
}

function defaultRunGh(args, cwd) {
  const result = spawnSync('gh', args, { cwd, encoding: 'utf8' });
  return {
    status: result.status,
    signal: result.signal ?? null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ?? null,
  };
}

function defaultRunGhBytes(args, cwd, { maxBuffer = MAX_ARCHIVE_DOWNLOAD_BYTES } = {}) {
  const result = spawnSync('gh', args, { cwd, encoding: null, maxBuffer });
  return {
    status: result.status,
    signal: result.signal ?? null,
    stdout: Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.alloc(0),
    stderr: Buffer.isBuffer(result.stderr) ? result.stderr.toString('utf8') : String(result.stderr ?? ''),
    error: result.error ?? null,
  };
}

function commandFailureDetail(result) {
  if (result.error) return result.error.message;
  if (result.signal) return `terminated by signal ${result.signal}`;
  const rawStdout = Buffer.isBuffer(result.stdout) ? result.stdout.toString('utf8') : (result.stdout ?? '');
  const detail = (result.stderr || rawStdout).trim();
  return detail || `exit code ${result.status}`;
}

function readCatalogArchiveSource(rawJson, label) {
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    throw new Error(`${label}: invalid JSON (${error.message})`, { cause: error });
  }
  const source = parsed?.plugins?.[0]?.source;
  if (
    source &&
    typeof source === 'object' &&
    !Array.isArray(source) &&
    typeof source.url === 'string' &&
    typeof source.sha256 === 'string'
  ) {
    return { url: source.url, sha256: source.sha256 };
  }
  return null;
}

/** Parse `gh api -i` output into `{ statusCode, body }`, or `null` if no HTTP response was returned. */
export function parseGhApiResponse(stdout) {
  const match = /^HTTP\/[0-9.]+\s+(\d{3})\b/m.exec(stdout);
  if (!match) return null;
  const statusCode = Number(match[1]);
  const separator = stdout.indexOf('\r\n\r\n');
  const lfSeparator = stdout.indexOf('\n\n');
  let body = '';
  if (separator >= 0 && (lfSeparator < 0 || separator < lfSeparator)) body = stdout.slice(separator + 4);
  else if (lfSeparator >= 0) body = stdout.slice(lfSeparator + 2);
  return { statusCode, body };
}

function queryGhJson({ endpoint, cwd, runGh }) {
  const result = runGh(['api', '-i', endpoint], cwd);
  if (result.error) {
    throw new Error(`GitHub API process error for ${endpoint}: ${result.error.message}`);
  }
  if (result.signal) {
    throw new Error(`GitHub API command terminated by signal ${result.signal} for ${endpoint}`);
  }
  const parsed = parseGhApiResponse(result.stdout);
  if (!parsed) {
    throw new Error(`GitHub API lookup failed for ${endpoint}: ${commandFailureDetail(result)}`);
  }
  if (parsed.statusCode === 404) {
    let payload;
    try {
      payload = JSON.parse(parsed.body);
    } catch {
      payload = null;
    }
    if (payload?.message === 'Not Found') {
      return { found: false, statusCode: 404, data: payload };
    }
    throw new Error(`unconfirmed 404 response for ${endpoint}: ${parsed.body.trim() || commandFailureDetail(result)}`);
  }
  if (result.status !== 0 || parsed.statusCode < 200 || parsed.statusCode >= 300) {
    throw new Error(`GitHub API HTTP ${parsed.statusCode} for ${endpoint}: ${commandFailureDetail(result)}`);
  }
  let data;
  try {
    data = JSON.parse(parsed.body);
  } catch (error) {
    throw new Error(`invalid JSON from GitHub API for ${endpoint}: ${error.message}`, { cause: error });
  }
  return { found: true, statusCode: parsed.statusCode, data };
}

function verifyPublishedReleaseAsset({
  version,
  expectedSha256,
  repository,
  sourceRoot,
  runGh,
  runGhBytes,
  maxArchiveBytes,
}) {
  const tag = `v${version}`;
  const assetName = archiveFileName(version);
  const release = queryGhJson({
    endpoint: `repos/${repository}/releases/tags/${encodeURIComponent(tag)}`,
    cwd: sourceRoot,
    runGh,
  });
  if (!release.found) return; // Confirmed absent on GitHub; existing parity checks apply.

  const assets = Array.isArray(release.data?.assets) ? release.data.assets : [];
  const asset = assets.find((entry) => entry && entry.name === assetName);
  if (!asset) {
    throw new Error(`published release ${tag} has no verifiable archive asset '${assetName}'`);
  }

  let publishedSha = null;
  if (typeof asset.digest === 'string') {
    const match = GITHUB_ASSET_SHA256.exec(asset.digest.trim());
    if (match) publishedSha = match[1].toLowerCase();
  }

  if (publishedSha === null) {
    if (typeof asset.id !== 'number' || !Number.isInteger(asset.id)) {
      throw new Error(`published release ${tag} asset '${assetName}' has no verifiable sha256 digest or asset id`);
    }
    const download = runGhBytes(
      ['api', '-H', 'Accept: application/octet-stream', `repos/${repository}/releases/assets/${asset.id}`],
      sourceRoot,
      { maxBuffer: maxArchiveBytes },
    );
    if (download.error || download.signal || download.status !== 0 || download.stdout.length === 0) {
      throw new Error(
        `unable to verify published release ${tag} asset '${assetName}': ${commandFailureDetail(download)}`,
      );
    }
    if (download.stdout.length > maxArchiveBytes) {
      throw new Error(`published release ${tag} asset '${assetName}' exceeds ${maxArchiveBytes}-byte download limit`);
    }
    publishedSha = crypto.createHash('sha256').update(download.stdout).digest('hex');
  }

  if (publishedSha !== expectedSha256.toLowerCase()) {
    throw new Error(
      `published release ${tag} asset '${assetName}' has sha256 '${publishedSha}', ` +
        `refusing catalog pin '${expectedSha256}'`,
    );
  }
}

/**
 * Verify release archive parity on pull requests:
 * 1. Check `git diff --name-only` exit status before reading output; skip only
 *    on a successful empty diff of watched release paths.
 * 2. When release paths changed, reject any catalog that changes `sha256` while
 *    reusing the exact archive URL already pinned at `baseSha` (allowing
 *    bootstrap when no prior archive pin existed, unchanged pins, and new
 *    version URLs).
 * 3. Perform a read-only GitHub lookup of the target release version's
 *    published asset identity, refusing a digest mismatch, a published release
 *    without a verifiable matching asset, or an indeterminate lookup, while
 *    letting confirmed absence continue.
 * 4. Enforce exact rebuilt-archive parity against the current catalogs.
 */
export function checkReleasePr({
  sourceRoot,
  baseSha,
  headRef = 'HEAD',
  repository = ARCHIVE_REPOSITORY,
  runGit = defaultRunGit,
  runGh = defaultRunGh,
  runGhBytes = defaultRunGhBytes,
  maxArchiveBytes = MAX_ARCHIVE_DOWNLOAD_BYTES,
  checkParity = checkReleaseParity,
  out,
}) {
  if (typeof baseSha !== 'string' || baseSha.trim() === '') {
    out.error('FAIL    release PR check: base commit SHA is required');
    return false;
  }

  const diff = runGit(['diff', '--name-only', `${baseSha}...${headRef}`, '--', ...RELEASE_WATCHED_PATHS], sourceRoot);
  if (diff.error || diff.status !== 0) {
    out.error(`FAIL    release PR check: git diff failed: ${commandFailureDetail(diff)}`);
    return false;
  }

  const changed = diff.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (changed.length === 0) {
    out.info('ok      no release catalog or manifest paths changed; skipping release parity check');
    return true;
  }

  try {
    const pinnedTargets = new Map();
    for (const relative of ARCHIVE_CATALOGS) {
      const currentFile = path.join(sourceRoot, ...relative.split('/'));
      const currentSource = readCatalogArchiveSource(fs.readFileSync(currentFile, 'utf8'), relative);

      const existsAtBase = runGit(['ls-tree', '-r', '--name-only', baseSha, '--', relative], sourceRoot);
      if (existsAtBase.error || existsAtBase.status !== 0) {
        throw new Error(`unable to inspect base ${relative}: ${commandFailureDetail(existsAtBase)}`);
      }
      const listed = existsAtBase.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (listed.length > 0 && currentSource !== null) {
        const baseContent = runGit(['show', `${baseSha}:${relative}`], sourceRoot);
        if (baseContent.error || baseContent.status !== 0) {
          throw new Error(`unable to read base ${relative}: ${commandFailureDetail(baseContent)}`);
        }
        const baseSource = readCatalogArchiveSource(baseContent.stdout, `${baseSha}:${relative}`);
        if (baseSource !== null && currentSource.url === baseSource.url && currentSource.sha256 !== baseSource.sha256) {
          throw new Error(
            `${relative}: archive sha256 changed from '${baseSource.sha256}' to '${currentSource.sha256}' ` +
              `while reusing existing release URL '${currentSource.url}'; bump version to publish a new archive`,
          );
        }
      }

      if (currentSource !== null) {
        const parsedUrl = parseArchiveReleaseUrl(currentSource.url, repository);
        if (parsedUrl !== null) {
          const key = `${parsedUrl.version}:${currentSource.sha256.toLowerCase()}`;
          pinnedTargets.set(key, { version: parsedUrl.version, expectedSha256: currentSource.sha256 });
        }
      }
    }

    for (const target of pinnedTargets.values()) {
      verifyPublishedReleaseAsset({
        version: target.version,
        expectedSha256: target.expectedSha256,
        repository,
        sourceRoot,
        runGh,
        runGhBytes,
        maxArchiveBytes,
      });
    }
  } catch (error) {
    out.error(`FAIL    release PR check: ${error.message}`);
    return false;
  }

  return checkParity({ sourceRoot, repository, out });
}

function resolveTagCommit({ tagData, repository, cwd, runGh }) {
  let current = tagData?.object;
  const seen = new Set();
  for (let depth = 0; depth < 8; depth += 1) {
    if (!current || typeof current.type !== 'string' || typeof current.sha !== 'string') {
      throw new Error('GitHub tag ref response is missing object type or sha');
    }
    if (current.type === 'commit') return current.sha;
    if (current.type !== 'tag') {
      throw new Error(`existing tag points to unsupported Git object type '${current.type}'`);
    }
    if (seen.has(current.sha)) throw new Error(`annotated tag dereference cycle at ${current.sha}`);
    seen.add(current.sha);
    const tagObject = queryGhJson({
      endpoint: `repos/${repository}/git/tags/${current.sha}`,
      cwd,
      runGh,
    });
    if (!tagObject.found) {
      throw new Error(`annotated tag object ${current.sha} was not found`);
    }
    current = tagObject.data?.object;
  }
  throw new Error('annotated tag nesting exceeded limit');
}

/**
 * Fail-closed release-state check before publication:
 * - Proceeds to publish only on confirmed HTTP 404 release absence.
 * - Stops on any lookup error (non-404 status, network/auth/CLI error).
 * - When the release is absent, checks whether `refs/tags/v<version>` already
 *   exists: permits same-target recovery when it resolves to `expectedSha` and
 *   fails when it points to any other commit.
 */
export function checkReleaseState({
  sourceRoot,
  expectedSha,
  repository = ARCHIVE_REPOSITORY,
  runGh = defaultRunGh,
  out,
}) {
  try {
    if (typeof expectedSha !== 'string' || !COMMIT_SHA.test(expectedSha)) {
      throw new Error(`expected commit SHA must be a 40-hex Git commit id, got '${expectedSha}'`);
    }
    const manifestPath = path.join(sourceRoot, '.antigravity-plugin', 'plugin.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (typeof manifest.version !== 'string' || !SEMVER.test(manifest.version)) {
      throw new Error(`.antigravity-plugin/plugin.json: version must be a valid semver string`);
    }
    const version = manifest.version;
    const tag = `v${version}`;
    const assetName = archiveFileName(version);

    const release = queryGhJson({
      endpoint: `repos/${repository}/releases/tags/${encodeURIComponent(tag)}`,
      cwd: sourceRoot,
      runGh,
    });
    if (release.found) {
      out.info(`ok      release ${tag} already published; skipping.`);
      return { ok: true, published: true, version, tag, assetName, tagState: 'published' };
    }

    const tagRef = queryGhJson({
      endpoint: `repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`,
      cwd: sourceRoot,
      runGh,
    });
    if (!tagRef.found) {
      out.info(`ok      release ${tag} and tag ${tag} are absent; ready to publish ${expectedSha}`);
      return { ok: true, published: false, version, tag, assetName, tagState: 'absent' };
    }

    const tagCommit = resolveTagCommit({ tagData: tagRef.data, repository, cwd: sourceRoot, runGh });
    if (tagCommit.toLowerCase() !== expectedSha.toLowerCase()) {
      throw new Error(
        `tag ${tag} already exists and points to ${tagCommit}, expected validated build commit ${expectedSha}`,
      );
    }
    out.info(
      `ok      release ${tag} is absent and existing tag ${tag} matches ${expectedSha}; same-target recovery permitted`,
    );
    return { ok: true, published: false, version, tag, assetName, tagState: 'matches-target' };
  } catch (error) {
    out.error(`FAIL    release state check: ${error.message}`);
    return { ok: false, published: null, version: null, tag: null, assetName: null, tagState: 'error' };
  }
}
