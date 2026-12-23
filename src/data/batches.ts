// Batch reviews: a batch lives at the provider until its results are read and added to the conversation, possibly after a restart of this app.
import { randomUUID } from 'node:crypto';
import type { Batch, BatchEntry, BatchFile } from '../types.ts';
import type { Database, Raw } from './database.ts';

interface NewBatch {
  sessionId: string;
  remoteId: string;
  model: string;
  instruction: string;
  files: BatchFile[];
  usageId: string;
}

export class Batches {
  private readonly sql: Database;
  constructor(sql: Database) {
    this.sql = sql;
  }
  add({ sessionId, remoteId, model, instruction, files, usageId }: NewBatch): Batch {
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
    this.sql.run(
      'INSERT INTO batches(id,session_id,remote_id,model,status,instruction,files,usage_id,created) VALUES(?,?,?,?,?,?,?,?,?)',
      row.id,
      sessionId,
      remoteId,
      model,
      row.status,
      instruction,
      JSON.stringify(files),
      usageId,
      row.created
    );
    return row;
  }
  list(sessionId?: string): Batch[] {
    const columns =
      'id, session_id, remote_id, model, status, instruction, files, usage_id, created, checked, ended, note, length(report) > 0 AS has_report';
    const rows = sessionId
      ? this.sql.all<Raw<Batch, 'files'>>(`SELECT ${columns} FROM batches WHERE session_id=? ORDER BY rowid DESC`, sessionId)
      : this.sql.all<Raw<Batch, 'files'>>(`SELECT ${columns} FROM batches ORDER BY rowid DESC`);
    return rows.map(row => ({ ...row, files: JSON.parse(row.files) }));
  }
  // The full results of a finished batch: [{ path, severity, summary, text }], or null when there are none.
  report(id: string, sessionId: string): BatchEntry[] | null {
    const row = this.sql.one<{ report: string }>('SELECT report FROM batches WHERE id=? AND session_id=?', id, sessionId);
    if (!row?.report) return null;
    try {
      return JSON.parse(row.report);
    } catch {
      return null;
    }
  }
  isOpen(id: string) {
    return !!this.sql.one("SELECT id FROM batches WHERE id=? AND status='in_progress'", id);
  }
  // The ones that are still at the provider, oldest first.
  open() {
    return this.list()
      .filter(batch => batch.status === 'in_progress')
      .toReversed();
  }
  update(id: string, fields: Partial<Record<'status' | 'checked' | 'ended' | 'note' | 'report', string>>) {
    const allowed = new Set(['status', 'checked', 'ended', 'note', 'report']);
    for (const [key, value] of Object.entries(fields)) {
      if (allowed.has(key)) this.sql.run(`UPDATE batches SET ${key}=? WHERE id=?`, value, id);
    }
  }
  remove(id: string) {
    this.sql.run('DELETE FROM batches WHERE id=?', id);
  }
}
