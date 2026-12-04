// Candidate provenance and metadata-completeness checks for normalized
// `metadata-summary` Read events (such as Antigravity's `read_file`), whose
// traces report only a line/byte summary rather than the file body.

import fs from 'node:fs';
import path from 'node:path';
import { canonical, isWithin } from '../../../tools/lib/paths.mjs';

function normalizeRoot(dir) {
  return dir.replace(/\\/g, '/').replace(/\/+$/, '');
}

function startsUnderRoot(rawPath, root) {
  if (!root) return false;
  const normalizedPath = rawPath.replace(/\\/g, '/');
  const normalizedRoot = normalizeRoot(root);
  return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}/`);
}

/** Non-throwing canonical path resolution: returns the real path, or null when missing or unresolvable. */
export function safeCanonical(target) {
  try {
    return canonical(target);
  } catch {
    return null;
  }
}

/**
 * Resolve `target` canonically and verify it stays within canonical `root`.
 * Returns the canonical target path, or null when either path is unresolvable
 * or the target escapes `root`.
 */
export function canonicalWithinRoot(root, target) {
  if (!root || !target) return null;
  const realRoot = safeCanonical(root);
  const realTarget = safeCanonical(target);
  if (realRoot === null || realTarget === null) return null;
  return isWithin(realRoot, realTarget) ? realTarget : null;
}

/**
 * Exact line and UTF-8 byte counts of a file, matching metadata-summary
 * `read_file` outputs (`"N lines, B bytes"`), or null when unreadable.
 */
export function fileExtent(filePath) {
  try {
    const buffer = fs.readFileSync(filePath);
    if (buffer.length === 0) return { lines: 0, bytes: 0 };
    const text = buffer.toString('utf8');
    const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text;
    return { lines: trimmed.split(/\r?\n/).length, bytes: buffer.length };
  } catch {
    return null;
  }
}

/**
 * Assess one normalized `metadata-summary` `Read` event against expected
 * canonical candidate targets under `sourceRoot`.
 *
 * Returns `{ status, basis, detail, target }` where `status` is:
 * - `body`: completed unsliced candidate read matching exact file extent, or
 *   separately evidenced candidate-consistent raw body output
 * - `partial`: candidate read that failed, stayed unfinished, used a line/byte
 *   bound, lacked a recognized summary, or contradicted the file's extent
 * - `stale-alias`: candidate read of a declared stale skill-local copy
 * - `foreign` / `escaping` / `unresolved`: non-counting provenance failure
 */
export function assessMetadataRead(
  event,
  { rawPath, targets = [], workspace = null, sourceRoot = null, matchesContent } = {},
) {
  const meta = event.readMeta ?? {};
  const trimmedPath = typeof rawPath === 'string' ? rawPath.trim() : '';

  const realWorkspace = workspace ? safeCanonical(workspace) : null;
  const realSource = sourceRoot ? safeCanonical(sourceRoot) : null;
  const isAbs = trimmedPath !== '' && path.isAbsolute(trimmedPath);
  const candidatePath = !trimmedPath ? null : isAbs ? trimmedPath : workspace ? `${workspace}/${trimmedPath}` : null;

  let resolved = null;
  let matched = null;
  if (candidatePath !== null) {
    resolved = safeCanonical(candidatePath);
    if (resolved !== null && realSource !== null && isWithin(realSource, resolved)) {
      matched =
        targets.find(
          (target) =>
            target.canonicalPath !== null &&
            isWithin(realSource, target.canonicalPath) &&
            target.canonicalPath === resolved,
        ) ?? null;
    }
  }

  if (matched?.status === 'stale-alias') {
    return {
      status: 'stale-alias',
      basis: 'stale-alias',
      detail: `names a stale skill-local copy under skills/${matched.skill}; not a read`,
      target: matched,
    };
  }

  // Separately evidenced raw content (non-summary body output) keeps content-based credit.
  if (
    meta.completed &&
    !meta.failed &&
    meta.summary === null &&
    typeof event.output === 'string' &&
    typeof matchesContent === 'function' &&
    matchesContent(event.output)
  ) {
    return {
      status: 'body',
      basis: 'output-signature',
      detail: 'body in read output',
      target: matched,
    };
  }

  if (!trimmedPath || !sourceRoot || candidatePath === null) {
    return {
      status: 'unresolved',
      basis: 'unresolved-path',
      detail: !sourceRoot
        ? 'no materialized source root to verify candidate path'
        : !trimmedPath
          ? 'empty read path'
          : 'relative read path without workspace root',
      target: null,
    };
  }

  const normalizedRelative = trimmedPath.replace(/\\/g, '/');
  const lexicallyInWorkspace = isAbs
    ? startsUnderRoot(trimmedPath, workspace) || startsUnderRoot(trimmedPath, realWorkspace)
    : Boolean(workspace) && normalizedRelative !== '..' && !normalizedRelative.startsWith('../');
  const lexicallyInSource =
    isAbs && (startsUnderRoot(trimmedPath, sourceRoot) || startsUnderRoot(trimmedPath, realSource));

  if (!lexicallyInWorkspace && !lexicallyInSource) {
    return {
      status: 'foreign',
      basis: 'foreign-path',
      detail: 'path lies outside workspace and materialized source',
      target: null,
    };
  }

  if (resolved === null) {
    return {
      status: 'unresolved',
      basis: 'unresolved-path',
      detail: 'path could not be resolved to an existing file',
      target: null,
    };
  }

  if (!matched) {
    const escapesWorkspace = lexicallyInWorkspace && realWorkspace !== null && !isWithin(realWorkspace, resolved);
    const escapesSource = lexicallyInSource && realSource !== null && !isWithin(realSource, resolved);
    if (escapesWorkspace || escapesSource) {
      return {
        status: 'escaping',
        basis: 'escaping-link',
        detail: 'workspace or source link resolves outside the expected candidate file',
        target: null,
      };
    }
    return {
      status: 'foreign',
      basis: 'foreign-path',
      detail: 'path resolves to a non-candidate file',
      target: null,
    };
  }

  if (meta.failed) {
    return { status: 'partial', basis: 'failed-read', detail: 'read failed', target: matched };
  }
  if (!meta.completed) {
    return { status: 'partial', basis: 'unfinished-read', detail: 'read did not complete', target: matched };
  }

  const malformedBounds = [];
  if (meta.startLine !== null && meta.startLine !== undefined && !Number.isInteger(meta.startLine)) {
    malformedBounds.push('startLine');
  }
  if (meta.endLine !== null && meta.endLine !== undefined && !Number.isInteger(meta.endLine)) {
    malformedBounds.push('endLine');
  }
  if (meta.byteOffset !== null && meta.byteOffset !== undefined && !Number.isInteger(meta.byteOffset)) {
    malformedBounds.push('byteOffset');
  }
  if (malformedBounds.length > 0) {
    return {
      status: 'partial',
      basis: 'malformed-bound',
      detail: `malformed read bound (${malformedBounds.join(', ')}) cannot establish whole-file coverage`,
      target: matched,
    };
  }

  if (meta.summary === null) {
    return {
      status: 'partial',
      basis: 'missing-summary',
      detail: 'completed read lacked a recognized summary or full body',
      target: matched,
    };
  }

  const badStart = meta.startLine !== null && meta.startLine !== undefined && meta.startLine !== 1;
  const hasEnd = meta.endLine !== null && meta.endLine !== undefined;
  const badByteOffset = meta.byteOffset !== null && meta.byteOffset !== undefined && meta.byteOffset !== 0;
  if (badStart || hasEnd || badByteOffset) {
    return {
      status: 'partial',
      basis: 'bounded-read',
      detail: 'bounded read cannot establish whole-file coverage',
      target: matched,
    };
  }

  const actual = fileExtent(resolved);
  if (actual === null || meta.summary.lines !== actual.lines || meta.summary.bytes !== actual.bytes) {
    const detail =
      actual === null
        ? 'could not measure candidate file extent'
        : `summary (${meta.summary.lines} lines, ${meta.summary.bytes} bytes) does not match candidate file (${actual.lines} lines, ${actual.bytes} bytes)`;
    return { status: 'partial', basis: 'extent-mismatch', detail, target: matched };
  }

  return { status: 'body', basis: 'read-path', detail: null, target: matched };
}
