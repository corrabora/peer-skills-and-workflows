// Read-only version-scoped SQLite steering classification for Antigravity CLI.
// JSONL remains the sole text source; SQLite and CLI logs supply only verified
// turn-vs-steering classification for exact matching steps.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { collectProducerSendsAndRefreshIndex } from './antigravity-producer-logs.mjs';

export const VERIFIED_STEERING_VERSIONS = Object.freeze(['1.5.25', '1.5.26']);

const require = createRequire(import.meta.url);

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_PROTOBUF_TAG = 0xffffffffn;

function toExactSafeInteger(value, label) {
  if (value < 0n || value > MAX_SAFE_BIGINT) {
    throw new Error(`${label} exceeds safe integer range`);
  }
  return Number(value);
}

function readVarint(raw, state) {
  let value = 0n;
  for (let shift = 0n; shift < 64n; shift += 7n) {
    const byte = raw[state.position++];
    if (byte === undefined) throw new Error('incomplete protobuf varint');
    if (shift === 63n && byte > 1) throw new Error('protobuf varint exceeds 64 bits');
    value |= BigInt(byte & 127) << shift;
    if (!(byte & 128)) return value;
  }
  throw new Error('oversized protobuf varint');
}

function decodeProtobufFields(raw) {
  const state = { position: 0 };
  const fields = [];
  while (state.position < raw.length) {
    const rawTag = readVarint(raw, state);
    if (rawTag === 0n || rawTag > MAX_PROTOBUF_TAG) {
      throw new Error('protobuf tag out of 32-bit bounds');
    }
    const field = Number(rawTag >> 3n);
    const wire = Number(rawTag & 7n);
    if (field < 1) throw new Error('protobuf field number must be positive');
    if (wire === 0) {
      fields.push({ field, wire, value: readVarint(raw, state) });
    } else if (wire === 2) {
      const length = toExactSafeInteger(readVarint(raw, state), 'protobuf length');
      if (length > raw.length - state.position) throw new Error('incomplete protobuf length-delimited field');
      const end = state.position + length;
      fields.push({ field, wire, bytes: raw.subarray(state.position, end) });
      state.position = end;
    } else if (wire === 1 || wire === 5) {
      const width = wire === 1 ? 8 : 4;
      if (width > raw.length - state.position) throw new Error('incomplete protobuf fixed-width field');
      fields.push({ field, wire });
      state.position += width;
    } else {
      throw new Error(`unsupported protobuf wire type ${wire}`);
    }
  }
  return fields;
}

function decodeStepMetadata(raw) {
  if (!(raw instanceof Uint8Array) || raw.length === 0) {
    throw new Error('step metadata blob is missing or empty');
  }
  const fields = decodeProtobufFields(raw);
  let timestampSeconds = null;
  let source = null;
  let steering = null;
  for (const entry of fields) {
    if (entry.field === 1) {
      if (entry.wire !== 2) throw new Error(`field 1 has invalid protobuf wire type ${entry.wire}`);
      const tsFields = decodeProtobufFields(entry.bytes);
      let nextSeconds = null;
      for (const tsField of tsFields) {
        if (tsField.field !== 1) continue;
        if (tsField.wire !== 0) {
          throw new Error(`timestamp field 1 has invalid protobuf wire type ${tsField.wire}`);
        }
        const candidate = toExactSafeInteger(tsField.value, 'timestamp seconds');
        if (nextSeconds !== null && nextSeconds !== candidate) {
          throw new Error('timestamp field 1 has conflicting repeated seconds');
        }
        nextSeconds = candidate;
      }
      if (nextSeconds === null) throw new Error('step metadata timestamp lacks seconds');
      if (timestampSeconds !== null && timestampSeconds !== nextSeconds) {
        throw new Error('field 1 has conflicting repeated timestamps');
      }
      timestampSeconds = nextSeconds;
    } else if (entry.field === 3) {
      if (entry.wire !== 0) throw new Error(`field 3 has invalid protobuf wire type ${entry.wire}`);
      const nextSource = toExactSafeInteger(entry.value, 'step metadata source');
      if (source !== null && source !== nextSource) {
        throw new Error('field 3 has conflicting repeated values');
      }
      source = nextSource;
    } else if (entry.field === 33) {
      if (entry.wire !== 0) throw new Error(`field 33 has invalid protobuf wire type ${entry.wire}`);
      const nextSteering = toExactSafeInteger(entry.value, 'step metadata steering');
      if (steering !== null && steering !== nextSteering) {
        throw new Error('field 33 has conflicting repeated values');
      }
      steering = nextSteering;
    }
  }
  return { timestampSeconds, source, steering };
}

/**
 * Return the set of `step_index` values among `explicitInputs` that are
 * verified mid-turn steering corrections (field 33 == 1) on a verified
 * Antigravity producer version. Throws an unverified error whenever the
 * conversation database, step correspondence, metadata shape, or producer
 * version cannot be validated so callers preserve established counts. When
 * `options.producerIndexFile` is set, the call reads and may rewrite that
 * per-chain index file, and the caller must hold the chain's exclusive lock.
 */
export function classifyAntigravitySteering(appData, session, explicitInputs, options = {}) {
  if (explicitInputs.length === 0) return new Set();
  const dbPath = path.join(appData, 'conversations', `${session}.db`);
  let stat;
  try {
    stat = fs.lstatSync(dbPath);
  } catch (error) {
    throw new Error(
      `Antigravity turn observation is unverified: conversation metadata database ${dbPath} is unavailable (${error.code ?? error.message})`,
      { cause: error },
    );
  }
  if (!stat.isFile()) {
    throw new Error(`Antigravity turn observation is unverified: ${dbPath} must be a regular file`);
  }

  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch (error) {
    throw new Error(
      `Antigravity turn observation is unverified: built-in node:sqlite is unavailable in this Node runtime (${error.message})`,
      { cause: error },
    );
  }

  const neededSeconds = new Set();
  for (const input of explicitInputs) {
    const stepMs = typeof input.created_at === 'string' ? Date.parse(input.created_at) : Number.NaN;
    if (Number.isFinite(stepMs)) neededSeconds.add(Math.floor(stepMs / 1000));
  }
  const sendsBySecond = collectProducerSendsAndRefreshIndex(appData, session, neededSeconds, options);
  const steeringSteps = new Set();
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const [{ user_version: userVersion } = {}] = db.prepare('PRAGMA user_version').all();
    if (userVersion !== 1) {
      throw new Error(
        `Antigravity turn observation is unverified: unsupported conversation database user_version ${userVersion}`,
      );
    }
    const metas = db
      .prepare('SELECT cascade_id FROM trajectory_meta WHERE LOWER(cascade_id) = ?')
      .all(session.toLowerCase());
    if (metas.length !== 1) {
      throw new Error(
        `Antigravity turn observation is unverified: trajectory_meta has ${metas.length} matching rows for ${session}`,
      );
    }
    const selectStep = db.prepare('SELECT idx, step_type, status, metadata, step_format FROM steps WHERE idx = ?');
    const stepByProducerSecond = new Map();
    for (const input of explicitInputs) {
      const stepMs = typeof input.created_at === 'string' ? Date.parse(input.created_at) : Number.NaN;
      if (!Number.isFinite(stepMs)) {
        throw new Error(
          `Antigravity turn observation is unverified: step ${input.step_index} lacks a valid created_at timestamp`,
        );
      }
      const stepSeconds = Math.floor(stepMs / 1000);
      const row = selectStep.get(input.step_index);
      if (!row || row.step_type !== 14 || row.status !== 3 || row.step_format !== 0) {
        throw new Error(
          `Antigravity turn observation is unverified: step ${input.step_index} does not match expected SQLite user-input metadata`,
        );
      }
      let decoded;
      try {
        decoded = decodeStepMetadata(row.metadata);
      } catch (error) {
        throw new Error(
          `Antigravity turn observation is unverified: step ${input.step_index} metadata could not be decoded (${error.message})`,
          { cause: error },
        );
      }
      if (decoded.source !== 4 || decoded.timestampSeconds === null) {
        throw new Error(
          `Antigravity turn observation is unverified: step ${input.step_index} metadata lacks explicit source or timestamp`,
        );
      }
      if (decoded.timestampSeconds !== stepSeconds) {
        throw new Error(
          `Antigravity turn observation is unverified: step ${input.step_index} metadata timestamp does not match transcript`,
        );
      }
      if (decoded.steering !== null && decoded.steering !== 0 && decoded.steering !== 1) {
        throw new Error(
          `Antigravity turn observation is unverified: step ${input.step_index} has unrecognized steering value ${decoded.steering}`,
        );
      }
      const matchingSends = sendsBySecond.get(decoded.timestampSeconds) ?? [];
      if (matchingSends.length === 0) {
        // Producer log lines carry wall time without a zone, so they are read in
        // this observer's current local zone; a different producer zone or a DST
        // fall-back hour can hide a send that really exists.
        throw new Error(
          `Antigravity turn observation is unverified: expected 1 CLI log producer send matching step ${input.step_index}, found 0; ` +
            "log/cli-*.log times carry no zone and are read in this observer's current local zone, " +
            'so a zone mismatch with the producer or a DST fall-back ambiguity is a possible cause',
        );
      }
      if (matchingSends.length !== 1) {
        throw new Error(
          `Antigravity turn observation is unverified: expected 1 CLI log producer send matching step ${input.step_index}, found ${matchingSends.length}`,
        );
      }
      const [match] = matchingSends;
      if (!match.version || !VERIFIED_STEERING_VERSIONS.includes(match.version)) {
        throw new Error(
          `Antigravity turn observation is unverified: producer version '${match.version ?? 'missing'}' is not in verified versions (${VERIFIED_STEERING_VERSIONS.join(', ')})`,
        );
      }
      const priorStep = stepByProducerSecond.get(decoded.timestampSeconds);
      if (priorStep !== undefined && priorStep !== input.step_index) {
        throw new Error(
          `Antigravity turn observation is unverified: distinct steps ${priorStep} and ${input.step_index} match the same CLI log producer send`,
        );
      }
      stepByProducerSecond.set(decoded.timestampSeconds, input.step_index);
      if (decoded.steering === 1) steeringSteps.add(input.step_index);
    }
  } finally {
    db?.close();
  }
  return steeringSteps;
}
