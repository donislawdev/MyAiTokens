// The tables of the database file, and what brings a file of an older version up to date.
import type { DatabaseSync } from 'node:sqlite';

// Kept inside the file (PRAGMA user_version). Files from before there was a number have 0. Raise it together with a new step below.
export const schemaVersion = 1;

export function readVersion(db: DatabaseSync): number {
  return Number((db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined)?.user_version ?? 0);
}

// Every step leaves alone what is already there, so it also works on a file that got only some of these columns.
// Call it inside a transaction: the file is then changed completely or not at all.
export function upgradeSchema(db: DatabaseSync) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, mode TEXT NOT NULL, repo TEXT NOT NULL, created TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS usage (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, model TEXT NOT NULL, tokens TEXT NOT NULL, cost REAL NOT NULL, estimated INTEGER NOT NULL, created TEXT NOT NULL, note TEXT NOT NULL DEFAULT '');
  CREATE TABLE IF NOT EXISTS actions (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, result TEXT, created TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS contexts (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS blobs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, name TEXT NOT NULL, media_type TEXT NOT NULL, data BLOB NOT NULL, created TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS compactions (session_id TEXT PRIMARY KEY, summary TEXT NOT NULL, from_id TEXT NOT NULL, created TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS batches (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, remote_id TEXT NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL, instruction TEXT NOT NULL, files TEXT NOT NULL, usage_id TEXT NOT NULL, created TEXT NOT NULL, checked TEXT NOT NULL DEFAULT '', ended TEXT, note TEXT NOT NULL DEFAULT '');
  CREATE INDEX IF NOT EXISTS blobs_session ON blobs(session_id);
  CREATE INDEX IF NOT EXISTS messages_session ON messages(session_id);
  CREATE INDEX IF NOT EXISTS actions_session ON actions(session_id);`);
  addColumns(db, 'sessions', {
    pinned: 'INTEGER NOT NULL DEFAULT 0',
    tags: "TEXT NOT NULL DEFAULT '[]'",
    model: "TEXT NOT NULL DEFAULT ''",
    instructions: "TEXT NOT NULL DEFAULT ''",
    folders: "TEXT NOT NULL DEFAULT '[]'"
  });
  // The full per-file results of a batch review, kept here so that the conversation only needs a digest (see read_batch_report).
  addColumns(db, 'batches', { report: "TEXT NOT NULL DEFAULT ''" });
  // Which model and tool list an assistant message was written with, so reasoning that can no longer be reused is left out quietly.
  addColumns(db, 'messages', { ctx: "TEXT NOT NULL DEFAULT ''" });
  db.exec(`PRAGMA user_version=${schemaVersion}`);
}

// What an older version of the app does not know and can go on working beside. So it is made at every start and has no part in the version.
// The indexes make the questions of the app quick. Each holds everything that its question asks for, because a message or a change can be
// megabytes long and reading past it takes most of the time.
export function addExtras(db: DatabaseSync) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS servers (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS usage_session ON usage(session_id, cost);
  CREATE INDEX IF NOT EXISTS usage_created ON usage(created, cost);
  CREATE INDEX IF NOT EXISTS messages_created ON messages(session_id, created);
  CREATE INDEX IF NOT EXISTS actions_open ON actions(status) WHERE status IN ('pending','running');
  CREATE INDEX IF NOT EXISTS actions_created ON actions(session_id, status, created);`);
}

function addColumns(db: DatabaseSync, table: string, columns: Record<string, string>) {
  const present = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(column => column.name));
  for (const [name, definition] of Object.entries(columns)) {
    if (!present.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
}
