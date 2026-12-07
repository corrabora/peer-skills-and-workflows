// Deterministic release-archive builder and release-parity verifier for the
// generated `plugins/peer` payload. Uses Node built-ins only so archiving adds
// zero runtime or authoring dependencies and produces byte-identical ZIP output
// across platforms.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { canonical, canonicalLocation, isWithin } from './paths.mjs';
import {
  ARCHIVE_CATALOGS,
  ARCHIVE_PREFIX,
  ARCHIVE_REPOSITORY,
  archiveFileName,
  archiveReleaseUrl,
  SEMVER,
  VERSIONED_MANIFESTS,
} from './plugin-archive-format.mjs';
import { checkPluginPackage } from './plugin-package.mjs';
import { checkPluginPayload, PAYLOAD_DIRECTORY } from './plugin-payload.mjs';

// Private package-owned POSIX relative paths inside `plugins/peer` that receive
// executable mode (`0o100755`) in the deterministic ZIP archive, independently
// of checkout filesystem mode bits on macOS, Linux or Windows.
const ARCHIVE_EXECUTABLES = new Set(['tools/vendor/node_modules/yaml/bin.mjs']);

// DOS 1980-01-01 00:00:00 (fixed timestamp for deterministic ZIP headers).
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const UTF8_FLAG = 0x0800;
const VERSION_MADE_BY_UNIX = (3 << 8) | 20;
const VERSION_NEEDED = 20;

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    table[i] = crc >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const raw = entry.data;
    const checksum = crc32(raw);
    let method = 0;
    let body = raw;
    if (!entry.isDirectory && raw.length > 0) {
      const deflated = zlib.deflateRawSync(raw, { level: 9 });
      if (deflated.length < raw.length) {
        method = 8;
        body = deflated;
      }
    }

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(VERSION_NEEDED, 4);
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(VERSION_MADE_BY_UNIX, 4);
    central.writeUInt16LE(VERSION_NEEDED, 6);
    central.writeUInt16LE(UTF8_FLAG, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    const unixMode = entry.isDirectory ? 0o040755 : entry.executable ? 0o100755 : 0o100644;
    central.writeUInt32LE((unixMode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);

    offset += local.length + nameBytes.length + body.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, eocd]);
}

function readReleaseVersion(payloadRoot) {
  const versions = new Map();
  for (const relative of VERSIONED_MANIFESTS) {
    const file = path.join(payloadRoot, ...relative.split('/'));
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof manifest.version !== 'string' || !SEMVER.test(manifest.version)) {
      throw new Error(`${PAYLOAD_DIRECTORY}/${relative}: version must be a valid semver string`);
    }
    versions.set(relative, manifest.version);
  }
  const unique = new Set(versions.values());
  if (unique.size !== 1) {
    const summary = [...versions.entries()].map(([file, ver]) => `${file}=${ver}`).join(', ');
    throw new Error(`archive manifest versions differ: ${summary}`);
  }
  return [...unique][0];
}

function fileIdentityKey(stat) {
  if (!stat || stat.dev === undefined || stat.ino === undefined || stat.ino === 0) return null;
  return `${stat.dev}:${stat.ino}`;
}

function collectPayloadEntries(payloadRoot) {
  const entries = [{ name: `${ARCHIVE_PREFIX}/`, isDirectory: true, executable: false, data: Buffer.alloc(0) }];
  const seenFiles = new Set();
  const fileIds = new Set();
  const visit = (relative) => {
    const full = relative ? path.join(payloadRoot, ...relative.split('/')) : payloadRoot;
    const names = fs.readdirSync(full).sort(byCodeUnit);
    for (const name of names) {
      const childRel = relative ? `${relative}/${name}` : name;
      const childFull = path.join(full, name);
      const stat = fs.lstatSync(childFull);
      if (stat.isDirectory()) {
        entries.push({
          name: `${ARCHIVE_PREFIX}/${childRel}/`,
          isDirectory: true,
          executable: false,
          data: Buffer.alloc(0),
        });
        visit(childRel);
      } else if (stat.isFile()) {
        seenFiles.add(childRel);
        const id = fileIdentityKey(stat);
        if (id !== null) fileIds.add(id);
        entries.push({
          name: `${ARCHIVE_PREFIX}/${childRel}`,
          isDirectory: false,
          executable: ARCHIVE_EXECUTABLES.has(childRel),
          data: fs.readFileSync(childFull),
        });
      } else {
        throw new Error(`${PAYLOAD_DIRECTORY}/${childRel} is not a regular file or directory; archive refused`);
      }
    }
  };
  visit('');
  for (const expectedExecutable of ARCHIVE_EXECUTABLES) {
    if (!seenFiles.has(expectedExecutable)) {
      throw new Error(`${PAYLOAD_DIRECTORY}/${expectedExecutable} declared executable is missing from payload`);
    }
  }
  return { entries, fileIds };
}

function buildVerifiedArchive(sourceRoot) {
  const payloadErrors = [];
  const payloadOk = checkPluginPayload({
    sourceRoot,
    out: { info() {}, error: (line) => payloadErrors.push(line) },
  });
  if (!payloadOk) {
    throw new Error(payloadErrors.join('\n') || `${PAYLOAD_DIRECTORY} failed payload parity check`);
  }
  const packageErrors = [];
  const packageOk = checkPluginPackage({
    sourceRoot,
    out: { info() {}, error: (line) => packageErrors.push(line) },
  });
  if (!packageOk) {
    throw new Error(packageErrors.join('\n') || `${PAYLOAD_DIRECTORY} failed structural package validation`);
  }
  const payloadRoot = path.join(sourceRoot, ...PAYLOAD_DIRECTORY.split('/'));
  const version = readReleaseVersion(payloadRoot);
  const { entries, fileIds } = collectPayloadEntries(payloadRoot);
  const bytes = encodeZip(entries);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  return { bytes, sha256, version, fileName: archiveFileName(version), entries: entries.length, fileIds };
}

/**
 * Build the deterministic ZIP archive of `plugins/peer` in memory after
 * verifying both payload parity and structural package validity. Returns
 * `{ bytes, sha256, version, fileName, entries }`.
 */
export function buildPluginArchiveBytes(sourceRoot) {
  const { bytes, sha256, version, fileName, entries } = buildVerifiedArchive(sourceRoot);
  return { bytes, sha256, version, fileName, entries };
}

function deepestExistingAncestor(target) {
  let current = target;
  for (;;) {
    const real = canonical(current);
    if (real !== null) return real;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function caseFoldPath(target) {
  // Unicode canonical normalization followed by lower->upper->lower full case
  // folding collapses case-equivalent spellings such as Greek Σ/σ/ς, sharp-s
  // ß/ẞ/SS and Kelvin K without relying on unrelated directory entries.
  return target.normalize('NFC').toLowerCase().toUpperCase().toLowerCase().normalize('NFC');
}

// Conservative default sensitivity callback: returns `null` (unproved) so
// screened absent case- or normalization-equivalent destination pairs fail
// closed before creating any output or parent directory.
const unprovedDestinationSensitivity = () => null;

function preflightOutputFile(payloadCanonical, payloadFileIds, rawOutFile, label) {
  const resolved = path.resolve(rawOutFile);
  let stat = null;
  try {
    stat = fs.lstatSync(resolved);
  } catch (error) {
    if (error.code === 'ENOTDIR') {
      throw new Error(`${label} has a non-directory ancestor: ${rawOutFile}`, { cause: error });
    }
    if (error.code !== 'ENOENT') throw error;
  }
  let ancestor;
  if (stat !== null) {
    if (stat.isSymbolicLink()) {
      throw new Error(`${label} must not be a symlink: ${rawOutFile}`);
    }
    if (!stat.isFile()) {
      throw new Error(`${label} must be a regular file: ${rawOutFile}`);
    }
    const id = fileIdentityKey(stat);
    if (id !== null && payloadFileIds.has(id)) {
      throw new Error(`${label} must not share file identity with a ${PAYLOAD_DIRECTORY} file: ${rawOutFile}`);
    }
    ancestor = canonical(path.dirname(resolved));
  } else {
    ancestor = deepestExistingAncestor(path.dirname(resolved));
    if (ancestor !== null && !fs.statSync(ancestor).isDirectory()) {
      throw new Error(`${label} has a non-directory ancestor: ${rawOutFile}`);
    }
  }

  const canonicalTarget = canonicalLocation(resolved);
  if (isWithin(payloadCanonical, canonicalTarget)) {
    throw new Error(`${label} must not lie inside ${PAYLOAD_DIRECTORY}: ${rawOutFile}`);
  }
  return { raw: rawOutFile, resolved, canonical: canonicalTarget, stat, ancestor };
}

function validateDestinationPair(first, second, isDestinationCaseSensitive, isDestinationNormalizationSensitive) {
  const firstId = fileIdentityKey(first.stat);
  const secondId = fileIdentityKey(second.stat);
  if (first.canonical === second.canonical || (firstId !== null && secondId !== null && firstId === secondId)) {
    throw new Error(`archive and checksum output paths must be distinct: ${first.raw} and ${second.raw}`);
  }
  if (isWithin(first.canonical, second.canonical) || isWithin(second.canonical, first.canonical)) {
    throw new Error(
      `archive and checksum output paths must not be ancestor and descendant: ${first.raw} and ${second.raw}`,
    );
  }

  const nfcFirst = first.canonical.normalize('NFC');
  const nfcSecond = second.canonical.normalize('NFC');
  const normEquivalent = nfcFirst === nfcSecond;
  const normAncestor = !normEquivalent && (isWithin(nfcFirst, nfcSecond) || isWithin(nfcSecond, nfcFirst));
  if (normEquivalent || normAncestor) {
    const bothDistinctInodes = normEquivalent && firstId !== null && secondId !== null && firstId !== secondId;
    if (!bothDistinctInodes) {
      const firstNorm = isDestinationNormalizationSensitive(first.ancestor);
      const secondNorm =
        first.ancestor === second.ancestor ? firstNorm : isDestinationNormalizationSensitive(second.ancestor);
      if (firstNorm !== true || secondNorm !== true) {
        const relation = normEquivalent
          ? 'differ only by Unicode normalization'
          : 'have a Unicode-normalization ancestor/descendant conflict';
        throw new Error(
          `archive and checksum output paths ${relation} and cannot be proven distinct on this destination: ` +
            `${first.raw} and ${second.raw}; choose names that differ beyond Unicode normalization`,
        );
      }
    }
  }

  const foldedFirst = caseFoldPath(first.canonical);
  const foldedSecond = caseFoldPath(second.canonical);
  const caseEquivalent = foldedFirst === foldedSecond;
  const caseAncestor = !caseEquivalent && (isWithin(foldedFirst, foldedSecond) || isWithin(foldedSecond, foldedFirst));
  if (!caseEquivalent && !caseAncestor) return;

  // Both existing regular files with distinct dev:ino are already proven distinct.
  if (caseEquivalent && firstId !== null && secondId !== null && firstId !== secondId) return;

  const firstSensitive = isDestinationCaseSensitive(first.ancestor);
  const secondSensitive =
    first.ancestor === second.ancestor ? firstSensitive : isDestinationCaseSensitive(second.ancestor);
  if (firstSensitive === true && secondSensitive === true) return;

  const relation = caseEquivalent ? 'differ only by letter case' : 'have a case-only ancestor/descendant conflict';
  throw new Error(
    `archive and checksum output paths ${relation} and cannot be proven distinct on this destination: ` +
      `${first.raw} and ${second.raw}; choose names that differ by more than case`,
  );
}

/**
 * Build and write the deterministic plugin archive (and optional SHA256SUMS file).
 *
 * Optional `isDestinationCaseSensitive` and `isDestinationNormalizationSensitive`
 * callbacks each receive their destination's deepest existing canonical ancestor
 * directory. Returning `true` asserts that the applicable case or Unicode
 * normalization distinction holds for that ancestor directory and every
 * directory created below it, covering the full missing suffix of the requested
 * path. Callbacks must return `null` when that full-suffix distinction is
 * unproved (the default returns `null` so screened absent pairs fail closed;
 * existing regular files with distinct device/inode identities remain allowed).
 */
export function writePluginArchive({
  sourceRoot,
  outFile,
  sumsFile = null,
  fsOps = fs,
  isDestinationCaseSensitive = unprovedDestinationSensitivity,
  isDestinationNormalizationSensitive = unprovedDestinationSensitivity,
}) {
  const built = buildVerifiedArchive(sourceRoot);
  const payloadCanonical = canonicalLocation(path.join(sourceRoot, ...PAYLOAD_DIRECTORY.split('/')));
  const effectiveOut = outFile ?? path.resolve(sourceRoot, built.fileName);

  // Preflight every effective destination together before creating directories or writing files.
  const outTarget = preflightOutputFile(payloadCanonical, built.fileIds, effectiveOut, 'archive output path');
  const sumsTarget =
    sumsFile !== null ? preflightOutputFile(payloadCanonical, built.fileIds, sumsFile, 'checksum output path') : null;
  if (sumsTarget !== null) {
    validateDestinationPair(outTarget, sumsTarget, isDestinationCaseSensitive, isDestinationNormalizationSensitive);
  }

  fsOps.mkdirSync(path.dirname(outTarget.resolved), { recursive: true });
  fsOps.writeFileSync(outTarget.resolved, built.bytes);

  let writtenSums = null;
  if (sumsTarget !== null) {
    try {
      fsOps.mkdirSync(path.dirname(sumsTarget.resolved), { recursive: true });
      fsOps.writeFileSync(sumsTarget.resolved, `${built.sha256}  ${path.basename(outTarget.resolved)}\n`);
    } catch (error) {
      throw new Error(
        `failed writing checksum file ${sumsTarget.resolved} (${error.message}); archive already written to ${outTarget.resolved}`,
        { cause: error },
      );
    }
    writtenSums = sumsTarget.resolved;
  }
  return {
    outFile: outTarget.resolved,
    sumsFile: writtenSums,
    fileName: built.fileName,
    version: built.version,
    sha256: built.sha256,
    size: built.bytes.length,
    entries: built.entries,
  };
}

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function readBytesOrError(fsOps, file) {
  try {
    return { ok: true, bytes: Buffer.from(fsOps.readFileSync(file)) };
  } catch (error) {
    return { ok: false, error };
  }
}

function cleanupRecoveryDir(fsOps, recoveryDir) {
  if (!recoveryDir) return { removed: true, dir: null, error: null };
  try {
    fsOps.rmSync(recoveryDir, { recursive: true, force: true });
    return { removed: true, dir: recoveryDir, error: null };
  } catch (error) {
    return { removed: false, dir: recoveryDir, error };
  }
}

/**
 * Update every archive-backed marketplace catalog with the current verified
 * payload's URL and SHA-256. Requires a caller-supplied `out` reporter with a
 * callable `error` method, throwing a `TypeError` at entry before building,
 * reading, writing or creating recovery files when missing or invalid.
 *
 * Reads and validates both starting files, writes verified private recovery
 * copies before modifying either catalog, and rewrites targets in place
 * preserving file identity, permissions and read-only refusal. After a caught
 * write failure, attempts to restore both originals and verifies each target
 * by final byte readback (recording any restore exception separately): when
 * both originals verify intact, removes temporary recovery copies (reporting
 * any cleanup failure) and throws with the original write error as cause; when
 * any target remains altered or unreadable, retains both verified starting
 * copies and throws an actionable error with the original write error as cause.
 * On a successful refresh, removes temporary recovery copies, warning through
 * `out.error` if cleanup fails while returning the normal success result.
 */
export function updateArchiveCatalogs({
  sourceRoot,
  repository = ARCHIVE_REPOSITORY,
  fsOps = fs,
  tmpRoot = os.tmpdir(),
  out,
}) {
  if (!out || typeof out.error !== 'function') {
    throw new TypeError('updateArchiveCatalogs requires an `out` reporter with a callable `error` method');
  }
  const built = buildVerifiedArchive(sourceRoot);
  const url = archiveReleaseUrl(built.version, repository);

  // Read exact starting bytes and prepare both serialized replacements before modifying either target.
  const plans = ARCHIVE_CATALOGS.map((relative) => {
    const file = path.join(sourceRoot, ...relative.split('/'));
    const originalBytes = Buffer.from(fsOps.readFileSync(file));
    const originalSha256 = sha256Hex(originalBytes);
    const catalog = JSON.parse(originalBytes.toString('utf8'));
    if (relative === '.claude-plugin/marketplace.json') {
      catalog.plugins[0].source = { source: 'archive', url, sha256: built.sha256 };
    } else {
      catalog.plugins[0].source = { url, sha256: built.sha256 };
    }
    const nextBytes = Buffer.from(`${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
    const recoveryCopyName = relative.replace(/[^A-Za-z0-9._-]+/g, '_');
    return { relative, file, originalBytes, originalSha256, nextBytes, recoveryCopyName, recoveryCopyFile: null };
  });

  // Create a unique private recovery directory and verify byte-exact copies of both starting files.
  let recoveryDir = null;
  try {
    recoveryDir = fsOps.mkdtempSync(path.join(tmpRoot, 'peer-catalog-recovery-'));
    for (const item of plans) {
      const recoveryCopyFile = path.join(recoveryDir, item.recoveryCopyName);
      fsOps.writeFileSync(recoveryCopyFile, item.originalBytes, { flag: 'wx', mode: 0o600 });
      const verified = Buffer.from(fsOps.readFileSync(recoveryCopyFile));
      if (!verified.equals(item.originalBytes)) {
        throw new Error(`recovery copy byte verification failed for ${item.file} (${recoveryCopyFile})`);
      }
      item.recoveryCopyFile = recoveryCopyFile;
    }
  } catch (prepError) {
    const cleanup = cleanupRecoveryDir(fsOps, recoveryDir);
    const catalogList = plans.map((item) => item.file).join(', ');
    const lines = [
      `failed preparing verified recovery copies for ${catalogList} (${prepError.message}); neither catalog was modified`,
    ];
    if (!cleanup.removed) {
      lines.push(
        `  cleanup: failed removing temporary recovery directory ${cleanup.dir} (${cleanup.error.message}); remove ${cleanup.dir} manually`,
      );
    }
    throw new Error(lines.join('\n'), { cause: prepError });
  }

  // Write both targets in place so existing file identity, permissions and read-only refusal are preserved.
  let failedItem = null;
  let writeError = null;
  for (const item of plans) {
    try {
      fsOps.writeFileSync(item.file, item.nextBytes);
    } catch (error) {
      failedItem = item;
      writeError = error;
      break;
    }
  }

  if (writeError === null) {
    const cleanup = cleanupRecoveryDir(fsOps, recoveryDir);
    if (!cleanup.removed) {
      out.error(
        `warning failed removing temporary recovery directory ${cleanup.dir} (${cleanup.error.message}); ` +
          `remove ${cleanup.dir} manually`,
      );
    }
    return { version: built.version, url, sha256: built.sha256, fileName: built.fileName, catalogs: ARCHIVE_CATALOGS };
  }

  // Check and restore both catalogs against their exact starting bytes, basing each
  // target's verdict and the aggregate restoration verdict on final byte readback.
  const targetStates = plans.map((item) => {
    const initialCheck = readBytesOrError(fsOps, item.file);
    if (initialCheck.ok && initialCheck.bytes.equals(item.originalBytes)) {
      return {
        file: item.file,
        verified: true,
        restoreError: null,
        state: `verified unchanged (matches starting sha256 ${item.originalSha256})`,
      };
    }

    let restoreError = null;
    try {
      fsOps.writeFileSync(item.file, item.originalBytes);
    } catch (error) {
      restoreError = error;
    }

    const finalCheck = readBytesOrError(fsOps, item.file);
    if (finalCheck.ok && finalCheck.bytes.equals(item.originalBytes)) {
      return {
        file: item.file,
        verified: true,
        restoreError,
        state: `verified restored (matches starting sha256 ${item.originalSha256})`,
      };
    }
    if (!finalCheck.ok) {
      return {
        file: item.file,
        verified: false,
        restoreError: restoreError ?? finalCheck.error,
        state: `uncertain (unreadable: ${finalCheck.error.message})`,
      };
    }
    const mismatchError = new Error(`post-restore bytes did not match starting sha256 ${item.originalSha256}`);
    return {
      file: item.file,
      verified: false,
      restoreError: restoreError ?? mismatchError,
      state: `altered (current sha256 ${sha256Hex(finalCheck.bytes)} differs from starting sha256 ${item.originalSha256})`,
    };
  });

  if (targetStates.every((entry) => entry.verified)) {
    const cleanup = cleanupRecoveryDir(fsOps, recoveryDir);
    const cleanupSummary = cleanup.removed
      ? 'temporary recovery copies removed'
      : `failed removing temporary recovery directory ${cleanup.dir} (${cleanup.error.message})`;
    const restoreNotes = targetStates
      .filter((entry) => entry.restoreError)
      .map(
        (entry) => `  restoration exception for ${entry.file} (final readback verified): ${entry.restoreError.message}`,
      );
    const lines = [
      `failed updating catalog ${failedItem.file} (${writeError.message}); both starting catalogs verified intact; ${cleanupSummary}`,
      ...restoreNotes,
      ...targetStates.map((entry) => `  state ${entry.file}: ${entry.state}`),
    ];
    if (!cleanup.removed) {
      lines.push(
        `  cleanup: remove remaining temporary recovery directory ${cleanup.dir} manually (removal failed: ${cleanup.error.message})`,
      );
    }
    lines.push(
      '  recovery: correct the underlying filesystem failure and retry `node tools/package-plugin.mjs --update-catalogs`',
    );
    throw new Error(lines.join('\n'), { cause: writeError });
  }

  const affectedTargets = targetStates.filter((entry) => !entry.verified).map((entry) => entry.file);
  const message = [
    `failed updating catalog ${failedItem.file} (${writeError.message}); catalog restoration incomplete`,
    ...targetStates
      .filter((entry) => entry.restoreError)
      .map((entry) => `  restoration error for ${entry.file}: ${entry.restoreError.message}`),
    ...targetStates.map((entry) => `  state ${entry.file}: ${entry.state}`),
    ...plans.map(
      (item) => `  retained recovery copy for ${item.file}: ${item.recoveryCopyFile} (sha256 ${item.originalSha256})`,
    ),
    `  recovery: after correcting the underlying filesystem failure, confirm no subsequent edits to affected target(s) (${affectedTargets.join(', ')}) need preservation, restore each affected catalog from its named recovery copy preserving file permissions, verify the reported sha256 hash, retry \`node tools/package-plugin.mjs --update-catalogs\`, and keep the retained recovery copies until both catalogs are verified`,
  ].join('\n');
  throw new Error(message, { cause: writeError });
}

/**
 * Fail-closed release check: rebuild the deterministic archive from `plugins/peer`
 * and verify its version, optional release tag, and SHA-256 exactly match every
 * archive-backed marketplace catalog.
 */
export function checkReleaseParity({ sourceRoot, expectedTag = null, repository = ARCHIVE_REPOSITORY, out }) {
  try {
    const built = buildVerifiedArchive(sourceRoot);
    const expectedUrl = archiveReleaseUrl(built.version, repository);
    if (expectedTag !== null && expectedTag !== `v${built.version}`) {
      throw new Error(`release tag '${expectedTag}' does not match manifest version 'v${built.version}'`);
    }
    for (const relative of ARCHIVE_CATALOGS) {
      const file = path.join(sourceRoot, ...relative.split('/'));
      const catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
      const source = catalog.plugins?.[0]?.source;
      if (!source || typeof source !== 'object') {
        throw new Error(`${relative}: plugins[0].source must be an archive object`);
      }
      if (source.url !== expectedUrl) {
        throw new Error(`${relative}: archive url '${source.url}' does not match expected '${expectedUrl}'`);
      }
      if (source.sha256 !== built.sha256) {
        throw new Error(
          `${relative}: archive sha256 '${source.sha256}' does not match rebuilt ${built.fileName} (${built.sha256})`,
        );
      }
    }
    out.info(`ok      release archive ${built.fileName} (${built.sha256}) matches manifests and archive catalogs`);
    return true;
  } catch (error) {
    out.error(`FAIL    release parity: ${error.message}`);
    return false;
  }
}
