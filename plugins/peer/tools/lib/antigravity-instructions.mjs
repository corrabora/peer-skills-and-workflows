import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { antigravityRequestText } from './antigravity-transcript.mjs';

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

export function antigravityFullTranscriptPath(log) {
  return path.join(path.dirname(log), 'transcript_full.jsonl');
}

function fullRecords(log, snapshotBytes = null) {
  const file = antigravityFullTranscriptPath(log);
  let bytes = snapshotBytes;
  if (bytes === null) {
    try {
      if (!fs.lstatSync(file).isFile())
        throw new Error(`instruction sources: ${file} must be a regular file, not a link`);
      bytes = fs.readFileSync(file);
    } catch (error) {
      if (error.code === 'ENOENT') return { file, bytes: null, records: new Map() };
      throw error;
    }
  }
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) throw new Error(`instruction sources: ${file} is not lossless UTF-8`);
  const records = new Map();
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      const unterminated = index === lines.length - 1;
      const error = new Error(
        `instruction sources: ${file} line ${index + 1} ${unterminated ? 'is an unterminated final fragment' : 'is not a complete JSON record'}`,
      );
      if (unterminated) error.code = 'PARTIAL_SNAPSHOT';
      throw error;
    }
    if (!Number.isSafeInteger(record?.step_index) || record.step_index < 0) {
      throw new Error(`instruction sources: ${file} line ${index + 1} has no native step identity`);
    }
    const list = records.get(record.step_index) ?? [];
    list.push(record);
    records.set(record.step_index, list);
  }
  return { file, bytes, records };
}

function matchingFullRecord(primary, records) {
  if (records?.length !== 1 || typeof primary.created_at !== 'string') return null;
  const [full] = records;
  return full.source === primary.source &&
    full.type === primary.type &&
    full.status === primary.status &&
    full.created_at === primary.created_at &&
    !full.truncated_fields?.includes('content')
    ? full
    : null;
}

export function createAntigravityFullReader(log, snapshotBytes = null) {
  let loaded = false;
  let result;
  return () => {
    if (!loaded) {
      result = fullRecords(log, snapshotBytes);
      loaded = true;
    }
    return result;
  };
}

// A steering correction also arrives as explicit user input. Its text is
// original input whether or not it started a new turn.
export function antigravitySourceMessages(log, lines, fromLine, { fullBytes = null, readFull = null } = {}) {
  const entries = [];
  const limitations = [];
  const seen = new Map();
  const loadFull = readFull ?? createAntigravityFullReader(log, fullBytes);
  let full;
  let fullContributed = false;
  for (let index = fromLine - 1; index < lines.length; index++) {
    if (!lines[index].trim()) continue;
    const record = JSON.parse(lines[index]);
    if (record?.type !== 'USER_INPUT' || record.source !== 'USER_EXPLICIT') continue;
    const line = index + 1;
    if (!Number.isSafeInteger(record.step_index) || record.step_index < 0) {
      limitations.push({ line, reason: 'Antigravity user input has no native step identity' });
      continue;
    }
    const id = `step-${record.step_index}`;
    let source = record;
    let fromFull = false;
    if (Array.isArray(record.truncated_fields) && record.truncated_fields.includes('content')) {
      full ??= loadFull();
      source = matchingFullRecord(record, full.records.get(record.step_index));
      if (!source) {
        limitations.push({ line, entry: id, reason: 'Antigravity truncated input has no unique matching full record' });
        continue;
      }
      fromFull = true;
    }
    const text = antigravityRequestText(source.content);
    if (text === null) {
      limitations.push({ line, entry: id, reason: 'Antigravity original request envelope is missing or ambiguous' });
      continue;
    }
    if (seen.has(id)) {
      if (seen.get(id) !== text) throw new Error(`instruction sources: event ${id} changed content`);
      continue;
    }
    if (fromFull) fullContributed = true;
    seen.set(id, text);
    entries.push({ id, line, channel: 'user-message', texts: [text] });
  }
  const fullTranscript =
    fullContributed && full?.bytes
      ? { file: full.file, throughBytes: full.bytes.length, prefixSha256: sha(full.bytes) }
      : undefined;
  return { entries, limitations, ...(fullTranscript ? { fullTranscript } : {}) };
}
