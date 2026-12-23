// The images and PDF files of the conversations.
import { randomUUID } from 'node:crypto';
import type { Database } from './database.ts';

interface BlobRow {
  id: string;
  session_id: string;
  name: string;
  media_type: string;
  data: Uint8Array;
  created: string;
}

export class Attachments {
  private readonly sql: Database;
  constructor(sql: Database) {
    this.sql = sql;
  }
  get(id: string) {
    return this.sql.one<BlobRow>('SELECT * FROM blobs WHERE id=?', id);
  }
  add(sessionId: string, name: string, mediaType: string, bytes: Uint8Array): string {
    const id = randomUUID();
    this.sql.run('INSERT INTO blobs VALUES(?,?,?,?,?,?)', id, sessionId, name, mediaType, bytes, new Date().toISOString());
    return id;
  }
  // How much room they take, in all and in the conversations with the most.
  sizes() {
    const rows = this.sql.all<{ id: string; title: string | null; count: number; bytes: number }>(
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
  removeFrom(sessionId: string) {
    const info = this.sql.one<{ count: number; bytes: number }>(
      'SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(data)),0) AS bytes FROM blobs WHERE session_id=?',
      sessionId
    ) ?? { count: 0, bytes: 0 };
    this.sql.run('DELETE FROM blobs WHERE session_id=?', sessionId);
    return info;
  }
}
