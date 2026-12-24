// The database file: opening it, the settings, and the parts that hold everything else, each in a file of its own.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import type { Session, Settings } from '../types.ts';
import { Actions } from './actions.ts';
import { Attachments } from './attachments.ts';
import { Batches } from './batches.ts';
import { Conversations } from './conversations.ts';
import { Database } from './database.ts';
import { defaults } from './default-settings.ts';
import { databaseFile } from './location.ts';
import { Messages } from './messages.ts';
import { repairToolHistory } from './repair.ts';
import { addExtras, readVersion, schemaVersion, upgradeSchema } from './schema.ts';
import { Servers } from './servers.ts';
import { Spending } from './spending.ts';

// What SQLite answers when a file is damaged (11), is no database at all (26), or is held by another program (5). Extended codes keep
// these numbers in their last byte.
const failedWith = (error: unknown, ...codes: number[]) => codes.includes(Number((error as { errcode?: unknown } | null)?.errcode) & 0xff);
const damaged = (file: string) =>
  new Error(
    `The file with your conversations and settings is damaged: ${file}\nThe app has not changed it. Put back a copy of it, or move it to another folder to start with an empty one.`
  );
export class DataInUse extends Error {
  constructor(file: string) {
    super(
      `This app is already running with the same conversations. Use the window that is open, or stop that one first.\nIf it is not running, another program is using this file: ${file}`
    );
  }
}

export class Store {
  readonly db: DatabaseSync;
  readonly file: string;
  readonly conversations: Conversations;
  readonly messages: Messages;
  readonly attachments: Attachments;
  readonly actions: Actions;
  readonly spending: Spending;
  readonly batches: Batches;
  readonly servers: Servers;
  private readonly sql: Database;
  constructor(directory: string) {
    // On Linux and macOS, only this user may look into it. Windows keeps the folders of users apart by itself.
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = (this.file = databaseFile(directory));
    // The wait covers a copy of the app that is just closing.
    this.db = new DatabaseSync(file, { timeout: 1500 });
    const sql = (this.sql = new Database(this.db));
    this.conversations = new Conversations(sql);
    this.messages = new Messages(sql);
    this.attachments = new Attachments(sql);
    this.actions = new Actions(sql);
    this.spending = new Spending(sql);
    this.batches = new Batches(sql);
    this.servers = new Servers(sql);
    try {
      this.prepare(file);
      this.settings();
    } catch (error) {
      this.db.close();
      // Settings that cannot be read are not replaced by the defaults: that would quietly change the user's spending limits.
      if (failedWith(error, 5)) throw new DataInUse(file);
      throw failedWith(error, 11, 26) || error instanceof SyntaxError ? damaged(file) : error;
    }
  }
  private prepare(file: string) {
    // One copy of the app at a time. A second one would take the tasks of the first for interrupted ones and write that into their
    // conversations. The system lets go of the file when the app ends, also after a crash.
    this.db.exec('PRAGMA locking_mode=EXCLUSIVE');
    const version = readVersion(this.db);
    if (version > schemaVersion) {
      throw new Error(
        `The file with your conversations and settings was made by a newer version of this app: ${file}\nThe app has not changed it. Install the newer version to open it.`
      );
    }
    this.db.exec('PRAGMA journal_mode=WAL');
    // What is deleted is also overwritten in the file.
    this.db.exec('PRAGMA secure_delete=ON');
    this.transaction(() => {
      if (version < schemaVersion) upgradeSchema(this.db);
      addExtras(this.db);
      this.actions.interruptUnfinished();
      // The app repairs the end of a conversation at every start, so only a file from an older version can hold an unfinished call further up.
      const doubtful = version < schemaVersion ? this.conversations.list().map(({ id }) => id) : this.messages.endingInToolCall();
      repairToolHistory(this.messages, doubtful);
    });
  }
  // Runs several changes as one: all of them are saved, or none.
  transaction<T>(work: () => T): T {
    return this.sql.transaction(work);
  }
  settings(): Settings {
    const row = this.sql.one<{ data: string }>('SELECT data FROM settings WHERE id=1');
    return { ...defaults, ...(row ? JSON.parse(row.data) : {}) };
  }
  // False until something was saved: the app is new here, or nobody has changed anything yet.
  get hasSettings() {
    return !!this.sql.one('SELECT id FROM settings WHERE id=1');
  }
  saveSettings(data: Settings) {
    this.sql.run('INSERT INTO settings VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data', JSON.stringify(data));
    return data;
  }
  // A conversation may use its own model. An empty value follows the global default.
  settingsFor(session?: Pick<Session, 'model'> | null): Settings {
    const settings = this.settings();
    return session?.model ? { ...settings, model: session.model } : settings;
  }
  // Deleting rows does not shrink the file by itself.
  shrinkDatabase() {
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    this.db.exec('VACUUM');
  }
  close() {
    this.db.close();
  }
}
