// The database file: conversations, settings, spending, actions, and attachments. This is the only place that knows SQL.
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type {
  Action,
  ActionKind,
  ActionOf,
  ActionPayloads,
  ActionStatus,
  Batch,
  BatchEntry,
  BatchFile,
  Compaction,
  ContentBlock,
  ExtraFolder,
  Mode,
  RequestContext,
  Role,
  Session,
  SessionSummary,
  Settings,
  StoredMessage,
  Usage,
  UsageRow
} from '../types.ts';
import { defaults } from './default-settings.ts';
import { databaseFile } from './location.ts';
import { repairToolHistory } from './repair.ts';
import { addIndexes, readVersion, schemaVersion, upgradeSchema } from './schema.ts';

// Rows as SQLite returns them, before JSON columns are parsed.
type Raw<T, K extends keyof T> = Omit<T, K> & Record<K, string>;
interface BlobRow {
  id: string;
  session_id: string;
  name: string;
  media_type: string;
  data: Uint8Array;
  created: string;
}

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
  constructor(directory: string) {
    // On Linux and macOS, only this user may look into it. Windows keeps the folders of users apart by itself.
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = (this.file = databaseFile(directory));
    // The wait covers a copy of the app that is just closing.
    this.db = new DatabaseSync(file, { timeout: 1500 });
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
      addIndexes(this.db);
      this.db
        .prepare(
          "UPDATE actions SET status='interrupted', result='Application restarted before this action completed. Check the workspace before retrying.' WHERE status IN ('pending','running')"
        )
        .run();
      // The app repairs the end of a conversation at every start, so only a file from an older version can hold an unfinished call further up.
      repairToolHistory(this, version < schemaVersion ? this.sessions().map(session => session.id) : this.endingInToolCall());
    });
  }
  // Runs several changes as one: all of them are saved, or none.
  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      // SQLite may have undone everything already, for example when the disk is full. Its own error is the one worth showing.
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }
  // SQLite cannot know the shape of a row, so every query states it here, next to its columns.
  private one<T>(sql: string, ...values: SQLInputValue[]) {
    return this.db.prepare(sql).get(...values) as T | undefined;
  }
  private all<T>(sql: string, ...values: SQLInputValue[]) {
    return this.db.prepare(sql).all(...values) as T[];
  }
  private total(sql: string, ...values: SQLInputValue[]) {
    return this.one<{ total: number }>(sql, ...values)?.total ?? 0;
  }
  settings(): Settings {
    const row = this.one<{ data: string }>('SELECT data FROM settings WHERE id=1');
    return { ...defaults, ...(row ? JSON.parse(row.data) : {}) };
  }
  // False until something was saved: the app is new here, or nobody has changed anything yet.
  get hasSettings() {
    return !!this.one('SELECT id FROM settings WHERE id=1');
  }
  saveSettings(data: Settings) {
    this.db.prepare('INSERT INTO settings VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(JSON.stringify(data));
    return data;
  }
  // A conversation may use its own model. An empty value follows the global default.
  settingsFor(session?: Pick<Session, 'model'> | null): Settings {
    const settings = this.settings();
    return session?.model ? { ...settings, model: session.model } : settings;
  }
  sessions(): SessionSummary[] {
    return this.all<Raw<SessionSummary, 'tags' | 'folders'>>(
      `SELECT s.*, (SELECT COALESCE(SUM(cost),0) FROM usage WHERE session_id=s.id) AS cost,
      (SELECT MAX(created) FROM messages WHERE session_id=s.id) AS updated FROM sessions s ORDER BY s.pinned DESC, COALESCE(updated,s.created) DESC`
    ).map(row => ({ ...row, tags: parseTags(row.tags), folders: parseFolders(row.folders) }));
  }
  session(id: string): Session | undefined {
    const row = this.one<Raw<Session, 'tags' | 'folders'>>('SELECT * FROM sessions WHERE id=?', id);
    return row && { ...row, tags: parseTags(row.tags), folders: parseFolders(row.folders) };
  }
  createSession(mode: Mode, repo = '', options: { title?: string; instructions?: string } = {}): Session {
    const session = { id: randomUUID(), title: options.title || 'Untitled conversation', mode, repo, created: new Date().toISOString() };
    const instructions = options.instructions || '';
    this.db
      .prepare('INSERT INTO sessions(id,title,mode,repo,created,instructions) VALUES(?,?,?,?,?,?)')
      .run(session.id, session.title, session.mode, session.repo, session.created, instructions);
    return { ...session, pinned: 0, tags: [], model: '', instructions, folders: [] };
  }
  // Other folders the conversation may use besides its project: [{ name, path, write }].
  setFolders(id: string, folders: ExtraFolder[]) {
    this.db.prepare('UPDATE sessions SET folders=? WHERE id=?').run(JSON.stringify(folders), id);
  }
  title(id: string, title: string) {
    this.db.prepare('UPDATE sessions SET title=? WHERE id=?').run(title, id);
  }
  setTags(id: string, tags: string[]) {
    this.db.prepare('UPDATE sessions SET tags=? WHERE id=?').run(JSON.stringify(tags), id);
  }
  setModel(id: string, model: string) {
    this.db.prepare('UPDATE sessions SET model=? WHERE id=?').run(model, id);
  }
  setPinned(id: string, pinned: boolean) {
    this.db.prepare('UPDATE sessions SET pinned=? WHERE id=?').run(+pinned, id);
  }
  // Messages of all conversations that contain a text in lower case, with their content as saved. SQLite ignores upper and lower case
  // for ASCII letters only. For any other text every message is returned, and the caller has to look closer.
  messagesWith(text: string) {
    return /^[\x20-\x7e]+$/.test(text)
      ? this.all<{ session_id: string; content: string }>(
          'SELECT session_id, content FROM messages WHERE instr(lower(content), ?) > 0 ORDER BY rowid',
          JSON.stringify(text).slice(1, -1)
        )
      : this.all<{ session_id: string; content: string }>('SELECT session_id, content FROM messages ORDER BY rowid');
  }
  // Conversations whose last message is a tool call, so its result is missing.
  private endingInToolCall(): string[] {
    return this.all<{ id: string }>(
      `SELECT session_id AS id FROM messages WHERE rowid IN (SELECT MAX(rowid) FROM messages GROUP BY session_id)
      AND role='assistant' AND instr(content, '"type":"tool_use"') > 0`
    ).map(row => row.id);
  }
  storageStats() {
    const rows = this.all<{ id: string; title: string | null; count: number; bytes: number }>(
      'SELECT b.session_id AS id, s.title AS title, COUNT(*) AS count, SUM(LENGTH(b.data)) AS bytes FROM blobs b LEFT JOIN sessions s ON s.id=b.session_id GROUP BY b.session_id ORDER BY bytes DESC'
    );
    return {
      attachments: { count: rows.reduce((sum, row) => sum + row.count, 0), bytes: rows.reduce((sum, row) => sum + row.bytes, 0) },
      sessions: rows
        .slice(0, 20)
        .map(row => ({ id: row.id, title: row.title || '(deleted conversation)', count: row.count, bytes: row.bytes }))
    };
  }
  // The text of the messages stays. Later requests see a note that the file is gone.
  deleteAttachments(sessionId: string) {
    const info = this.one<{ count: number; bytes: number }>(
      'SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(data)),0) AS bytes FROM blobs WHERE session_id=?',
      sessionId
    ) ?? { count: 0, bytes: 0 };
    this.db.prepare('DELETE FROM blobs WHERE session_id=?').run(sessionId);
    return info;
  }
  // Deleting rows does not shrink the file by itself.
  shrinkDatabase() {
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    this.db.exec('VACUUM');
  }
  spentSince(iso: string) {
    return this.total('SELECT COALESCE(SUM(cost),0) AS total FROM usage WHERE created>=?', iso);
  }
  context(id: string): RequestContext | null {
    const row = this.one<{ data: string }>('SELECT data FROM contexts WHERE session_id=?', id);
    return row ? JSON.parse(row.data) : null;
  }
  requestContext(id: string, initial: RequestContext): RequestContext {
    this.db.prepare('INSERT OR IGNORE INTO contexts VALUES(?,?)').run(id, JSON.stringify(initial));
    return this.context(id) ?? initial;
  }
  messages(id: string): StoredMessage[] {
    return this.all<Raw<StoredMessage, 'content'>>('SELECT * FROM messages WHERE session_id=? ORDER BY rowid', id).map(row => ({
      ...row,
      content: readContent(row.content)
    }));
  }
  addMessage(id: string, role: Role, content: ContentBlock[], created = new Date().toISOString(), ctx = ''): StoredMessage {
    const row = { id: randomUUID(), session_id: id, role, content, created, ctx };
    this.db
      .prepare('INSERT INTO messages(id,session_id,role,content,created,ctx) VALUES(?,?,?,?,?,?)')
      .run(row.id, id, role, JSON.stringify(content), row.created, ctx);
    return row;
  }
  setContent(id: string, content: ContentBlock[]) {
    this.db.prepare('UPDATE messages SET content=? WHERE id=?').run(JSON.stringify(content), id);
  }
  // Reasoning of these messages was refused by the API once. Their ctx keeps the model but no longer matches any request, so it is left out
  // from now on.
  markReasoningStale(ids: string[]) {
    const update = this.db.prepare("UPDATE messages SET ctx=substr(ctx,1,instr(ctx,'|'))||'stale' WHERE id=?");
    for (const id of ids) update.run(id);
  }
  // Deletes the messages after the given one (or, when inclusive, starting with it). Returns the removed ids.
  truncate(sessionId: string, messageId: string, inclusive = false): string[] {
    const row = this.one<{ position: number }>('SELECT rowid AS position FROM messages WHERE id=? AND session_id=?', messageId, sessionId);
    if (!row) throw new Error('Message not found.');
    const operator = inclusive ? '>=' : '>';
    const ids = this.all<{ id: string }>(`SELECT id FROM messages WHERE session_id=? AND rowid${operator}?`, sessionId, row.position).map(
      item => item.id
    );
    this.db.prepare(`DELETE FROM messages WHERE session_id=? AND rowid${operator}?`).run(sessionId, row.position);
    return ids;
  }
  // Replaces one of the user's messages and everything after it with a new user message.
  // A summary that began at the replaced message now begins at the new one, so it stays valid.
  replaceFrom(sessionId: string, messageId: string, content: ContentBlock[]): StoredMessage {
    return this.transaction(() => {
      const compaction = this.compaction(sessionId);
      const removed = this.truncate(sessionId, messageId, true);
      const message = this.addMessage(sessionId, 'user', content);
      if (compaction && removed.includes(compaction.from_id)) this.saveCompaction(sessionId, compaction.summary, message.id);
      return message;
    });
  }
  // Batch reviews: a batch lives at the provider until its results are read and added to the conversation, possibly after a restart of this app.
  addBatch({
    sessionId,
    remoteId,
    model,
    instruction,
    files,
    usageId
  }: {
    sessionId: string;
    remoteId: string;
    model: string;
    instruction: string;
    files: BatchFile[];
    usageId: string;
  }): Batch {
    const row = {
      id: randomUUID(),
      session_id: sessionId,
      remote_id: remoteId,
      model,
      status: 'in_progress',
      instruction,
      files,
      usage_id: usageId,
      created: new Date().toISOString()
    };
    this.db
      .prepare('INSERT INTO batches(id,session_id,remote_id,model,status,instruction,files,usage_id,created) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(row.id, sessionId, remoteId, model, row.status, instruction, JSON.stringify(files), usageId, row.created);
    return { ...row, files };
  }
  batches(sessionId?: string): Batch[] {
    const columns =
      'id, session_id, remote_id, model, status, instruction, files, usage_id, created, checked, ended, note, length(report) > 0 AS has_report';
    const rows = sessionId
      ? this.all<Raw<Batch, 'files'>>(`SELECT ${columns} FROM batches WHERE session_id=? ORDER BY rowid DESC`, sessionId)
      : this.all<Raw<Batch, 'files'>>(`SELECT ${columns} FROM batches ORDER BY rowid DESC`);
    return rows.map(row => ({ ...row, files: JSON.parse(row.files) }));
  }
  // The full results of a finished batch: [{ path, severity, summary, text }], or null when there are none.
  batchReport(id: string, sessionId: string): BatchEntry[] | null {
    const row = this.one<{ report: string }>('SELECT report FROM batches WHERE id=? AND session_id=?', id, sessionId);
    if (!row?.report) return null;
    try {
      return JSON.parse(row.report);
    } catch {
      return null;
    }
  }
  isBatchOpen(id: string) {
    return !!this.one("SELECT id FROM batches WHERE id=? AND status='in_progress'", id);
  }
  deleteBatch(id: string) {
    this.db.prepare('DELETE FROM batches WHERE id=?').run(id);
  }
  openBatches() {
    return this.batches()
      .filter(batch => batch.status === 'in_progress')
      .toReversed();
  }
  updateBatch(id: string, fields: Partial<Record<'status' | 'checked' | 'ended' | 'note' | 'report', string>>) {
    const allowed = new Set(['status', 'checked', 'ended', 'note', 'report']);
    for (const [key, value] of Object.entries(fields)) {
      if (allowed.has(key)) this.db.prepare(`UPDATE batches SET ${key}=? WHERE id=?`).run(value, id);
    }
  }
  addBlob(sessionId: string, name: string, mediaType: string, bytes: Uint8Array): string {
    const id = randomUUID();
    this.db.prepare('INSERT INTO blobs VALUES(?,?,?,?,?,?)').run(id, sessionId, name, mediaType, bytes, new Date().toISOString());
    return id;
  }
  blob(id: string) {
    return this.one<BlobRow>('SELECT * FROM blobs WHERE id=?', id);
  }
  compaction(sessionId: string) {
    return this.one<Compaction>('SELECT * FROM compactions WHERE session_id=?', sessionId) || null;
  }
  saveCompaction(sessionId: string, summary: string, fromId: string) {
    this.db.prepare('INSERT OR REPLACE INTO compactions VALUES(?,?,?,?)').run(sessionId, summary, fromId, new Date().toISOString());
  }
  // Total input tokens of the newest settled request, i.e. the size of the context the model last saw.
  lastInputTokens(sessionId: string, since = ''): number | null {
    // A request that the provider refused is settled at zero with no usage. It says nothing about the context size, so skip it.
    const rows = this.all<{ tokens: string }>(
      "SELECT tokens FROM usage WHERE session_id=? AND estimated=0 AND created>? AND note NOT LIKE 'Context compaction%' AND tokens<>'{}' ORDER BY rowid DESC LIMIT 20",
      sessionId,
      since
    );
    for (const row of rows) {
      const usage: Usage = JSON.parse(row.tokens);
      const total = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
      if (total > 0) return total;
    }
    return null;
  }
  recordUsage(sessionId: string, model: string, tokens: Usage, cost: number, { estimated = false, note = '' } = {}): string {
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO usage(id,session_id,model,tokens,cost,estimated,created,note) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, sessionId, model, JSON.stringify(tokens), cost, +estimated, new Date().toISOString(), note);
    return id;
  }
  // `note` is only changed when given.
  updateUsage(id: string, tokens: Usage, cost: number, estimated = false, note?: string) {
    if (note === undefined) {
      this.db.prepare('UPDATE usage SET tokens=?, cost=?, estimated=? WHERE id=?').run(JSON.stringify(tokens), cost, +estimated, id);
    } else {
      this.db
        .prepare('UPDATE usage SET tokens=?, cost=?, estimated=?, note=? WHERE id=?')
        .run(JSON.stringify(tokens), cost, +estimated, note, id);
    }
  }
  ledger(sessionId?: string): UsageRow[] {
    const rows = sessionId
      ? this.all<Raw<UsageRow, 'tokens'>>('SELECT * FROM usage WHERE session_id=? ORDER BY rowid DESC', sessionId)
      : this.all<Raw<UsageRow, 'tokens'>>('SELECT * FROM usage ORDER BY rowid DESC LIMIT 500');
    return rows.map(row => ({ ...row, tokens: JSON.parse(row.tokens) }));
  }
  usageRows(): UsageRow[] {
    return this.all<Raw<UsageRow, 'tokens'>>('SELECT * FROM usage ORDER BY rowid').map(row => ({ ...row, tokens: JSON.parse(row.tokens) }));
  }
  // The complete ledger with conversation titles, for the CSV export. Deleted conversations have no title.
  usageRowsWithTitle(): UsageRow[] {
    return this.all<Raw<UsageRow, 'tokens'>>(
      'SELECT u.*, s.title AS title FROM usage u LEFT JOIN sessions s ON s.id=u.session_id ORDER BY u.rowid'
    ).map(row => ({ ...row, tokens: JSON.parse(row.tokens) }));
  }
  spent() {
    return this.total('SELECT COALESCE(SUM(cost),0) AS total FROM usage');
  }
  spentBy(sessionId: string) {
    return this.total('SELECT COALESCE(SUM(cost),0) AS total FROM usage WHERE session_id=?', sessionId);
  }
  reconcileUsage(id: string, cost: number) {
    const result = this.db
      .prepare("UPDATE usage SET cost=?, estimated=0, note='Manually reconciled with the billed amount' WHERE id=? AND estimated=1")
      .run(cost, id);
    if (!result.changes) throw new Error('Only estimated requests can be reconciled.');
  }
  action<K extends ActionKind>(sessionId: string, kind: K, payload: ActionPayloads[K]): ActionOf<K> {
    const action: ActionOf<K> = {
      id: randomUUID(),
      session_id: sessionId,
      kind,
      payload,
      status: 'pending',
      created: new Date().toISOString()
    };
    this.db
      .prepare('INSERT INTO actions VALUES(?,?,?,?,?,?,?)')
      .run(action.id, sessionId, kind, JSON.stringify(payload), action.status, null, action.created);
    return action;
  }
  actionStatus(id: string, status: ActionStatus, result = '') {
    this.db.prepare('UPDATE actions SET status=?, result=? WHERE id=?').run(status, result, id);
  }
  getAction(id: string): Action | undefined {
    const row = this.one<Raw<Action, 'payload'>>('SELECT * FROM actions WHERE id=?', id);
    return row && ({ ...row, payload: JSON.parse(row.payload) } as Action | undefined);
  }
  actions(sessionId: string): Action[] {
    return this.all<Raw<Action, 'payload'>>('SELECT * FROM actions WHERE session_id=? ORDER BY rowid', sessionId).map(
      row => ({ ...row, payload: JSON.parse(row.payload) }) as Action
    );
  }
  // What was done in a conversation after a moment.
  completedSince(sessionId: string, since: string): Action[] {
    return this.all<Raw<Action, 'payload'>>(
      "SELECT * FROM actions WHERE session_id=? AND status='completed' AND created>? ORDER BY rowid",
      sessionId,
      since
    ).map(row => ({ ...row, payload: JSON.parse(row.payload) }) as Action);
  }
  deleteSession(id: string) {
    // Usage survives deletion so removing a chat never resets the spending guard.
    this.transaction(() => {
      // A batch that is still at the provider will cost something. What it is about goes now, and the rest when its price is known.
      this.db.prepare("DELETE FROM batches WHERE session_id=? AND status<>'in_progress'").run(id);
      this.db.prepare("UPDATE batches SET instruction='' WHERE session_id=?").run(id);
      for (const table of ['messages', 'actions', 'contexts', 'blobs', 'compactions', 'sessions']) {
        this.db.prepare(`DELETE FROM ${table} WHERE ${table === 'sessions' ? 'id' : 'session_id'}=?`).run(id);
      }
    });
  }
  close() {
    this.db.close();
  }
}

// One damaged message must not keep the rest of the conversation, or the whole app, from opening.
function readContent(text: string): ContentBlock[] {
  try {
    return JSON.parse(text);
  } catch {
    return [{ type: 'text', text: '[This message cannot be shown: its saved data is damaged.]' }];
  }
}
function parseTags(text: string): string[] {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value.filter(tag => typeof tag === 'string') : [];
  } catch {
    return [];
  }
}
function parseFolders(text: string): ExtraFolder[] {
  try {
    const value = JSON.parse(text || '[]');
    return Array.isArray(value)
      ? value
          .filter(folder => folder && typeof folder.path === 'string' && typeof folder.name === 'string')
          .map(folder => ({ name: folder.name, path: folder.path, write: folder.write === true }))
      : [];
  } catch {
    return [];
  }
}
