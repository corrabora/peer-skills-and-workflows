// Incremental producer-log scanner and reusable per-chain index for Antigravity
// CLI logs (<appData>/log/cli-*.log). The index is a cache of what the logs
// say, never evidence of its own: a missing, unreadable-as-JSON, unknown,
// mismatched or malformed index is rebuilt from a full scan of the current
// logs; an unchanged file's entry, matched by dev, ino, size, mtimeNs and
// ctimeNs, is reused without reopening the file; a file that grew on the same
// inode keeps its cached prefix while the head and tail digests of that prefix
// still match and is read from its last complete line; any other file is
// scanned in full and a removed file is dropped before matching. Observing a
// new conversation rescans every file. Send times are stored as the logs'
// zoneless wall-time tuples and converted in the observer's current local zone
// at match time.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export const PRODUCER_INDEX_FORMAT = 'agent-workflow antigravity producer-log index';
export const PRODUCER_INDEX_VERSION = 1;

const CLI_LOG_FILE = /^cli-(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.log$/;
const VERSION_LINE =
  /^I\d{4}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+server\.go:\d+\]\s+Language server version:\s*([^\s]+)\s*$/;
const SEND_LINE =
  /^I(\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.\d+\s+\d+\s+server\.go:\d+\]\s+Sending user message to conversation\s+([0-9a-f-]+)/i;
const LOG_CHUNK_BYTES = 64 * 1024;
// Bytes hashed at each end of a file's newline-terminated prefix. An append is
// trusted only while both ends still match, so an in-place rewrite of the head
// (where the producer version line lives) or of the last lines is rescanned.
const BOUNDARY_BYTES = 4096;
const unverified = (message, cause) =>
  new Error(`Antigravity turn observation is unverified: ${message}`, cause ? { cause } : undefined);

function parseSendTuple(sendMatch, fileYear, fileMonth) {
  const month = Number(sendMatch[1]);
  const day = Number(sendMatch[2]);
  const hour = Number(sendMatch[3]);
  const minute = Number(sendMatch[4]);
  const second = Number(sendMatch[5]);
  const year = fileMonth === 12 && month === 1 ? fileYear + 1 : fileYear;
  return [year, month, day, hour, minute, second];
}

function tupleToLocalSeconds([year, month, day, hour, minute, second]) {
  return Math.floor(new Date(year, month - 1, day, hour, minute, second).valueOf() / 1000);
}

function appendSend(sendsByConversation, conversation, tuple) {
  let list = sendsByConversation[conversation];
  if (!list) {
    list = [];
    sendsByConversation[conversation] = list;
  }
  list.push(tuple);
}

function cloneSends(source) {
  const copy = Object.create(null);
  for (const [conversation, tuples] of Object.entries(source)) {
    copy[conversation] = tuples.map((tuple) => [...tuple]);
  }
  return copy;
}

function readRange(fd, start, end) {
  const buffer = Buffer.alloc(Math.max(0, end - start));
  let filled = 0;
  while (filled < buffer.length) {
    const count = fs.readSync(fd, buffer, filled, buffer.length - filled, start + filled);
    if (count === 0) break;
    filled += count;
  }
  return filled === buffer.length ? buffer : null;
}

function boundaryDigests(fd, offset) {
  const sha = (start, end) => {
    const bytes = readRange(fd, start, end);
    return bytes ? crypto.createHash('sha256').update(bytes).digest('hex') : null;
  };
  return {
    headSha256: sha(0, Math.min(BOUNDARY_BYTES, offset)),
    tailSha256: sha(Math.max(0, offset - BOUNDARY_BYTES), offset),
  };
}

// Scan `fd` from `existing.offset` (an append to a cached prefix) or from byte
// 0, returning the new cache entry for the bytes actually read.
function scanOpenFile(fd, filePath, fileYear, fileMonth, existing, observedConversations) {
  const before = fs.fstatSync(fd, { bigint: true });
  if (!before.isFile()) throw unverified(`producer log ${filePath} must be a regular file`);
  const startOffset = existing ? existing.offset : 0;
  const committedVersions = new Set(existing ? existing.versions : []);
  const committedSends = existing ? cloneSends(existing.sends) : Object.create(null);
  const tailVersions = new Set();
  const tailSends = Object.create(null);
  const buffer = Buffer.allocUnsafe(LOG_CHUNK_BYTES);
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let position = startOffset;
  let lastNewlineOffset = startOffset;

  const processLine = (rawLine, versionsTarget, sendsTarget) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const versionMatch = VERSION_LINE.exec(line);
    if (versionMatch) versionsTarget.add(versionMatch[1]);
    const sendMatch = SEND_LINE.exec(line);
    if (sendMatch) {
      const conversation = sendMatch[6].toLowerCase();
      if (observedConversations.has(conversation)) {
        appendSend(sendsTarget, conversation, parseSendTuple(sendMatch, fileYear, fileMonth));
      }
    }
  };

  let bytesRead;
  while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, position)) > 0) {
    const slice = buffer.subarray(0, bytesRead);
    const newlineIndex = slice.lastIndexOf(0x0a);
    if (newlineIndex !== -1) lastNewlineOffset = position + newlineIndex + 1;
    position += bytesRead;
    const text = pending + decoder.write(slice);
    let start = 0;
    let newline;
    while ((newline = text.indexOf('\n', start)) !== -1) {
      processLine(text.slice(start, newline), committedVersions, committedSends);
      start = newline + 1;
    }
    pending = text.slice(start);
  }
  const tail = pending + decoder.end();
  if (tail.length > 0) processLine(tail, tailVersions, tailSends);

  // Growth on the same inode while reading is normal for the running CLI's own
  // log: the entry records only the bytes read, so the next observation reads
  // the rest. A replaced, unlinked or truncated file leaves coverage uncertain.
  const after = fs.fstatSync(fd, { bigint: true });
  let pathStat;
  try {
    pathStat = fs.lstatSync(filePath, { bigint: true });
  } catch (error) {
    throw unverified(`producer log ${filePath} disappeared during observation (${error.code ?? error.message})`, error);
  }
  if (!pathStat.isFile() || pathStat.dev !== before.dev || pathStat.ino !== before.ino) {
    throw unverified(`producer log ${filePath} was replaced during observation`);
  }
  if (after.size < BigInt(position)) throw unverified(`producer log ${filePath} shrunk during observation`);

  const digests = boundaryDigests(fd, lastNewlineOffset);
  if (digests.headSha256 === null || digests.tailSha256 === null) {
    throw unverified(`producer log ${filePath} shrunk during observation`);
  }
  return {
    dev: String(before.dev),
    ino: String(before.ino),
    size: position,
    mtimeNs: String(after.mtimeNs),
    ctimeNs: String(after.ctimeNs),
    offset: lastNewlineOffset,
    ...digests,
    versions: [...committedVersions],
    sends: committedSends,
    tailVersions: [...tailVersions],
    tailSends,
  };
}

function scanProducerLogFile(filePath, fileYear, fileMonth, existing, observedConversations) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch (error) {
    throw unverified(`unable to open producer log ${filePath} (${error.code ?? error.message})`, error);
  }
  try {
    if (existing) {
      const { headSha256, tailSha256 } = boundaryDigests(fd, existing.offset);
      // The cached prefix no longer matches its recorded ends: read the whole file again.
      if (headSha256 !== existing.headSha256 || tailSha256 !== existing.tailSha256) {
        return scanOpenFile(fd, filePath, fileYear, fileMonth, null, observedConversations);
      }
    }
    return scanOpenFile(fd, filePath, fileYear, fileMonth, existing, observedConversations);
  } finally {
    fs.closeSync(fd);
  }
}

const decimal = (value) => typeof value === 'string' && /^\d+$/.test(value);
const offsetValue = (value) => Number.isSafeInteger(value) && value >= 0;
const digestValue = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const versionsValue = (value) => Array.isArray(value) && value.every((v) => typeof v === 'string');
function sendsValue(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every(
    (tuples) =>
      Array.isArray(tuples) &&
      tuples.every((tuple) => Array.isArray(tuple) && tuple.length === 6 && tuple.every(Number.isSafeInteger)),
  );
}

// Every cached entry must have the shape this module writes; any invalid entry
// causes readPersistedIndex to discard and rebuild the whole index.
function validEntry(entry) {
  return (
    entry !== null &&
    typeof entry === 'object' &&
    decimal(entry.dev) &&
    decimal(entry.ino) &&
    offsetValue(entry.size) &&
    decimal(entry.mtimeNs) &&
    decimal(entry.ctimeNs) &&
    offsetValue(entry.offset) &&
    entry.offset <= entry.size &&
    digestValue(entry.headSha256) &&
    digestValue(entry.tailSha256) &&
    versionsValue(entry.versions) &&
    sendsValue(entry.sends) &&
    versionsValue(entry.tailVersions) &&
    sendsValue(entry.tailSends)
  );
}

// The cached files of a usable index, or an empty cache when the index is
// absent or must be rebuilt. A link or other non-regular file at the index path
// is refused and never written through.
function readPersistedIndex(indexFile, logDir) {
  let stat;
  try {
    stat = fs.lstatSync(indexFile);
  } catch (error) {
    if (error.code === 'ENOENT') return { conversations: [], files: Object.create(null), rebuild: true };
    throw unverified(`unable to inspect producer-log index ${indexFile} (${error.code ?? error.message})`, error);
  }
  if (!stat.isFile()) {
    throw unverified(`producer-log index ${indexFile} must be a regular file, not a link or other file type`);
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) return { conversations: [], files: Object.create(null), rebuild: true };
    throw unverified(`unable to read producer-log index ${indexFile} (${error.code ?? error.message})`, error);
  }
  if (
    data === null ||
    typeof data !== 'object' ||
    data.format !== PRODUCER_INDEX_FORMAT ||
    data.version !== PRODUCER_INDEX_VERSION ||
    data.logDir !== logDir ||
    !Array.isArray(data.conversations) ||
    !data.conversations.every((id) => typeof id === 'string' && id.length > 0) ||
    data.files === null ||
    typeof data.files !== 'object' ||
    Array.isArray(data.files)
  ) {
    return { conversations: [], files: Object.create(null), rebuild: true };
  }
  const files = Object.create(null);
  for (const [name, entry] of Object.entries(data.files)) {
    if (!validEntry(entry)) return { conversations: [], files: Object.create(null), rebuild: true };
    files[name] = entry;
  }
  return { conversations: data.conversations, files, rebuild: false };
}

function writePersistedIndex(indexFile, data) {
  const temporary = path.join(path.dirname(indexFile), `.${path.basename(indexFile)}.${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(data)}\n`, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, indexFile);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function entryMatchesStat(entry, stat) {
  return (
    entry.dev === String(stat.dev) &&
    entry.ino === String(stat.ino) &&
    BigInt(entry.size) === stat.size &&
    entry.mtimeNs === String(stat.mtimeNs) &&
    entry.ctimeNs === String(stat.ctimeNs)
  );
}

function entryCanAppend(entry, stat) {
  return entry.dev === String(stat.dev) && entry.ino === String(stat.ino) && stat.size > BigInt(entry.size);
}

function resolveVersion(versions) {
  if (versions.size === 1) return [...versions][0];
  if (versions.size > 1) return 'ambiguous';
  return null;
}

/**
 * Every producer send for `session` in the eligible `log/cli-*.log` files
 * under `appData` whose local-zone epoch second is in `neededSeconds`, keyed by
 * that second, each with its file's producer version (`'ambiguous'` when the
 * file names more than one). With `producerIndexFile`, which the caller must
 * hold under its own exclusive lock, unchanged files are reused without being
 * opened, appended files are read from their last complete line, and changed,
 * replaced and removed files are rescanned or dropped before matching.
 */
export function collectProducerSendsAndRefreshIndex(
  appData,
  session,
  neededSeconds,
  { producerIndexFile = null } = {},
) {
  const logDir = path.join(appData, 'log');
  let dirEntries;
  try {
    dirEntries = fs.readdirSync(logDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw unverified(`unable to list producer logs in ${logDir} (${error.code ?? error.message})`, error);
  }

  const target = session.toLowerCase();
  const persisted = producerIndexFile ? readPersistedIndex(producerIndexFile, logDir) : null;
  const observedConversations = new Set(persisted ? persisted.conversations : []);
  let cachedFiles = persisted?.files ?? Object.create(null);
  let dirty = persisted?.rebuild ?? false;
  if (!observedConversations.has(target)) {
    observedConversations.add(target);
    cachedFiles = Object.create(null);
    dirty = true;
  }
  const nextFiles = Object.create(null);
  const bySecond = new Map();

  for (const dirEntry of dirEntries) {
    if (!dirEntry.isFile()) continue;
    const match = CLI_LOG_FILE.exec(dirEntry.name);
    if (!match) continue;
    const fileYear = Number(match[1]);
    const fileMonth = Number(match[2]);
    const filePath = path.join(logDir, dirEntry.name);
    const cached = cachedFiles[dirEntry.name] ?? null;

    let stat;
    try {
      stat = fs.lstatSync(filePath, { bigint: true });
    } catch (error) {
      throw unverified(`unable to stat producer log ${filePath} (${error.code ?? error.message})`, error);
    }
    if (!stat.isFile()) continue;

    let entry;
    if (cached && entryMatchesStat(cached, stat)) {
      entry = cached;
    } else {
      entry = scanProducerLogFile(
        filePath,
        fileYear,
        fileMonth,
        cached && entryCanAppend(cached, stat) ? cached : null,
        observedConversations,
      );
      dirty = true;
    }
    nextFiles[dirEntry.name] = entry;

    const version = resolveVersion(new Set([...entry.versions, ...entry.tailVersions]));
    for (const tuple of [...(entry.sends[target] ?? []), ...(entry.tailSends[target] ?? [])]) {
      const seconds = tupleToLocalSeconds(tuple);
      if (!neededSeconds.has(seconds)) continue;
      const list = bySecond.get(seconds) ?? [];
      list.push({ version, file: filePath });
      bySecond.set(seconds, list);
    }
  }

  if (producerIndexFile) {
    const pruned = Object.keys(cachedFiles).some((name) => !(name in nextFiles));
    if (dirty || pruned) {
      writePersistedIndex(producerIndexFile, {
        format: PRODUCER_INDEX_FORMAT,
        version: PRODUCER_INDEX_VERSION,
        logDir,
        conversations: [...observedConversations].sort(),
        files: nextFiles,
      });
    }
  }
  return bySecond;
}
