// Validate a retained copy of a capture against the candidate it must prove.
// Validation reads the copy only; it says nothing about whether the copy is
// still the latest evidence in a live store.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { RECORD_FILE, artifactDigest, artifactInventory, bytesDigest, isDenied } from './artifacts.mjs';
import { METADATA_FILE_LIMIT, readMetadataValue } from './metadata-files.mjs';
import { recordFindings } from './record-conformance.mjs';
import { SELECTION_FILE } from './selection.mjs';

/** Freshness is a selection claim; validation of a copy never assesses it. */
const FRESHNESS = 'not-assessed';

/**
 * The record's bytes and their decoded value, read once: the same buffer is
 * decoded by the shared strict rule and, when a receipt digest is expected,
 * hashed. The entry is admitted only when it is a regular file; a link is
 * never followed and a special file is never opened, so a FIFO cannot block
 * the examination. At most one byte more than the metadata bound is read, and
 * a record beyond it is refused before any conversion or decoding; one within
 * it that is not valid UTF-8 or not JSON is refused before anything else is
 * examined. Admission is judged before the read; nothing here detects a
 * replacement between the two.
 */
function readRecord(directory) {
  const file = path.join(directory, RECORD_FILE);
  const stop = (code, message) => ({
    finding: { code, path: RECORD_FILE, message: `${message}; nothing else was examined` },
  });
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    return stop('record-unreadable', `${RECORD_FILE} cannot be examined (${error.code ?? error.message})`);
  }
  if (!stat.isFile())
    return stop('record-type', `${RECORD_FILE} is not a regular file; it was not followed, opened or read`);
  const read = readMetadataValue(file);
  if (read.kind === 'unreadable')
    return stop('record-unreadable', `${RECORD_FILE} cannot be read (${read.error.code ?? read.error.message})`);
  if (read.kind === 'too-large')
    return stop(
      'record-too-large',
      `${RECORD_FILE} holds more than ${METADATA_FILE_LIMIT} bytes, the bound for parsed metadata; it was not decoded`,
    );
  if (read.kind === 'undecodable')
    return stop('record-unreadable', `${RECORD_FILE} cannot be read as UTF-8 JSON (${read.error.message})`);
  return { record: read.value, bytes: read.bytes };
}

function candidateFindings(record, expected) {
  const findings = [];
  for (const [field, key, code] of [
    ['head', 'head', 'head-mismatch'],
    ['indexTree', 'tree', 'tree-mismatch'],
  ]) {
    if (record[field] !== expected[key]) {
      findings.push({
        code,
        path: RECORD_FILE,
        message: `${field} is ${JSON.stringify(record[field])}; expected ${expected[key]}`,
      });
    }
  }
  return findings;
}

function artifactFindings(directory, record) {
  const findings = [];
  const listed = new Map((Array.isArray(record.artifacts) ? record.artifacts : []).map((a) => [a?.path, a?.sha256]));
  const { files, irregular, unreadable } = artifactInventory(directory);
  const present = new Set(files);
  for (const file of irregular) {
    findings.push({ code: 'artifact-type', path: file, message: 'not a regular file or directory; not followed' });
  }
  for (const { path: entry, error } of unreadable) {
    findings.push({ code: 'artifact-unreadable', path: entry, message: `cannot be listed (${error.code})` });
  }
  // What an unreadable directory holds was not examined, so none of it is reported missing.
  const unexamined = (file) =>
    unreadable.some(({ path: entry }) => entry === '.' || String(file).startsWith(`${entry}/`));
  // Only inventoried files are read, so a listed path cannot reach outside the copy.
  for (const [file, digest] of listed) {
    if (!present.has(file)) {
      if (!unexamined(file)) {
        findings.push({ code: 'artifact-missing', path: String(file), message: 'listed in the record but absent' });
      }
      continue;
    }
    let actual;
    try {
      actual = artifactDigest(directory, file);
    } catch (error) {
      if (!isDenied(error)) throw error;
      findings.push({ code: 'artifact-unreadable', path: file, message: `cannot be read (${error.code})` });
      continue;
    }
    if (actual !== digest)
      findings.push({ code: 'artifact-mismatch', path: file, message: `bytes do not match ${digest}` });
  }
  for (const file of files) {
    if (!listed.has(file)) findings.push({ code: 'artifact-unlisted', path: file, message: 'present but not listed' });
  }
  return findings;
}

function selectionFileFindings(directory, record) {
  const finding = (message) => ({ code: 'selection-file', path: SELECTION_FILE, message });
  const file = path.join(directory, SELECTION_FILE);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    return [finding(`${SELECTION_FILE} cannot be examined (${error.code ?? error.message})`)];
  }
  // The inventory walks directories as containers. Reject one at this file's name.
  if (stat.isDirectory()) return [finding(`${SELECTION_FILE} is a directory, not a regular file`)];
  // The inventory reports links and special entries without following them.
  if (!stat.isFile()) return [];
  const read = readMetadataValue(file);
  if (read.kind === 'unreadable')
    return [finding(`${SELECTION_FILE} cannot be read (${read.error.code ?? read.error.message})`)];
  if (read.kind === 'too-large')
    return [
      finding(
        `${SELECTION_FILE} holds more than ${METADATA_FILE_LIMIT} bytes, the bound for parsed metadata; it was not decoded`,
      ),
    ];
  if (read.kind === 'undecodable')
    return [finding(`${SELECTION_FILE} is not valid UTF-8 JSON (${read.error.message})`)];
  return isDeepStrictEqual(read.value, record.selection)
    ? []
    : [finding(`${SELECTION_FILE} states a different selection from the record`)];
}

/**
 * Validate the capture copy at `directory` against the expected candidate
 * `{ head, tree }` and optional `selectionDigest`. `record`, when supplied,
 * pins the exact bytes to the SHA-256 from the selection receipt. Returns
 * { ok, findings, freshness }, reporting every independent defect with a
 * stable code and record-relative path; an unsupported record format stops
 * the examination.
 */
export function validateEvidence(directory, expected) {
  const { record, bytes, finding } = readRecord(directory);
  if (finding) return { ok: false, findings: [finding], freshness: FRESHNESS };
  const binding = [];
  if (expected.record !== undefined && bytesDigest(bytes) !== expected.record)
    binding.push({
      code: 'record-mismatch',
      path: RECORD_FILE,
      message: `record bytes do not match the selected digest ${expected.record}`,
    });
  const conformance = recordFindings(record);
  if (!conformance.examined)
    return { ok: false, findings: [...binding, ...conformance.findings], freshness: FRESHNESS };
  const findings = [
    ...binding,
    ...conformance.findings,
    ...candidateFindings(record, expected),
    ...artifactFindings(directory, record),
    ...selectionFileFindings(directory, record),
  ];
  if (expected.selectionDigest !== undefined && record.selectionDigest !== expected.selectionDigest) {
    findings.push({
      code: 'selection-mismatch',
      path: RECORD_FILE,
      message: `selectionDigest is ${JSON.stringify(record.selectionDigest)}; expected ${expected.selectionDigest}`,
    });
  }
  if (record.result !== 'pass')
    findings.push({
      code: 'result-not-pass',
      path: RECORD_FILE,
      message: `capture result is ${record.result}, not pass`,
    });
  return { ok: findings.length === 0, findings, freshness: FRESHNESS };
}
