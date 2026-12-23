// What every request used and cost.
import { randomUUID } from 'node:crypto';
import type { Usage, UsageRow } from '../types.ts';
import type { Database, Raw } from './database.ts';

const parsed = (row: Raw<UsageRow, 'tokens'>): UsageRow => ({ ...row, tokens: JSON.parse(row.tokens) });

export class Spending {
  private readonly sql: Database;
  constructor(sql: Database) {
    this.sql = sql;
  }
  total() {
    return this.sql.total('SELECT COALESCE(SUM(cost),0) AS total FROM usage');
  }
  since(iso: string) {
    return this.sql.total('SELECT COALESCE(SUM(cost),0) AS total FROM usage WHERE created>=?', iso);
  }
  by(sessionId: string) {
    return this.sql.total('SELECT COALESCE(SUM(cost),0) AS total FROM usage WHERE session_id=?', sessionId);
  }
  record(sessionId: string, model: string, tokens: Usage, cost: number, { estimated = false, note = '' } = {}): string {
    const id = randomUUID();
    this.sql.run(
      'INSERT INTO usage(id,session_id,model,tokens,cost,estimated,created,note) VALUES(?,?,?,?,?,?,?,?)',
      id,
      sessionId,
      model,
      JSON.stringify(tokens),
      cost,
      +estimated,
      new Date().toISOString(),
      note
    );
    return id;
  }
  // `note` is only changed when given.
  update(id: string, tokens: Usage, cost: number, estimated = false, note?: string) {
    if (note === undefined) {
      this.sql.run('UPDATE usage SET tokens=?, cost=?, estimated=? WHERE id=?', JSON.stringify(tokens), cost, +estimated, id);
    } else {
      this.sql.run('UPDATE usage SET tokens=?, cost=?, estimated=?, note=? WHERE id=?', JSON.stringify(tokens), cost, +estimated, note, id);
    }
  }
  reconcile(id: string, cost: number) {
    const result = this.sql.run(
      "UPDATE usage SET cost=?, estimated=0, note='Manually reconciled with the billed amount' WHERE id=? AND estimated=1",
      cost,
      id
    );
    if (!result.changes) throw new Error('Only estimated requests can be reconciled.');
  }
  // The requests of one conversation, or the latest ones of all, newest first.
  ledger(sessionId?: string): UsageRow[] {
    const rows = sessionId
      ? this.sql.all<Raw<UsageRow, 'tokens'>>('SELECT * FROM usage WHERE session_id=? ORDER BY rowid DESC', sessionId)
      : this.sql.all<Raw<UsageRow, 'tokens'>>('SELECT * FROM usage ORDER BY rowid DESC LIMIT 500');
    return rows.map(parsed);
  }
  // Every request there ever was, oldest first.
  rows(): UsageRow[] {
    return this.sql.all<Raw<UsageRow, 'tokens'>>('SELECT * FROM usage ORDER BY rowid').map(parsed);
  }
  // The complete ledger with conversation titles, for the CSV export. Deleted conversations have no title.
  rowsWithTitle(): UsageRow[] {
    return this.sql
      .all<Raw<UsageRow, 'tokens'>>('SELECT u.*, s.title AS title FROM usage u LEFT JOIN sessions s ON s.id=u.session_id ORDER BY u.rowid')
      .map(parsed);
  }
  // Total input tokens of the newest settled request, i.e. the size of the context the model last saw.
  lastInputTokens(sessionId: string, since = ''): number | null {
    // A request that the provider refused is settled at zero with no usage. It says nothing about the context size, so skip it.
    const rows = this.sql.all<{ tokens: string }>(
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
}
