// Synthetic macOS Antigravity CLI fixtures matching observed agy 1.5.25 and 1.5.26
// conversation_summaries.db, conversations/<id>.db and log/cli-*.log shapes.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const pad2 = (n) => String(n).padStart(2, '0');

function encodeVarint(input) {
  const bytes = [];
  let value = BigInt(input);
  while (value >= 128n) {
    bytes.push(Number(value & 127n) | 128);
    value >>= 7n;
  }
  bytes.push(Number(value));
  return bytes;
}

export function writeAntigravityRegistry(appData, conversations) {
  fs.mkdirSync(appData, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const registry = new DatabaseSync(path.join(appData, 'conversation_summaries.db'));
  try {
    registry.exec(`
      CREATE TABLE IF NOT EXISTS conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        parent_conversation_id TEXT NOT NULL,
        nesting_depth INTEGER NOT NULL
      );
    `);
    const insert = registry.prepare('INSERT OR REPLACE INTO conversation_summaries VALUES (?, ?, ?)');
    for (const conversation of conversations) insert.run(...conversation);
  } finally {
    registry.close();
  }
}

export function writeAntigravitySteeringMetadata(appData, session, inputs, { version = '1.5.25' } = {}) {
  const conversationsDir = path.join(appData, 'conversations');
  const logDir = path.join(appData, 'log');
  fs.mkdirSync(conversationsDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(conversationsDir, `${session}.db`));
  try {
    db.exec(`
      PRAGMA user_version = 1;
      CREATE TABLE IF NOT EXISTS trajectory_meta (
        trajectory_id TEXT PRIMARY KEY,
        cascade_id TEXT,
        trajectory_type INTEGER,
        source INTEGER
      );
      CREATE TABLE IF NOT EXISTS steps (
        idx INTEGER PRIMARY KEY,
        step_type INTEGER,
        status INTEGER,
        metadata BLOB,
        step_format INTEGER
      );
    `);
    db.prepare('INSERT OR REPLACE INTO trajectory_meta VALUES (?, ?, 4, 17)').run(
      '43131fb8-7928-40a0-b5ec-08d08ff5055f',
      session,
    );
    const insert = db.prepare('INSERT OR REPLACE INTO steps VALUES (?, 14, 3, ?, 0)');
    for (const { step_index, created_at, steering = false } of inputs) {
      const seconds = encodeVarint(Math.floor(Date.parse(created_at) / 1000));
      const metadata = [10, seconds.length + 1, 8, ...seconds, 24, 4];
      if (steering) metadata.push(0x88, 0x02, 1);
      insert.run(step_index, Uint8Array.from(metadata));
    }
  } finally {
    db.close();
  }
  const firstDate = inputs.length ? new Date(inputs[0].created_at) : new Date('2026-12-07T03:00:00Z');
  const logName = `cli-${firstDate.getFullYear()}${pad2(firstDate.getMonth() + 1)}${pad2(firstDate.getDate())}_000000.log`;
  const logFile = path.join(logDir, logName);
  const lines = [
    `I${pad2(firstDate.getMonth() + 1)}${pad2(firstDate.getDate())} 00:00:00.000000      66 server.go:3069] Language server version: ${version}`,
    ...inputs.map(({ created_at }) => {
      const date = new Date(created_at);
      return `I${pad2(date.getMonth() + 1)}${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.000000    948 server.go:1902] Sending user message to conversation ${session} (items=1, media=0)`;
    }),
    '',
  ];
  fs.writeFileSync(logFile, lines.join('\n'));
  return { dbFile: path.join(conversationsDir, `${session}.db`), logFile };
}
