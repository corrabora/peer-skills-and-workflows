// Coordinator succession counts from synthetic session logs in each engine's
// record shape, through the library and the real entry point, against a
// temporary home and counts file.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assessSuccession,
  emptyCounts,
  environmentSession,
  establishLog,
  locateLog,
  mergeObservation,
  observationFor,
  readCounts,
  readSessionLog,
  sessionIdFromPath,
  writeCounts,
} from '../lib/succession.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tool = path.join(packageRoot, 'tools', 'succession.mjs');
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aw succession-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const lines = (records) => `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;

import { sourceMessages } from '../lib/successor-instructions.mjs';
import { writeAntigravityRegistry, writeAntigravitySteeringMetadata } from '../test-support/antigravity-fixture.mjs';

test('an Antigravity root turn is counted once across repeated model and tool steps', () => {
  const session = '42b81769-b87f-4497-8307-a2314ca9a6d4';
  const appData = path.join(scratch, 'antigravity-cli');
  const directory = path.join(appData, 'brain', session, '.system_generated', 'logs');
  fs.mkdirSync(directory, { recursive: true });
  writeAntigravityRegistry(appData, [[session, '', 0]]);
  const transcript = lines(
    [
      ['USER_EXPLICIT', 'USER_INPUT'],
      ['SYSTEM_SDK', 'SYSTEM_MESSAGE'],
      ['SYSTEM_SDK', 'SYSTEM_MESSAGE'],
      ['MODEL', 'PLANNER_RESPONSE'],
      ['MODEL', 'GENERIC'],
      ['MODEL', 'PLANNER_RESPONSE'],
      ['MODEL', 'GENERIC'],
      ['MODEL', 'PLANNER_RESPONSE'],
      ['SYSTEM', 'SYSTEM_MESSAGE'],
      ['MODEL', 'PLANNER_RESPONSE'],
    ].map(([source, type], step_index) => ({
      step_index,
      source,
      type,
      status: 'DONE',
      created_at: `2026-12-07T03:06:${String(step_index + 1).padStart(2, '0')}Z`,
    })),
  );
  writeAntigravitySteeringMetadata(appData, session, [{ step_index: 0, created_at: '2026-12-07T03:06:01Z' }]);
  const file = path.join(directory, 'transcript.jsonl');
  fs.writeFileSync(file, transcript);

  const observation = readSessionLog('antigravity', transcript, file);
  assert.deepEqual(establishLog('antigravity', file, observation, session), { ok: true, reason: null });
  assert.equal(observation.turns.length, 1);
});

test('Antigravity locateLog finds the root transcript and excludes a native child conversation', () => {
  const rootId = '42b81769-b87f-4497-8307-a2314ca9a6d4';
  const childId = '69476cc7-d800-47a4-bfa2-f443b9d66326';
  const marker = 'aw-coordinator-session-antigravity-locate-0001';
  const home = path.join(scratch, 'antigravity-locate');
  const appData = path.join(home, '.gemini', 'antigravity-cli');
  const rootLog = path.join(appData, 'brain', rootId, '.system_generated', 'logs', 'transcript.jsonl');
  const childLog = path.join(appData, 'brain', childId, '.system_generated', 'logs', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(rootLog), { recursive: true });
  fs.mkdirSync(path.dirname(childLog), { recursive: true });
  writeAntigravityRegistry(appData, [
    [rootId, '', 0],
    [childId, rootId, 1],
  ]);
  const transcript = lines([
    {
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-07T03:06:01Z',
    },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', text: marker },
  ]);
  writeAntigravitySteeringMetadata(appData, rootId, [{ step_index: 0, created_at: '2026-12-07T03:06:01Z' }]);
  fs.writeFileSync(rootLog, transcript);
  fs.writeFileSync(childLog, transcript);

  const bySession = locateLog({ engine: 'antigravity', home, env: {}, session: rootId });
  assert.deepEqual([bySession.log, bySession.session, bySession.basis], [rootLog, rootId, 'given session']);
  assert.throws(
    () => locateLog({ engine: 'antigravity', home, env: {}, session: childId }),
    /no log is established for session .*excluded: .*parent conversation or nonzero nesting depth/,
  );
  const byMarker = locateLog({ engine: 'antigravity', home, env: {}, marker });
  assert.deepEqual([byMarker.log, byMarker.session, byMarker.basis], [rootLog, rootId, 'marker']);
  assert.equal(byMarker.excluded.length, 1);
  assert.equal(byMarker.excluded[0].log, childLog);

  fs.unlinkSync(rootLog);
  assert.throws(
    () => locateLog({ engine: 'antigravity', home, env: {}, marker }),
    /no root session log modified in the window contains the marker; excluded: .*parent conversation or nonzero nesting depth/,
  );
});

test('Antigravity counts a completed checkpoint once across replay', () => {
  const session = '42b81769-b87f-4497-8307-a2314ca9a6d4';
  const appData = path.join(scratch, 'antigravity-checkpoint');
  const file = path.join(appData, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAntigravityRegistry(appData, [[session, '', 0]]);
  const checkpoint = {
    step_index: 50,
    type: 'CHECKPOINT',
    source: 'SYSTEM',
    status: 'DONE',
    created_at: '2026-12-07T03:13:08Z',
  };
  const transcript = lines([
    { step_index: 47, type: 'CHECKPOINT', source: 'SYSTEM', status: 'RUNNING' },
    {
      step_index: 48,
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: '<USER_REQUEST>\n/compact\n</USER_REQUEST>',
    },
    { step_index: 49, type: 'SYSTEM_MESSAGE', source: 'SYSTEM_SDK', status: 'DONE' },
    checkpoint,
    checkpoint,
    { step_index: 51, type: 'SYSTEM_MESSAGE', source: 'SYSTEM', status: 'DONE' },
  ]);
  fs.writeFileSync(file, transcript);

  const observation = readSessionLog('antigravity', transcript, file);
  assert.deepEqual(
    observation.compactions.map(({ at }) => at),
    [checkpoint.created_at],
  );
});

test('Antigravity does not count the explicit compact request as another root turn', () => {
  const session = '42b81769-b87f-4497-8307-a2314ca9a6d4';
  const appData = path.join(scratch, 'antigravity-compact-input');
  const file = path.join(appData, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAntigravityRegistry(appData, [[session, '', 0]]);
  const prompt = { type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE' };
  const transcript = lines([
    {
      ...prompt,
      step_index: 0,
      created_at: '2026-12-07T03:10:00Z',
      content: '<USER_REQUEST>\nOriginal task\n</USER_REQUEST>',
    },
    {
      ...prompt,
      step_index: 1,
      created_at: '2026-12-07T03:11:00Z',
      content: '<USER_REQUEST>\n/compact\n</USER_REQUEST>',
    },
    { step_index: 2, type: 'CHECKPOINT', source: 'SYSTEM', status: 'DONE' },
    {
      ...prompt,
      step_index: 3,
      created_at: '2026-12-07T03:12:00Z',
      content: '<USER_REQUEST>\nContinue the original task\n</USER_REQUEST>',
    },
  ]);
  writeAntigravitySteeringMetadata(appData, session, [
    { step_index: 0, created_at: '2026-12-07T03:10:00Z' },
    { step_index: 3, created_at: '2026-12-07T03:12:00Z' },
  ]);
  fs.writeFileSync(file, transcript);

  const observation = readSessionLog('antigravity', transcript, file);
  assert.deepEqual(
    observation.turns.map(({ id }) => id),
    ['step-0', 'step-3'],
  );
});

test('Antigravity counts the fresh input after native mid-turn steering', () => {
  const session = 'b3002af0-19e1-4d0f-8dc7-059bf8a8d09b';
  const appData = path.join(scratch, 'antigravity-steering');
  const file = path.join(appData, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAntigravityRegistry(appData, [[session, '', 0]]);
  const inputs = [
    [0, new Date(2026, 11, 6, 20, 21, 14), 'Start the task.'],
    [5, new Date(2026, 11, 6, 20, 21, 18), 'Steer this same turn.'],
    [15, new Date(2026, 11, 6, 20, 23, 42), 'Start the next turn.'],
  ];
  const transcript = lines(
    inputs.map(([step_index, time, text]) => ({
      step_index,
      created_at: time.toISOString(),
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>`,
    })),
  );
  fs.writeFileSync(file, transcript);
  const { logFile: versionLog } = writeAntigravitySteeringMetadata(
    appData,
    session,
    inputs.map(([step_index, time]) => ({
      step_index,
      created_at: time.toISOString(),
      steering: step_index === 5,
    })),
  );

  const observation = readSessionLog('antigravity', transcript, file);
  assert.deepEqual(
    observation.turns.map(({ id }) => id),
    ['step-0', 'step-15'],
  );

  const prior = emptyCounts();
  const counts = mergeObservation(prior, { engine: 'antigravity', log: file, observation });
  const before = structuredClone(counts);
  const verifiedLog = fs.readFileSync(versionLog, 'utf8');
  fs.writeFileSync(versionLog, verifiedLog.replace('1.5.25', '0.0.0-unverified'));
  const unverified = observationFor('antigravity', file, transcript, counts);
  assert.match(unverified.turnsUnverified, /unverified.*version/i);
  const merged = mergeObservation(counts, { engine: 'antigravity', log: file, observation: unverified });
  assert.deepEqual(merged.sessions[0].turns, before.sessions[0].turns);
  assert.match(merged.sessions[0].turnsUnverified, /unverified.*version/i);
  assert.deepEqual(counts, before);
});

for (const version of ['1.5.25', '1.5.26']) {
  test(`Antigravity classifies native mid-turn steering from verified producer ${version}`, () => {
    const session = '7f3c2a10-5b4e-4c8d-9e21-0a6b3c4d5e6f';
    const appData = path.join(scratch, `antigravity-steering-${version}`);
    const file = path.join(appData, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeAntigravityRegistry(appData, [[session, '', 0]]);
    const inputs = [
      [0, new Date(2026, 11, 8, 11, 15, 32), 'Run the slow command.'],
      [3, new Date(2026, 11, 8, 11, 15, 40), 'Correct the running task.'],
      [7, new Date(2026, 11, 8, 11, 16, 9), 'Start a fresh turn.'],
    ];
    const transcript = lines(
      inputs.map(([step_index, time, text]) => ({
        step_index,
        created_at: time.toISOString(),
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        status: 'DONE',
        content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>`,
      })),
    );
    fs.writeFileSync(file, transcript);
    writeAntigravitySteeringMetadata(
      appData,
      session,
      inputs.map(([step_index, time]) => ({ step_index, created_at: time.toISOString(), steering: step_index === 3 })),
      { version },
    );

    const observation = observationFor('antigravity', file, transcript, emptyCounts());
    assert.deepEqual(
      observation.turns.map(({ id }) => id),
      ['step-0', 'step-7'],
    );
  });
}

const metadataCases = [
  { label: 'missing step', sql: 'DELETE FROM steps WHERE idx = 5', error: /unverified.*step 5/i },
  {
    label: 'mismatched step timestamp',
    sql: 'UPDATE steps SET metadata = (SELECT metadata FROM steps WHERE idx = 0) WHERE idx = 5',
    error: /unverified.*timestamp/i,
  },
  { label: 'field 33 with an invalid wire type', suffix: [0x8a, 0x02, 1, 1], error: /unverified.*metadata/i },
  {
    label: 'repeated field 33 with conflicting values',
    suffix: [0x88, 0x02, 1, 0x88, 0x02, 0],
    error: /unverified.*metadata/i,
  },
  { label: 'protobuf field number zero', suffix: [0, 0], error: /unverified.*metadata/i },
  {
    label: 'a protobuf tag wider than 32 bits',
    suffix: [0xa0, 0x80, 0x80, 0x80, 0x10, 0],
    error: /unverified.*metadata/i,
  },
  {
    label: 'a protobuf varint wider than 64 bits',
    suffix: [0x20, ...Array(9).fill(0x80), 2],
    error: /unverified.*metadata/i,
  },
  {
    label: 'conflicting seconds inside one metadata timestamp',
    // Repeat the fixture's timestamp message and append another seconds field to it.
    suffix: (metadata) => [10, metadata[1] + 2, ...metadata.subarray(2, 2 + metadata[1]), 8, 0],
    error: /unverified.*metadata/i,
  },
  { label: 'missing producer log', producer: (file) => fs.unlinkSync(file), error: /unverified.*producer/i },
  {
    label: 'a version string outside the producer diagnostic',
    producer: (file) => {
      const log = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(
        file,
        log.replace('server.go:3069] Language server version:', 'tool.go:123] Echoed: Language server version:'),
      );
    },
    error: /unverified.*version/i,
  },
];

for (const [caseIndex, { label, sql, suffix, producer, error }] of metadataCases.entries()) {
  test(`Antigravity preserves counts and retains JSONL text with ${label}`, () => {
    const engine = 'antigravity';
    const session = 'b3002af0-19e1-4d0f-8dc7-059bf8a8d09b';
    const appData = path.join(scratch, `antigravity-metadata-${caseIndex}`);
    const log = path.join(appData, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl');
    const input = { type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE' };
    const original = {
      ...input,
      step_index: 0,
      created_at: '2026-12-07T03:10:00Z',
      content: '<USER_REQUEST>\nStart the task.\n</USER_REQUEST>',
    };
    const correction = {
      ...input,
      step_index: 5,
      created_at: '2026-12-07T03:10:04Z',
      content: '<USER_REQUEST>\nCorrect the task.\n</USER_REQUEST>',
    };
    fs.mkdirSync(path.dirname(log), { recursive: true });
    writeAntigravityRegistry(appData, [[session, '', 0]]);
    const { dbFile, logFile } = writeAntigravitySteeringMetadata(appData, session, [original, correction]);
    const empty = emptyCounts();
    const observation = observationFor(engine, log, lines([original]), empty);
    const counts = mergeObservation(empty, { engine, log, observation });
    const before = structuredClone(counts);

    if (producer) producer(logFile);
    else {
      const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
      const db = new DatabaseSync(dbFile);
      try {
        if (sql) db.exec(sql);
        else {
          const { metadata } = db.prepare('SELECT metadata FROM steps WHERE idx = 5').get();
          const appended = typeof suffix === 'function' ? suffix(metadata) : suffix;
          db.prepare('UPDATE steps SET metadata = ? WHERE idx = 5').run(Uint8Array.from([...metadata, ...appended]));
        }
      } finally {
        db.close();
      }
    }
    const transcript = lines([original, correction]);
    fs.writeFileSync(log, transcript);
    const unverified = observationFor(engine, log, transcript, counts);
    assert.match(unverified.turnsUnverified, error);
    const merged = mergeObservation(counts, { engine, log, observation: unverified });
    assert.deepEqual(merged.sessions[0].turns, before.sessions[0].turns);
    assert.match(merged.sessions[0].turnsUnverified, error);
    assert.deepEqual(counts, before);
    const captured = sourceMessages({ engine, session, log }, Buffer.from(transcript), 1);
    assert.deepEqual(
      captured.entries.map(({ texts }) => texts),
      [['Start the task.'], ['Correct the task.']],
    );
  });
}

test('Antigravity refuses when two distinct input steps would reuse one producer send, preserving counts and JSONL text', () => {
  const engine = 'antigravity';
  const session = 'c4002af0-19e1-4d0f-8dc7-059bf8a8d09c';
  const appData = path.join(scratch, 'antigravity-shared-producer-send');
  const log = path.join(appData, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl');
  const input = { type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE' };
  const original = {
    ...input,
    step_index: 0,
    created_at: '2026-12-07T03:10:00Z',
    content: '<USER_REQUEST>\nStart the task.\n</USER_REQUEST>',
  };
  const firstSameSecond = {
    ...input,
    step_index: 5,
    created_at: '2026-12-07T03:10:04.100Z',
    content: '<USER_REQUEST>\nFirst correction.\n</USER_REQUEST>',
  };
  const secondSameSecond = {
    ...input,
    step_index: 6,
    created_at: '2026-12-07T03:10:04.800Z',
    content: '<USER_REQUEST>\nSecond correction.\n</USER_REQUEST>',
  };
  fs.mkdirSync(path.dirname(log), { recursive: true });
  writeAntigravityRegistry(appData, [[session, '', 0]]);
  const { logFile } = writeAntigravitySteeringMetadata(appData, session, [original, firstSameSecond, secondSameSecond]);
  // Keep only one producer send line for the shared 03:10:04 second so both
  // distinct steps (5 and 6) would otherwise reuse the sole send event.
  const logLines = fs.readFileSync(logFile, 'utf8').split('\n');
  let dropped = false;
  const trimmed = logLines.filter((line) => {
    if (!dropped && line.includes('Sending user message to conversation') && line.includes(':10:04.')) {
      dropped = true;
      return false;
    }
    return true;
  });
  assert.equal(dropped, true);
  fs.writeFileSync(logFile, trimmed.join('\n'));

  const empty = emptyCounts();
  const initialObservation = observationFor(engine, log, lines([original]), empty);
  const counts = mergeObservation(empty, { engine, log, observation: initialObservation });
  const before = structuredClone(counts);
  // Replaying the same step in one transcript remains valid and idempotent.
  const replayed = observationFor(engine, log, lines([original, original]), counts);
  assert.equal(replayed.turns.length, 1);

  const transcript = lines([original, firstSameSecond, secondSameSecond]);
  fs.writeFileSync(log, transcript);
  const unverified = observationFor(engine, log, transcript, counts);
  assert.match(unverified.turnsUnverified, /unverified: distinct steps 5 and 6 match the same CLI log producer send/);
  const merged = mergeObservation(counts, { engine, log, observation: unverified });
  assert.deepEqual(merged.sessions[0].turns, before.sessions[0].turns);
  assert.match(
    merged.sessions[0].turnsUnverified,
    /unverified: distinct steps 5 and 6 match the same CLI log producer send/,
  );
  assert.deepEqual(counts, before);
  const captured = sourceMessages({ engine, session, log }, Buffer.from(transcript), 1);
  assert.deepEqual(
    captured.entries.map(({ texts }) => texts),
    [['Start the task.'], ['First correction.'], ['Second correction.']],
  );
});

test('Antigravity scans producer logs in chunks and retains cross-file send ambiguity', (t) => {
  const engine = 'antigravity';
  const session = 'b3002af0-19e1-4d0f-8dc7-059bf8a8d09b';
  const appData = path.join(scratch, 'antigravity-producer-chunks');
  const log = path.join(appData, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl');
  const input = {
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    step_index: 0,
    created_at: '2026-12-07T03:10:00Z',
  };
  fs.mkdirSync(path.dirname(log), { recursive: true });
  writeAntigravityRegistry(appData, [[session, '', 0]]);
  const { logFile } = writeAntigravitySteeringMetadata(appData, session, [input]);
  const [version, send] = fs.readFileSync(logFile, 'utf8').split('\n');
  // The send follows many terminated lines and is itself the final fragment.
  fs.writeFileSync(logFile, `${version}\r\n${'unrelated log entry with Unicode café\r\n'.repeat(32768)}${send}`);
  const competingLog = logFile.replace('_000000.log', '_000001.log');
  const producerLogs = new Set([logFile, competingLog]);
  const wholeFileReads = [];
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...options) => {
    if (producerLogs.has(file)) wholeFileReads.push(file);
    return read(file, ...options);
  });

  const transcript = lines([input]);
  const empty = emptyCounts();
  const observation = observationFor(engine, log, transcript, empty);
  assert.deepEqual(
    observation.turns.map(({ id }) => id),
    ['step-0'],
  );
  const counts = mergeObservation(empty, { engine, log, observation });
  const before = structuredClone(counts);

  fs.writeFileSync(competingLog, `${version.replace('1.5.25', '1.5.26')}\n${send}\n`);
  const unverified = observationFor(engine, log, transcript, counts);
  assert.match(unverified.turnsUnverified, /unverified: expected 1 .* found 2/);
  const merged = mergeObservation(counts, { engine, log, observation: unverified });
  assert.deepEqual(merged.sessions[0].turns, before.sessions[0].turns);
  assert.match(merged.sessions[0].turnsUnverified, /unverified: expected 1 .* found 2/);
  assert.deepEqual(counts, before);
  assert.deepEqual(wholeFileReads, []);
});

test('Antigravity refuses new counts when the root conversation registry becomes unavailable', () => {
  const session = '42b81769-b87f-4497-8307-a2314ca9a6d4';
  const appData = path.join(scratch, 'antigravity-registry-loss');
  const log = path.join(appData, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  writeAntigravityRegistry(appData, [[session, '', 0]]);
  const engine = 'antigravity';
  const step = { source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE' };
  const first = lines([{ ...step, step_index: 0, created_at: '2026-12-07T03:10:00Z' }]);
  writeAntigravitySteeringMetadata(appData, session, [
    { step_index: 0, created_at: '2026-12-07T03:10:00Z' },
    { step_index: 1, created_at: '2026-12-07T03:10:10Z' },
  ]);
  fs.writeFileSync(log, first);
  const before = emptyCounts();
  const counts = mergeObservation(before, { engine, log, observation: observationFor(engine, log, first, before) });
  fs.unlinkSync(path.join(appData, 'conversation_summaries.db'));
  const next = first + lines([{ ...step, step_index: 1, created_at: '2026-12-07T03:10:10Z' }]);
  fs.writeFileSync(log, next);

  assert.throws(() => observationFor(engine, log, next, counts), /conversation registry .* unavailable/);
});

test('Antigravity root identity distinguishes missing built-in node:sqlite from an unreadable conversation registry', () => {
  const session = '42b81769-b87f-4497-8307-a2314ca9a6d4';
  const appData = path.join(scratch, 'antigravity-sqlite-prerequisite');
  const log = path.join(appData, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  writeAntigravityRegistry(appData, [[session, '', 0]]);
  const engine = 'antigravity';
  const transcript = lines([
    { source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', step_index: 0, created_at: '2026-12-07T03:10:00Z' },
  ]);
  fs.writeFileSync(log, transcript);

  const load = Module._load;
  Module._load = function blockSqlite(request, ...rest) {
    if (request === 'node:sqlite') {
      throw Object.assign(new Error('No such built-in module: node:sqlite'), { code: 'ERR_UNKNOWN_BUILTIN_MODULE' });
    }
    return load.call(this, request, ...rest);
  };
  let missingModule;
  try {
    missingModule = readSessionLog(engine, transcript, log);
    assert.throws(() => observationFor(engine, log, transcript, emptyCounts()), /cannot corroborate root identity/);
  } finally {
    Module._load = load;
  }
  assert.equal(missingModule.identity, 'missing');
  assert.match(missingModule.reason, /built-in node:sqlite is unavailable/);
  assert.match(missingModule.reason, /Node\.js 22\.13 or later/);
  assert.ok(missingModule.reason.includes(process.execPath), 'the refusal names the node executable to check');
  assert.doesNotMatch(missingModule.reason, /unable to read conversation registry/);

  fs.writeFileSync(path.join(appData, 'conversation_summaries.db'), 'not a SQLite database');
  const unreadable = readSessionLog(engine, transcript, log);
  assert.equal(unreadable.identity, 'missing');
  assert.match(unreadable.reason, /unable to read conversation registry/);
  assert.doesNotMatch(unreadable.reason, /Node\.js 22\.13|built-in node:sqlite is unavailable/);
});

test('Antigravity reports local-zone mismatch as a possible cause when a producer-log wall time differs from the observer zone', () => {
  const engine = 'antigravity';
  const session = '8d4e1f20-6c5b-4a9e-8f31-1b7c4d5e6f70';
  const appData = path.join(scratch, 'antigravity-local-zone-mismatch');
  const log = path.join(appData, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  writeAntigravityRegistry(appData, [[session, '', 0]]);
  const step = { type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE' };
  const first = {
    ...step,
    step_index: 0,
    created_at: '2026-12-07T03:10:00Z',
    content: '<USER_REQUEST>\nStart task.\n</USER_REQUEST>',
  };
  const second = {
    ...step,
    step_index: 5,
    created_at: '2026-12-07T03:15:00Z',
    content: '<USER_REQUEST>\nFollow up.\n</USER_REQUEST>',
  };
  const { logFile } = writeAntigravitySteeringMetadata(appData, session, [first, second]);
  const initialTranscript = lines([first]);
  fs.writeFileSync(log, initialTranscript);
  const empty = emptyCounts();
  const counts = mergeObservation(empty, {
    engine,
    log,
    observation: observationFor(engine, log, initialTranscript, empty),
  });
  const established = structuredClone(counts.sessions[0].turns);
  assert.deepEqual(established, { count: 1, ids: ['step-0'] });

  // Shift the second send's zoneless wall time by one hour so it fails to match
  // in the observer's current local zone regardless of the host's configured TZ.
  const pad2 = (n) => String(n).padStart(2, '0');
  const secondLocal = new Date(second.created_at);
  const shifted = new Date(Date.parse(second.created_at) + 3600_000);
  const originalStamp = `I${pad2(secondLocal.getMonth() + 1)}${pad2(secondLocal.getDate())} ${pad2(secondLocal.getHours())}:${pad2(secondLocal.getMinutes())}:${pad2(secondLocal.getSeconds())}.`;
  const shiftedStamp = `I${pad2(shifted.getMonth() + 1)}${pad2(shifted.getDate())} ${pad2(shifted.getHours())}:${pad2(shifted.getMinutes())}:${pad2(shifted.getSeconds())}.`;
  const rawLog = fs.readFileSync(logFile, 'utf8');
  assert.ok(rawLog.includes(originalStamp), 'fixture log contains the second send timestamp');
  fs.writeFileSync(logFile, rawLog.replace(originalStamp, shiftedStamp));

  const transcript = lines([first, second]);
  fs.writeFileSync(log, transcript);
  const unverified = observationFor(engine, log, transcript, counts);
  assert.match(unverified.turnsUnverified, /expected 1 CLI log producer send matching step 5, found 0/);
  assert.match(unverified.turnsUnverified, /local (?:time)?zone/i);
  assert.match(unverified.turnsUnverified, /DST|daylight[- ]saving/i);
  assert.match(unverified.turnsUnverified, /possible cause/i);
  const merged = mergeObservation(counts, { engine, log, observation: unverified });
  assert.deepEqual(merged.sessions[0].turns, established);
  assert.equal(merged.sessions[0].turnsUnverified, unverified.turnsUnverified);
});

test('Antigravity keeps an established due turn count across lost steering verification without adding unverified turns', () => {
  const engine = 'antigravity';
  const session = '6f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
  const appData = path.join(scratch, 'antigravity-threshold-outage');
  const log = path.join(appData, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl');
  const input = (step_index) => ({
    type: 'USER_INPUT',
    source: 'USER_EXPLICIT',
    status: 'DONE',
    step_index,
    created_at: new Date(Date.parse('2026-12-07T03:20:00Z') + step_index * 10_000).toISOString(),
    content: `<USER_REQUEST>\nRequest ${step_index}.\n</USER_REQUEST>`,
  });
  fs.mkdirSync(path.dirname(log), { recursive: true });
  writeAntigravityRegistry(appData, [[session, '', 0]]);
  const { dbFile } = writeAntigravitySteeringMetadata(appData, session, [input(0), input(2), input(4)]);
  const verifiedTranscript = lines([input(0), input(2)]);
  fs.writeFileSync(log, verifiedTranscript);
  const empty = emptyCounts();
  const counts = mergeObservation(empty, {
    engine,
    log,
    observation: observationFor(engine, log, verifiedTranscript, empty),
  });
  const verifiedTurns = structuredClone(counts.sessions[0].turns);
  assert.equal(verifiedTurns.count, 2);
  const thresholds = { 'compaction-threshold': 3, 'turn-threshold': 2 };
  assert.deepEqual(assessSuccession(counts, thresholds).reasons, ['turns 2 of 2']);

  // A third input arrives while the private conversation database is unavailable.
  const transcript = lines([input(0), input(2), input(4)]);
  fs.writeFileSync(log, transcript);
  fs.unlinkSync(dbFile);
  const unverified = observationFor(engine, log, transcript, counts);
  assert.match(unverified.turnsUnverified, /conversation metadata database .* is unavailable/);
  const merged = mergeObservation(counts, { engine, log, observation: unverified });
  assert.deepEqual(merged.sessions[0].turns, verifiedTurns);

  const assessment = assessSuccession(merged, thresholds);
  assert.equal(assessment.due, true);
  assert.deepEqual(assessment.reasons, ['turns 2 of 2']);
  assert.equal(assessment.turns.count, 2);
  assert.equal(assessment.turns.verified, false);
  assert.match(assessment.turns.unverified, /unavailable/);

  // The CLI reports the same established due result with exit 3 and persists no new turn.
  const countsFile = path.join(appData, 'counts.json');
  writeCounts(countsFile, counts);
  const cliThresholds = ['--compaction-threshold', '3', '--turn-threshold', '2'];
  for (const args of [
    ['observe', '--engine', engine, '--log', log, '--counts', countsFile, ...cliThresholds],
    ['show', '--counts', countsFile, ...cliThresholds],
  ]) {
    const result = run(args);
    assert.equal(result.status, 3, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.due, true);
    assert.deepEqual(report.reasons, ['turns 2 of 2']);
    assert.equal(report.turns.count, 2);
    assert.equal(report.turns.verified, false);
    assert.match(report.turns.unverified, /unavailable/);
    assert.deepEqual(readCounts(countsFile).sessions[0].turns, verifiedTurns);
  }
});

test('a Claude compaction boundary is not evidence of the session beginning', () => {
  const records = [
    {
      type: 'system',
      subtype: 'compact_boundary',
      sessionId: 'coordinator',
      uuid: 'compact',
      parentUuid: null,
      logicalParentUuid: 'earlier',
    },
    {
      type: 'user',
      sessionId: 'coordinator',
      uuid: 'summary',
      parentUuid: 'compact',
      isCompactSummary: true,
      message: { content: 'Earlier work.' },
    },
    { type: 'user', sessionId: 'coordinator', uuid: 'next', parentUuid: 'summary', message: { content: 'Continue.' } },
  ];
  const side = {
    type: 'user',
    sessionId: 'coordinator',
    uuid: 'side',
    parentUuid: null,
    isSidechain: true,
    message: { content: 'Side task.' },
  };
  for (const prefix of [[], [side]]) {
    const observation = readSessionLog('claude', lines([...prefix, ...records]));
    assert.equal(observation.startObserved, false);
    const counts = mergeObservation(emptyCounts(), {
      engine: 'claude',
      log: 'synthetic.jsonl',
      at: '2026-10-24T00:00:00Z',
      observation,
    });
    assert.equal(counts.sessions[0].lowerBound, true);
    assert.equal(counts.sessions[0].turns.count, 1);
    assert.equal(counts.sessions[0].compactions.count, 1);
  }
  assert.equal(
    readSessionLog(
      'claude',
      lines([
        { ...side, parentUuid: 'missing-side-parent' },
        { type: 'user', sessionId: 'coordinator', uuid: 'root', parentUuid: null, message: { content: 'Root task.' } },
      ]),
    ).startObserved,
    true,
  );
});

function recordedCounts() {
  return mergeObservation(emptyCounts(), {
    engine: 'codex',
    log: 'synthetic.jsonl',
    at: '2026-10-19T00:00:00Z',
    observation: readSessionLog('codex', lines(codexLog('coordinator', [{ kind: 'turn', id: 'turn-1' }]))),
  });
}

function malformedCounts() {
  const cases = [];
  const add = (label, change, reason) => {
    const data = recordedCounts();
    change(data);
    cases.push({ label, text: JSON.stringify(data, null, 1), reason });
  };
  cases.push({ label: 'invalid JSON', text: '{bad json', reason: /invalid JSON/ });
  for (const data of [null, [], {}, { ...emptyCounts(), sessions: {} }, { ...emptyCounts(), version: 2 }]) {
    cases.push({
      label: `bad envelope ${JSON.stringify(data)}`,
      text: JSON.stringify(data),
      reason: /not a version 1 counts file/,
    });
  }
  for (const key of ['format', 'version', 'sessions'])
    add(
      `missing ${key}`,
      (data) => {
        delete data[key];
      },
      /not a version 1 counts file/,
    );
  add(
    'missing current',
    (data) => {
      delete data.current;
    },
    /at current:/,
  );
  for (const value of [null, '', ' ', 4, {}, 'missing-session']) {
    add(
      `incoherent current ${JSON.stringify(value)}`,
      (data) => {
        data.current = value;
      },
      /at current:/,
    );
  }
  add(
    'empty sessions with current',
    (data) => {
      data.sessions = [];
    },
    /at current:/,
  );
  add(
    'empty sessions missing current',
    (data) => {
      data.sessions = [];
      delete data.current;
    },
    /at current:/,
  );
  for (const value of [null, [], 'session'])
    add(
      `bad session object ${JSON.stringify(value)}`,
      (data) => {
        data.sessions[0] = value;
      },
      /sessions\[0\]:/,
    );
  for (const key of ['session', 'engine', 'log', 'firstObservedAt', 'lastObservedAt', 'lowerBound']) {
    add(
      `missing ${key}`,
      (data) => {
        delete data.sessions[0][key];
      },
      new RegExp(`sessions\\[0\\]\\.${key}:`),
    );
  }
  for (const [key, value] of [
    ['session', ' '],
    ['session', 7],
    ['session', {}],
    ['engine', 'other'],
    ['engine', 1],
    ['log', ''],
    ['log', []],
    ['firstObservedAt', null],
    ['firstObservedAt', 1],
    ['lastObservedAt', ''],
    ['lastObservedAt', {}],
    ['lowerBound', 'false'],
    ['lowerBound', 0],
  ]) {
    add(
      `bad ${key} ${JSON.stringify(value)}`,
      (data) => {
        data.sessions[0][key] = value;
      },
      new RegExp(`sessions\\[0\\]\\.${key}:`),
    );
  }
  add(
    'duplicate sessions',
    (data) => {
      data.sessions.push(structuredClone(data.sessions[0]));
    },
    /duplicates a session identity/,
  );
  add(
    'duplicate session with another engine',
    (data) => {
      data.sessions.push({ ...structuredClone(data.sessions[0]), engine: 'claude' });
    },
    /duplicates a session identity/,
  );
  add(
    'malformed historical session',
    (data) => {
      data.sessions.unshift({ ...structuredClone(data.sessions[0]), session: 'predecessor', lowerBound: 'unknown' });
    },
    /sessions\[0\]\.lowerBound:/,
  );
  for (const key of ['turns', 'compactions']) {
    const reason = new RegExp(`sessions\\[0\\]\\.${key}`);
    add(
      `missing ${key}`,
      (data) => {
        delete data.sessions[0][key];
      },
      reason,
    );
    for (const value of [null, [], 0])
      add(
        `bad ${key} object ${JSON.stringify(value)}`,
        (data) => {
          data.sessions[0][key] = value;
        },
        reason,
      );
    for (const field of ['count', 'ids'])
      add(
        `missing ${key}.${field}`,
        (data) => {
          delete data.sessions[0][key][field];
        },
        reason,
      );
    for (const value of ['unknown', '0', null, true, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, {}, []]) {
      add(
        `bad ${key}.count ${JSON.stringify(value)}`,
        (data) => {
          data.sessions[0][key].count = value;
        },
        /safe nonnegative integer/,
      );
    }
    for (const value of [null, 'turn-1', {}, [null], [1], [{}], [''], [' '], ['same', 'same']]) {
      add(
        `bad ${key}.ids ${JSON.stringify(value)}`,
        (data) => {
          data.sessions[0][key].ids = value;
        },
        reason,
      );
    }
    add(
      `${key} count exceeds ids, including lower bounds`,
      (data) => {
        data.sessions[0].lowerBound = true;
        data.sessions[0][key] = { count: 2, ids: ['one'] };
      },
      /count must equal/,
    );
    add(
      `${key} count below ids`,
      (data) => {
        data.sessions[0][key] = { count: 0, ids: ['one'] };
      },
      /count must equal/,
    );
  }
  cases.push({
    label: 'nonfinite JSON count',
    text: JSON.stringify(recordedCounts()).replace('"count":1', '"count":1e400'),
    reason: /safe nonnegative integer/,
  });
  return cases;
}

test('the counts decoder refuses malformed v1 structure, identities, fields and count/event contradictions without changing bytes', () => {
  const file = path.join(scratch, 'invalid-decoder-counts.json');
  for (const { label, text, reason } of malformedCounts()) {
    fs.writeFileSync(file, text);
    assert.throws(
      () => readCounts(file),
      (error) => error.message.includes(file) && reason.test(error.message) && /restore.*report/.test(error.message),
      label,
    );
    assert.equal(fs.readFileSync(file, 'utf8'), text, label);
  }
});

test('persisted empty, zero, historical, lower-bound and resumed counts retain writer meaning and arbitrary text identities', () => {
  const file = path.join(scratch, 'valid-decoder-counts.json');
  assert.deepEqual(readCounts(file), emptyCounts(), 'an absent file is initial state');
  assert.equal(fs.existsSync(file), false, 'reading initial state creates nothing');
  writeCounts(file, emptyCounts());
  assert.deepEqual(readCounts(file), emptyCounts(), 'an empty v1 record is initial state');
  let counts = mergeObservation(readCounts(file), {
    engine: 'claude',
    log: 'synthetic-predecessor.jsonl',
    observation: readSessionLog('claude', lines(claudeLog('predecessor', [{ kind: 'prompt', id: 'earlier-turn' }]))),
    lowerBound: true,
  });
  counts = mergeObservation(counts, {
    engine: 'codex',
    log: 'synthetic.jsonl',
    observation: readSessionLog('codex', lines(codexLog('current-session', []))),
  });
  writeCounts(file, counts);
  assert.deepEqual(readCounts(file), counts);
  const limits = { 'compaction-threshold': 3, 'turn-threshold': 40 };
  const zero = assessSuccession(readCounts(file), limits);
  assert.deepEqual([zero.turns.count, zero.compactions.count, zero.due], [0, 0, false]);
  assert.deepEqual(zero.earlierSessions, [
    { session: 'predecessor', engine: 'claude', turns: 1, compactions: 0, lowerBound: true },
  ]);
  const observation = readSessionLog(
    'codex',
    lines(
      codexLog('current-session', [
        { kind: 'turn', id: 'opaque/event:1' },
        { kind: 'compact', id: 'window:1' },
      ]),
    ),
  );
  counts = mergeObservation(readCounts(file), { engine: 'codex', log: 'synthetic.jsonl', observation });
  writeCounts(file, counts);
  const replay = mergeObservation(readCounts(file), { engine: 'codex', log: 'synthetic.jsonl', observation });
  assert.deepEqual(
    replay.sessions.map(({ turns, compactions }) => [turns.count, compactions.count]),
    [
      [1, 0],
      [1, 1],
    ],
  );
  writeCounts(file, replay);
  const decoded = readCounts(file);
  assert.equal(assessSuccession(decoded, limits).due, false);
  assert.deepEqual(assessSuccession(decoded, { ...limits, 'turn-threshold': 1 }).reasons, ['turns 1 of 1']);
  assert.deepEqual(assessSuccession(decoded, { ...limits, 'compaction-threshold': 1 }).reasons, [
    'completed compactions 1 of 1',
  ]);
});

test('CLI show and observe return errors without normal due output or overwriting malformed counts', () => {
  const dir = path.join(scratch, 'invalid-cli');
  fs.mkdirSync(dir);
  const file = path.join(dir, 'counts.json');
  const log = path.join(dir, 'synthetic.jsonl');
  fs.writeFileSync(log, lines(codexLog('coordinator', [{ kind: 'turn', id: 'new-turn' }])));
  for (const { label, text, reason } of malformedCounts()) {
    fs.writeFileSync(file, text);
    for (const command of ['show', 'observe']) {
      const args = [command, '--counts', file, '--compaction-threshold', '3', '--turn-threshold', '40'];
      if (command === 'observe') args.push('--engine', 'codex', '--log', log);
      const result = run(args);
      assert.equal(result.status, 1, `${command}, ${label}: ${result.stdout} ${result.stderr}`);
      assert.equal(result.stdout, '', `${command}, ${label}: no ordinary due/not-due JSON`);
      assert.ok(
        result.stderr.startsWith('succession: ') && result.stderr.includes(file),
        `${command}, ${label}: ${result.stderr}`,
      );
      assert.match(result.stderr, reason, `${command}, ${label}`);
      assert.match(result.stderr, /restore.*report/, `${command}, ${label}`);
      assert.equal(fs.readFileSync(file, 'utf8'), text, `${command}, ${label}: invalid bytes unchanged`);
      assert.deepEqual(
        fs.readdirSync(dir).sort(),
        ['counts.json', 'synthetic.jsonl'],
        'no replacement or temporary file',
      );
    }
  }
});

// Claude Code: chained entries; a prompt is a text `user` entry.
function claudeLog(session, events, { fromStart = true } = {}) {
  let parent = fromStart ? null : 'missing-parent';
  let n = 0;
  const entry = (fields) => {
    const uuid = `${session}-u${(n += 1)}`;
    const record = {
      parentUuid: parent,
      isSidechain: false,
      sessionId: session,
      uuid,
      timestamp: `2026-10-17T10:00:${String(n).padStart(2, '0')}Z`,
      ...fields,
    };
    parent = uuid;
    return record;
  };
  const records = [
    { type: 'permission-mode', permissionMode: 'default' },
    entry({ type: 'attachment', attachment: { type: 'hook_success' } }),
  ];
  for (const event of events) {
    switch (event.kind) {
      case 'prompt':
        records.push(
          entry({ type: 'user', promptId: event.id, message: { role: 'user', content: event.text ?? 'go on' } }),
        );
        break;
      case 'prompt-blocks':
        records.push(
          entry({
            type: 'user',
            promptId: event.id,
            message: { role: 'user', content: [{ type: 'text', text: 'orchestration message' }] },
          }),
        );
        break;
      case 'tool':
        records.push(entry({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash' }] } }));
        records.push(
          entry({
            type: 'user',
            promptId: event.id,
            message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] },
          }),
        );
        break;
      case 'steer':
        records.push(entry({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'also check X' } }));
        break;
      case 'meta':
        records.push(entry({ type: 'user', isMeta: true, message: { role: 'user', content: 'caveat' } }));
        break;
      case 'sidechain':
        records.push({
          ...entry({ type: 'user', promptId: 'side', message: { role: 'user', content: 'worker prompt' } }),
          isSidechain: true,
        });
        break;
      case 'compact':
        records.push(entry({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto' } }));
        records.push(
          entry({
            type: 'user',
            isCompactSummary: true,
            message: { role: 'user', content: 'summary of earlier work' },
          }),
        );
        break;
      default:
        throw new Error(event.kind);
    }
  }
  return records;
}

// Codex: session_meta first; task_started per turn; top-level compacted records.
function codexLog(session, events, { fromStart = true } = {}) {
  let ordinal = 0;
  const record = (type, payload) => ({
    timestamp: `2026-10-17T10:00:${String(ordinal).padStart(2, '0')}Z`,
    ordinal: ordinal++,
    type,
    payload,
  });
  const records = fromStart ? [record('session_meta', { id: session, cwd: '/w' })] : [];
  for (const event of events) {
    switch (event.kind) {
      case 'turn':
        records.push(record('event_msg', { type: 'task_started', turn_id: event.id }));
        records.push(record('turn_context', { turn_id: event.id }));
        records.push(
          record('response_item', {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'message' }],
          }),
        );
        break;
      case 'tool':
        records.push(record('response_item', { type: 'function_call', name: 'exec' }));
        records.push(record('response_item', { type: 'function_call_output', output: 'ok' }));
        break;
      case 'steer':
        records.push(
          record('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'steer' }] }),
        );
        break;
      case 'compact':
        records.push(record('compacted', { message: '', window_id: event.id, replacement_history: [] }));
        records.push(record('turn_context', { turn_id: 'same turn' }));
        break;
      case 'end':
        records.push(record('event_msg', { type: 'task_complete', turn_id: event.id }));
        break;
      default:
        throw new Error(event.kind);
    }
  }
  return records;
}

test('Claude prompts count as turns; tool results, steering, meta, compaction summaries and sidechains do not', () => {
  const observation = readSessionLog(
    'claude',
    lines(
      claudeLog('c1', [
        { kind: 'prompt', id: 'p1' },
        { kind: 'tool', id: 'p1' },
        { kind: 'tool', id: 'p1' },
        { kind: 'steer' },
        { kind: 'meta' },
        { kind: 'compact' },
        { kind: 'prompt-blocks', id: 'p2' },
        { kind: 'tool', id: 'p2' },
        { kind: 'sidechain' },
        { kind: 'compact' },
      ]),
    ),
  );
  assert.equal(observation.session, 'c1');
  assert.equal(observation.startObserved, true);
  assert.deepEqual(
    observation.turns.map((t) => t.id),
    ['p1', 'p2'],
  );
  assert.equal(observation.compactions.length, 2);
});

test('Codex task starts count as turns; steering input, tool calls and repeated turn context do not', () => {
  const observation = readSessionLog(
    'codex',
    lines(
      codexLog('x1', [
        { kind: 'turn', id: 't1' },
        { kind: 'tool' },
        { kind: 'steer' },
        { kind: 'compact', id: 'w1' },
        { kind: 'tool' },
        { kind: 'end', id: 't1' },
        { kind: 'turn', id: 't2' },
        { kind: 'compact', id: 'w2' },
        { kind: 'compact', id: 'w3' },
      ]),
    ),
  );
  assert.equal(observation.session, 'x1');
  assert.equal(observation.startObserved, true);
  assert.deepEqual(
    observation.turns.map((t) => t.id),
    ['t1', 't2'],
  );
  assert.deepEqual(
    observation.compactions.map((c) => c.id),
    ['w1', 'w2', 'w3'],
  );
});

test('replayed lines count once, in both engines', () => {
  const claude = claudeLog('c2', [{ kind: 'prompt', id: 'p1' }, { kind: 'compact' }]);
  const codex = codexLog('x2', [
    { kind: 'turn', id: 't1' },
    { kind: 'compact', id: 'w1' },
  ]);
  for (const [engine, records] of [
    ['claude', claude],
    ['codex', codex],
  ]) {
    const observation = readSessionLog(engine, lines([...records, ...records.slice(1)]));
    assert.deepEqual([observation.turns.length, observation.compactions.length], [1, 1], engine);
  }
});

test('resume keeps counts, a fresh successor starts its own, and a later shorter log never lowers them', () => {
  const thresholds = { 'compaction-threshold': 3, 'turn-threshold': 40 };
  let counts = emptyCounts();
  const first = codexLog('pred', [
    { kind: 'turn', id: 't1' },
    { kind: 'compact', id: 'w1' },
  ]);
  counts = mergeObservation(counts, {
    engine: 'codex',
    log: 'pred.jsonl',
    observation: readSessionLog('codex', lines(first)),
  });
  const resumed = codexLog('pred', [
    { kind: 'turn', id: 't1' },
    { kind: 'compact', id: 'w1' },
    { kind: 'turn', id: 't2' },
    { kind: 'compact', id: 'w2' },
  ]);
  counts = mergeObservation(counts, {
    engine: 'codex',
    log: 'pred.jsonl',
    observation: readSessionLog('codex', lines(resumed)),
  });
  assert.deepEqual(
    [assessSuccession(counts, thresholds).turns.count, assessSuccession(counts, thresholds).compactions.count],
    [2, 2],
    'resume keeps and extends counts',
  );
  // A log truncated to its tail is only a lower bound and adds nothing already known.
  const tail = readSessionLog('codex', lines(codexLog('pred', [{ kind: 'turn', id: 't2' }], { fromStart: false })));
  assert.equal(tail.session, null, 'a tail without its session record names no session');
  counts = mergeObservation(counts, { engine: 'codex', log: 'pred.jsonl', observation: { ...tail, session: 'pred' } });
  assert.deepEqual(
    [assessSuccession(counts, thresholds).turns.count, assessSuccession(counts, thresholds).lowerBound],
    [2, true],
  );
  const succ = codexLog('succ', [{ kind: 'turn', id: 's1' }]);
  counts = mergeObservation(counts, {
    engine: 'codex',
    log: 'succ.jsonl',
    observation: readSessionLog('codex', lines(succ)),
  });
  const report = assessSuccession(counts, thresholds);
  assert.deepEqual(
    [report.session, report.turns.count, report.compactions.count, report.lowerBound],
    ['succ', 1, 0, false],
  );
  assert.deepEqual(
    report.earlierSessions,
    [{ session: 'pred', engine: 'codex', turns: 2, compactions: 2, lowerBound: true }],
    'the predecessor keeps its final counts',
  );
});

test('a log that begins after the session start makes the counts a known lower bound', () => {
  for (const [engine, records] of [
    ['claude', claudeLog('c3', [{ kind: 'prompt', id: 'p9' }], { fromStart: false })],
    [
      'codex',
      [
        { type: 'session_meta', payload: { id: 'x3' } },
        ...codexLog('x3', [{ kind: 'turn', id: 't9' }], { fromStart: false }),
      ].reverse(),
    ],
  ]) {
    const observation = readSessionLog(engine, lines(records));
    assert.equal(observation.startObserved, false, engine);
    const counts = mergeObservation(emptyCounts(), { engine, log: 'l', observation });
    assert.equal(
      assessSuccession(counts, { 'compaction-threshold': 3, 'turn-threshold': 40 }).lowerBound,
      true,
      engine,
    );
  }
  const explicit = mergeObservation(emptyCounts(), {
    engine: 'codex',
    log: 'l',
    observation: readSessionLog('codex', lines(codexLog('x4', []))),
    lowerBound: true,
  });
  assert.equal(explicit.sessions[0].lowerBound, true, 'an operator-declared gap is kept');
});

test('either threshold independently makes succession due, also after lowering a threshold below the count', () => {
  const log = codexLog('x5', [
    { kind: 'turn', id: 't1' },
    { kind: 'turn', id: 't2' },
    { kind: 'compact', id: 'w1' },
  ]);
  const counts = mergeObservation(emptyCounts(), {
    engine: 'codex',
    log: 'l',
    observation: readSessionLog('codex', lines(log)),
  });
  assert.equal(assessSuccession(counts, { 'compaction-threshold': 3, 'turn-threshold': 40 }).due, false);
  assert.deepEqual(assessSuccession(counts, { 'compaction-threshold': 3, 'turn-threshold': 2 }).reasons, [
    'turns 2 of 2',
  ]);
  assert.deepEqual(assessSuccession(counts, { 'compaction-threshold': 1, 'turn-threshold': 40 }).reasons, [
    'completed compactions 1 of 1',
  ]);
  assert.equal(assessSuccession(counts, { 'compaction-threshold': 1, 'turn-threshold': 1 }).reasons.length, 2);
  for (const bad of [0, -1, 1.5, '3', null]) {
    assert.throws(
      () => assessSuccession(counts, { 'compaction-threshold': bad, 'turn-threshold': 40 }),
      /positive whole number/,
    );
  }
});

test('an unrecognized log is reported as unobservable rather than counted as zero', () => {
  const observation = readSessionLog('codex', lines([{ hello: 'world' }]));
  assert.equal(observation.recognized, false);
  assert.throws(
    () => mergeObservation(emptyCounts(), { engine: 'codex', log: 'l', observation }),
    /cannot be observed from it; report the counts as unobservable rather than zero/,
  );
  assert.throws(() => readSessionLog('gemini', ''), /unknown engine 'gemini'/);
  const otherEngine = mergeObservation(emptyCounts(), {
    engine: 'codex',
    log: 'l',
    observation: readSessionLog('codex', lines(codexLog('same', []))),
  });
  assert.throws(
    () =>
      mergeObservation(otherEngine, {
        engine: 'claude',
        log: 'l',
        observation: { ...readSessionLog('claude', lines(claudeLog('same', []))) },
      }),
    /was recorded for codex, not claude/,
  );
});

// The tool reads the session identity the engine gives commands; tests run
// inside an engine session, so they remove it unless a case supplies it.
const ENGINE_IDENTITY = ['CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CLAUDE_CODE_SESSION_ID'];

function run(args, env = {}) {
  const base = { ...process.env };
  for (const name of ENGINE_IDENTITY) delete base[name];
  return spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8', env: { ...base, ...env } });
}

const uuid = (n) => `0000000${n}-0000-4000-8000-00000000000${n}`;

/** A home with logs for both engines: the coordinator's root logs, sub-agent logs and others. */
function homeWithLogs(name, marker) {
  const home = path.join(scratch, name);
  const project = path.join(home, '.claude', 'projects', '-work');
  const day = path.join(home, '.codex', 'sessions', '2026', '10', '17');
  fs.mkdirSync(path.join(project, uuid(1), 'subagents'), { recursive: true });
  fs.mkdirSync(day, { recursive: true });
  const marked = (records, session) => [
    ...records,
    { type: 'user', sessionId: session, parentUuid: 'x', uuid: `${session}-m`, message: { content: `echo ${marker}` } },
  ];
  const codexMarked = (records) => [
    ...records,
    { type: 'response_item', payload: { type: 'function_call_output', output: marker } },
  ];
  const files = {
    claudeRoot: path.join(project, `${uuid(1)}.jsonl`),
    claudeSub: path.join(project, uuid(1), 'subagents', 'agent-a1.jsonl'),
    claudeSidechainOnly: path.join(project, `${uuid(2)}.jsonl`),
    codexRoot: path.join(day, `rollout-2026-10-17T10-00-00-${uuid(3)}.jsonl`),
    codexGuardian: path.join(day, `rollout-2026-10-17T10-00-01-${uuid(4)}.jsonl`),
  };
  fs.writeFileSync(files.claudeRoot, lines(marked(claudeLog(uuid(1), [{ kind: 'prompt', id: 'p1' }]), uuid(1))));
  fs.writeFileSync(
    files.claudeSub,
    lines(
      marked(
        claudeLog(uuid(1), [{ kind: 'prompt', id: 's1' }]).map((r) => (r.uuid ? { ...r, isSidechain: true } : r)),
        uuid(1),
      ).map((r) => ({ ...r, isSidechain: true })),
    ),
  );
  fs.writeFileSync(
    files.claudeSidechainOnly,
    lines(
      claudeLog(uuid(2), [{ kind: 'prompt', id: 'p2' }])
        .map((r) => (r.uuid ? { ...r, isSidechain: true } : r))
        .concat([{ isSidechain: true, uuid: 'z', sessionId: uuid(2), message: { content: marker } }]),
    ),
  );
  fs.writeFileSync(files.codexRoot, lines(codexMarked(codexLog(uuid(3), [{ kind: 'turn', id: 't1' }]))));
  const guardian = codexLog(
    uuid(4),
    Array.from({ length: 14 }, (_, i) => ({ kind: 'turn', id: `g${i}` })),
  );
  guardian[0] = {
    ...guardian[0],
    payload: {
      id: uuid(4),
      session_id: uuid(3),
      parent_thread_id: uuid(3),
      source: { subagent: { other: 'guardian' } },
    },
  };
  fs.writeFileSync(files.codexGuardian, lines(codexMarked(guardian)));
  return { home, files, env: { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' } };
}

test('a sub-agent log, such as the guardian rollout that repeats its parent, is identified and never counted', () => {
  const { files } = homeWithLogs('subagents', 'aw-coordinator-session-identity-check-0001');
  const root = readSessionLog('codex', fs.readFileSync(files.codexRoot, 'utf8'));
  const guardian = readSessionLog('codex', fs.readFileSync(files.codexGuardian, 'utf8'));
  assert.deepEqual([root.identity, root.session, root.turns.length], ['root', uuid(3), 1]);
  assert.deepEqual([guardian.identity, guardian.turns.length], ['subagent', 14]);
  assert.throws(
    () => mergeObservation(emptyCounts(), { engine: 'codex', log: files.codexGuardian, observation: guardian }),
    /belongs to a sub-agent session .* not the coordinator's own/,
  );
  const sidechain = readSessionLog('claude', fs.readFileSync(files.claudeSidechainOnly, 'utf8'));
  assert.equal(sidechain.identity, 'subagent');
  // Either signal marks a Codex sub-agent: a parent thread with an ordinary source, or a sub-agent source alone.
  for (const payload of [
    { id: uuid(5), parent_thread_id: uuid(3), source: 'cli' },
    { id: uuid(5), source: { subagent: 'review' } },
  ]) {
    assert.equal(
      readSessionLog('codex', lines([{ type: 'session_meta', payload }])).identity,
      'subagent',
      JSON.stringify(payload),
    );
  }
});

test('missing, malformed and contradictory identity records are reported, never taken as a root', () => {
  const cases = [
    ['codex', [{ type: 'event_msg', payload: { type: 'task_started', turn_id: 't' } }], 'missing'],
    ['codex', [{ type: 'session_meta', payload: 'not an object' }], 'missing'],
    ['codex', [{ type: 'session_meta', payload: { cwd: '/w' } }], 'missing'],
    ['codex', [{ type: 'session_meta', payload: { id: uuid(6), session_id: uuid(7) } }], 'contradictory'],
    ['claude', [{ type: 'user', uuid: 'a', parentUuid: null, message: { content: 'hi' } }], 'missing'],
    [
      'claude',
      [
        { type: 'user', uuid: 'a', parentUuid: null, sessionId: uuid(6), message: { content: 'hi' } },
        { type: 'user', uuid: 'b', parentUuid: 'a', sessionId: uuid(7), message: { content: 'hi' } },
      ],
      'contradictory',
    ],
  ];
  for (const [engine, records, identity] of cases) {
    const text = lines(records);
    assert.equal(readSessionLog(engine, text).identity, identity, `${engine} ${JSON.stringify(records).slice(0, 80)}`);
  }
  const contradictory = readSessionLog(
    'codex',
    lines([{ type: 'session_meta', payload: { id: uuid(6), session_id: uuid(7) } }]),
  );
  assert.throws(
    () => mergeObservation(emptyCounts(), { engine: 'codex', log: 'l', observation: contradictory }),
    /contradictory session identities/,
  );
  assert.equal(sessionIdFromPath('codex', `/x/rollout-2026-10-17T10-00-00-${uuid(3)}.jsonl`), uuid(3));
  assert.equal(sessionIdFromPath('claude', `/x/${uuid(1)}.jsonl`), uuid(1));
  assert.equal(sessionIdFromPath('claude', '/x/notes.jsonl'), null);
  assert.equal(environmentSession('codex', { CODEX_THREAD_ID: uuid(3) }), uuid(3));
  assert.equal(environmentSession('codex', { CODEX_SESSION_ID: uuid(3) }), uuid(3));
  assert.equal(environmentSession('claude', { CLAUDE_CODE_SESSION_ID: uuid(1) }), uuid(1));
  assert.equal(environmentSession('claude', { CODEX_THREAD_ID: uuid(3) }), null);
});

test('locate takes the engine-given session identity, corroborated by the log, on both engines', () => {
  const marker = 'aw-coordinator-session-identity-check-0002';
  const { home, files } = homeWithLogs('identity', marker);
  const base = { CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' };
  const claude = locateLog({ engine: 'claude', home, env: { ...base, CLAUDE_CODE_SESSION_ID: uuid(1) } });
  assert.deepEqual(
    [claude.log, claude.basis],
    [files.claudeRoot, 'environment'],
    'the sub-agent transcript under the session is not a candidate',
  );
  const codex = locateLog({ engine: 'codex', home, env: { ...base, CODEX_THREAD_ID: uuid(3) } });
  assert.deepEqual([codex.log, codex.basis], [files.codexRoot, 'environment']);
  assert.throws(
    () => locateLog({ engine: 'codex', home, env: base, session: uuid(4) }),
    /no log is established for session .*excluded: .*guardian|session_meta names a parent thread or a sub-agent source/,
  );
  assert.throws(
    () => locateLog({ engine: 'codex', home, env: base, session: uuid(9) }),
    /no log is established for session/,
  );
  // A log at the identity's path that records another session, or no identity, does not establish an initial location.
  const day = path.dirname(files.codexRoot);
  fs.writeFileSync(path.join(day, `rollout-2026-10-17T11-00-00-${uuid(8)}.jsonl`), lines(codexLog(uuid(7), [])));
  assert.throws(() => locateLog({ engine: 'codex', home, env: base, session: uuid(8) }), /records session .* not /);
  fs.writeFileSync(
    path.join(day, `rollout-2026-10-17T12-00-00-${uuid(9)}.jsonl`),
    lines(codexLog(uuid(9), [{ kind: 'turn', id: 't' }], { fromStart: false })),
  );
  assert.throws(() => locateLog({ engine: 'codex', home, env: base, session: uuid(9) }), /no session_meta record/);
});

test('the marker fallback skips sub-agent logs and reports ambiguity or inability truthfully', () => {
  const marker = 'aw-coordinator-session-identity-check-0003';
  const { home, files } = homeWithLogs('marker', marker);
  const base = { CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' };
  assert.equal(
    locateLog({ engine: 'codex', home, env: base, marker }).log,
    files.codexRoot,
    'root plus guardian gives the root',
  );
  assert.equal(
    locateLog({ engine: 'claude', home, env: base, marker }).log,
    files.claudeRoot,
    'sub-agent transcripts are skipped',
  );
  // Only sub-agent or unverifiable matches: no root can be established, and each is named with its reason.
  fs.unlinkSync(files.codexRoot);
  assert.throws(
    () => locateLog({ engine: 'codex', home, env: base, marker }),
    /no root session log modified in the window contains the marker; excluded: .*session_meta names a parent thread or a sub-agent source/,
  );
  // A second genuine root with the marker is ambiguous, never resolved by picking one.
  const day = path.dirname(files.codexGuardian);
  for (const n of [5, 6]) {
    fs.writeFileSync(
      path.join(day, `rollout-2026-10-17T13-00-0${n}-${uuid(n)}.jsonl`),
      lines([...codexLog(uuid(n), []), { type: 'response_item', payload: { type: 'message', content: marker } }]),
    );
  }
  assert.throws(
    () => locateLog({ engine: 'codex', home, env: base, marker }),
    /2 root session logs contain the marker, so this session's log is ambiguous/,
  );
  assert.throws(
    () => locateLog({ engine: 'codex', home, env: base }),
    /no session identity is available from the engine; print a marker/,
  );
});

test('observing an established log keeps truncated history as a lower bound; an unestablished one is refused', () => {
  const { files } = homeWithLogs('observe', 'aw-coordinator-session-identity-check-0004');
  let counts = mergeObservation(emptyCounts(), {
    engine: 'codex',
    log: files.codexRoot,
    observation: observationFor('codex', files.codexRoot, fs.readFileSync(files.codexRoot, 'utf8'), emptyCounts()),
  });
  const truncatedText = lines(codexLog(uuid(3), [{ kind: 'turn', id: 't2' }], { fromStart: false }));
  const truncated = observationFor('codex', files.codexRoot, truncatedText, counts);
  counts = mergeObservation(counts, { engine: 'codex', log: files.codexRoot, observation: truncated });
  const report = assessSuccession(counts, { 'compaction-threshold': 3, 'turn-threshold': 40 });
  assert.deepEqual([report.session, report.turns.count, report.lowerBound], [uuid(3), 2, true]);
  assert.throws(
    () => observationFor('codex', `/x/rollout-2026-10-17T10-00-00-${uuid(8)}.jsonl`, truncatedText, counts),
    /does not record whose session it is .* no established coordinator session matches its file name; locate the coordinator's log first/,
  );
  assert.equal(
    observationFor('codex', `/x/rollout-2026-10-17T10-00-00-${uuid(8)}.jsonl`, lines(codexLog(uuid(3), [])), counts)
      .identity,
    'contradictory',
    'a log whose file name carries another id is contradictory',
  );
});

test('the entry point locates, persists counts and exits 3 when succession is due', () => {
  const marker = 'aw-coordinator-session-identity-check-0005';
  const { files, env } = homeWithLogs('cli', marker);
  const located = run(['locate', '--engine', 'claude'], { ...env, CLAUDE_CODE_SESSION_ID: uuid(1) });
  assert.equal(located.status, 0, located.stderr);
  assert.deepEqual(
    [JSON.parse(located.stdout).log, JSON.parse(located.stdout).basis],
    [files.claudeRoot, 'environment'],
  );
  const byMarker = run(['locate', '--engine', 'codex', '--marker', marker], env);
  assert.equal(byMarker.status, 0, byMarker.stderr);
  assert.equal(JSON.parse(byMarker.stdout).log, files.codexRoot);
  assert.equal(run(['locate', '--engine', 'codex', '--marker', 'aw-coordinator-session-absent-marker'], env).status, 1);
  assert.match(run(['locate', '--engine', 'codex', '--session', uuid(4)], env).stderr, /sub-agent source/);

  const counts = path.join(scratch, 'counts.json');
  const observed = run([
    'observe',
    '--engine',
    'codex',
    '--log',
    files.codexRoot,
    '--counts',
    counts,
    '--compaction-threshold',
    '3',
    '--turn-threshold',
    '40',
  ]);
  assert.equal(observed.status, 0, observed.stderr);
  assert.deepEqual([JSON.parse(observed.stdout).turns.count, JSON.parse(observed.stdout).compactions.count], [1, 0]);
  const refused = run([
    'observe',
    '--engine',
    'codex',
    '--log',
    files.codexGuardian,
    '--counts',
    counts,
    '--compaction-threshold',
    '3',
    '--turn-threshold',
    '40',
  ]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /belongs to a sub-agent session/);
  const lowered = run(['show', '--counts', counts, '--compaction-threshold', '3', '--turn-threshold', '1']);
  assert.equal(lowered.status, 3, 'due immediately after a lowered threshold');
  assert.deepEqual(JSON.parse(lowered.stdout).reasons, ['turns 1 of 1']);
  assert.equal(JSON.parse(lowered.stdout).turns.count, 1, 'the refused guardian log added nothing');
  assert.equal(run(['show', '--counts', counts, '--compaction-threshold', '0', '--turn-threshold', '40']).status, 1);
  fs.writeFileSync(path.join(scratch, 'not-counts.json'), '{"x":1}');
  assert.match(
    run([
      'show',
      '--counts',
      path.join(scratch, 'not-counts.json'),
      '--compaction-threshold',
      '3',
      '--turn-threshold',
      '40',
    ]).stderr,
    /is not a version 1 counts file; restore it rather than starting counts again/,
  );
  assert.equal(run(['observe', '--engine', 'claude']).status, 2);
  assert.deepEqual(
    fs.readdirSync(scratch).filter((name) => name.endsWith('.tmp')),
    [],
    'no temporary file is left behind',
  );
});

test('a malformed or cut-short session log record refuses the observation and leaves the counts unchanged', () => {
  const dir = path.join(scratch, 'malformed-logs');
  fs.mkdirSync(dir);
  const counts = path.join(dir, 'counts.json');
  writeCounts(counts, recordedCounts());
  const before = fs.readFileSync(counts, 'utf8');
  const records = codexLog('coordinator', [
    { kind: 'turn', id: 'turn-2' },
    { kind: 'turn', id: 'turn-3' },
  ]).map((record) => JSON.stringify(record));
  const cut = records.at(-1).slice(0, 12);
  const cases = [
    {
      label: 'interior',
      text: `${[records[0], cut, ...records.slice(1)].join('\n')}\n`,
      line: 2,
      reason: /is not a complete JSON record/,
    },
    {
      label: 'terminated final',
      text: `${[...records, cut].join('\n')}\n`,
      line: records.length + 1,
      reason: /is not a complete JSON record/,
    },
    {
      label: 'unterminated final',
      text: [...records, cut].join('\n'),
      line: records.length + 1,
      reason: /is an unterminated final fragment/,
    },
  ];
  for (const { label, text, line, reason } of cases) {
    const log = path.join(dir, `${label.replace(/ /g, '-')}.jsonl`);
    fs.writeFileSync(log, text);
    assert.throws(() => readSessionLog('codex', text, log), new RegExp(`line ${line} `), label);
    const refused = run([
      'observe',
      '--engine',
      'codex',
      '--log',
      log,
      '--counts',
      counts,
      '--compaction-threshold',
      '3',
      '--turn-threshold',
      '40',
    ]);
    assert.equal(refused.status, 1, label);
    assert.match(refused.stderr, reason, label);
    assert.ok(refused.stderr.includes(`${log} line ${line} `), `${label} names the file and line`);
    assert.equal(fs.readFileSync(counts, 'utf8'), before, `${label} leaves the counts unchanged`);
  }
  const complete = path.join(dir, 'complete.jsonl');
  fs.writeFileSync(complete, `${records.join('\n')}\n`);
  const later = run([
    'observe',
    '--engine',
    'codex',
    '--log',
    complete,
    '--counts',
    counts,
    '--compaction-threshold',
    '3',
    '--turn-threshold',
    '40',
  ]);
  assert.equal(later.status, 0, later.stderr);
});
