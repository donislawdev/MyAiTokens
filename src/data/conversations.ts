// The conversations themselves: what they are called, what they work on, and what their requests begin with.
import { randomUUID } from 'node:crypto';
import type { ExtraFolder, Mode, RequestContext, Session, SessionSummary } from '../types.ts';
import type { Database, Raw } from './database.ts';

export class Conversations {
  private readonly sql: Database;
  constructor(sql: Database) {
    this.sql = sql;
  }
  // The pinned ones first, then by the latest message.
  list(): SessionSummary[] {
    return this.sql
      .all<Raw<SessionSummary, 'tags' | 'folders'>>(
        `SELECT s.*, (SELECT COALESCE(SUM(cost),0) FROM usage WHERE session_id=s.id) AS cost,
      (SELECT MAX(created) FROM messages WHERE session_id=s.id) AS updated FROM sessions s ORDER BY s.pinned DESC, COALESCE(updated,s.created) DESC`
      )
      .map(row => ({ ...row, tags: parseTags(row.tags), folders: parseFolders(row.folders) }));
  }
  get(id: string): Session | undefined {
    const row = this.sql.one<Raw<Session, 'tags' | 'folders'>>('SELECT * FROM sessions WHERE id=?', id);
    return row && { ...row, tags: parseTags(row.tags), folders: parseFolders(row.folders) };
  }
  create(mode: Mode, repo = '', options: { title?: string; instructions?: string } = {}): Session {
    const session = { id: randomUUID(), title: options.title || 'Untitled conversation', mode, repo, created: new Date().toISOString() };
    const instructions = options.instructions || '';
    this.sql.run(
      'INSERT INTO sessions(id,title,mode,repo,created,instructions) VALUES(?,?,?,?,?,?)',
      session.id,
      session.title,
      session.mode,
      session.repo,
      session.created,
      instructions
    );
    return { ...session, pinned: 0, tags: [], model: '', instructions, folders: [] };
  }
  // Other folders the conversation may use besides its project: [{ name, path, write }].
  setFolders(id: string, folders: ExtraFolder[]) {
    this.sql.run('UPDATE sessions SET folders=? WHERE id=?', JSON.stringify(folders), id);
  }
  rename(id: string, title: string) {
    this.sql.run('UPDATE sessions SET title=? WHERE id=?', title, id);
  }
  setTags(id: string, tags: string[]) {
    this.sql.run('UPDATE sessions SET tags=? WHERE id=?', JSON.stringify(tags), id);
  }
  setModel(id: string, model: string) {
    this.sql.run('UPDATE sessions SET model=? WHERE id=?', model, id);
  }
  setPinned(id: string, pinned: boolean) {
    this.sql.run('UPDATE sessions SET pinned=? WHERE id=?', +pinned, id);
  }
  context(id: string): RequestContext | null {
    const row = this.sql.one<{ data: string }>('SELECT data FROM contexts WHERE session_id=?', id);
    return row ? JSON.parse(row.data) : null;
  }
  requestContext(id: string, initial: RequestContext): RequestContext {
    this.sql.run('INSERT OR IGNORE INTO contexts VALUES(?,?)', id, JSON.stringify(initial));
    return this.context(id) ?? initial;
  }
  remove(id: string) {
    // Usage survives deletion so removing a chat never resets the spending guard.
    this.sql.transaction(() => {
      // A batch that is still at the provider will cost something. What it is about goes now, and the rest when its price is known.
      this.sql.run("DELETE FROM batches WHERE session_id=? AND status<>'in_progress'", id);
      this.sql.run("UPDATE batches SET instruction='' WHERE session_id=?", id);
      for (const table of ['messages', 'actions', 'contexts', 'blobs', 'compactions', 'sessions']) {
        this.sql.run(`DELETE FROM ${table} WHERE ${table === 'sessions' ? 'id' : 'session_id'}=?`, id);
      }
    });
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
