// What was said in the conversations, and the summaries that stand for the older part of it.
import { randomUUID } from 'node:crypto';
import type { Compaction, ContentBlock, Role, StoredMessage } from '../types.ts';
import type { Database, Raw } from './database.ts';

export class Messages {
  private readonly sql: Database;
  constructor(sql: Database) {
    this.sql = sql;
  }
  of(id: string): StoredMessage[] {
    return this.sql.all<Raw<StoredMessage, 'content'>>('SELECT * FROM messages WHERE session_id=? ORDER BY rowid', id).map(row => ({
      ...row,
      content: readContent(row.content)
    }));
  }
  // Messages of all conversations that contain a text in lower case, with their content as saved. SQLite ignores upper and lower case
  // for ASCII letters only. For any other text every message is returned, and the caller has to look closer.
  containing(text: string) {
    return /^[\x20-\x7e]+$/.test(text)
      ? this.sql.all<{ session_id: string; content: string }>(
          'SELECT session_id, content FROM messages WHERE instr(lower(content), ?) > 0 ORDER BY rowid',
          JSON.stringify(text).slice(1, -1)
        )
      : this.sql.all<{ session_id: string; content: string }>('SELECT session_id, content FROM messages ORDER BY rowid');
  }
  // Conversations whose last message is a tool call, so its result is missing.
  endingInToolCall(): string[] {
    return this.sql
      .all<{ id: string }>(
        `SELECT session_id AS id FROM messages WHERE rowid IN (SELECT MAX(rowid) FROM messages GROUP BY session_id)
      AND role='assistant' AND instr(content, '"type":"tool_use"') > 0`
      )
      .map(row => row.id);
  }
  add(id: string, role: Role, content: ContentBlock[], created = new Date().toISOString(), ctx = ''): StoredMessage {
    const row = { id: randomUUID(), session_id: id, role, content, created, ctx };
    this.sql.run(
      'INSERT INTO messages(id,session_id,role,content,created,ctx) VALUES(?,?,?,?,?,?)',
      row.id,
      id,
      role,
      JSON.stringify(content),
      row.created,
      ctx
    );
    return row;
  }
  setContent(id: string, content: ContentBlock[]) {
    this.sql.run('UPDATE messages SET content=? WHERE id=?', JSON.stringify(content), id);
  }
  // Reasoning of these messages was refused by the API once. Their ctx keeps the model but no longer matches any request, so it is left out
  // from now on.
  markReasoningStale(ids: string[]) {
    for (const id of ids) this.sql.run("UPDATE messages SET ctx=substr(ctx,1,instr(ctx,'|'))||'stale' WHERE id=?", id);
  }
  // Deletes the messages after the given one (or, when inclusive, starting with it). Returns the removed ids.
  truncate(sessionId: string, messageId: string, inclusive = false): string[] {
    const row = this.sql.one<{ position: number }>(
      'SELECT rowid AS position FROM messages WHERE id=? AND session_id=?',
      messageId,
      sessionId
    );
    if (!row) throw new Error('Message not found.');
    const operator = inclusive ? '>=' : '>';
    const ids = this.sql
      .all<{ id: string }>(`SELECT id FROM messages WHERE session_id=? AND rowid${operator}?`, sessionId, row.position)
      .map(item => item.id);
    this.sql.run(`DELETE FROM messages WHERE session_id=? AND rowid${operator}?`, sessionId, row.position);
    return ids;
  }
  // Replaces one of the user's messages and everything after it with a new user message.
  // A summary that began at the replaced message now begins at the new one, so it stays valid.
  replaceFrom(sessionId: string, messageId: string, content: ContentBlock[]): StoredMessage {
    return this.sql.transaction(() => {
      const compaction = this.compaction(sessionId);
      const removed = this.truncate(sessionId, messageId, true);
      const message = this.add(sessionId, 'user', content);
      if (compaction && removed.includes(compaction.from_id)) this.saveCompaction(sessionId, compaction.summary, message.id);
      return message;
    });
  }
  compaction(sessionId: string) {
    return this.sql.one<Compaction>('SELECT * FROM compactions WHERE session_id=?', sessionId) || null;
  }
  saveCompaction(sessionId: string, summary: string, fromId: string) {
    this.sql.run('INSERT OR REPLACE INTO compactions VALUES(?,?,?,?)', sessionId, summary, fromId, new Date().toISOString());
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
