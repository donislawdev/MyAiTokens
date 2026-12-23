// What a model wanted to do in a conversation, such as changing a file or running a command, and what became of it.
import { randomUUID } from 'node:crypto';
import type { Action, ActionKind, ActionOf, ActionPayloads, ActionStatus } from '../types.ts';
import type { Database, Raw } from './database.ts';

const parsed = (row: Raw<Action, 'payload'>) => ({ ...row, payload: JSON.parse(row.payload) }) as Action;

export class Actions {
  private readonly sql: Database;
  constructor(sql: Database) {
    this.sql = sql;
  }
  add<K extends ActionKind>(sessionId: string, kind: K, payload: ActionPayloads[K]): ActionOf<K> {
    const action: ActionOf<K> = {
      id: randomUUID(),
      session_id: sessionId,
      kind,
      payload,
      status: 'pending',
      created: new Date().toISOString()
    };
    this.sql.run(
      'INSERT INTO actions VALUES(?,?,?,?,?,?,?)',
      action.id,
      sessionId,
      kind,
      JSON.stringify(payload),
      action.status,
      null,
      action.created
    );
    return action;
  }
  setStatus(id: string, status: ActionStatus, result = '') {
    this.sql.run('UPDATE actions SET status=?, result=? WHERE id=?', status, result, id);
  }
  // Nobody knows how these ended: the app stopped before they did.
  interruptUnfinished() {
    this.sql.run(
      "UPDATE actions SET status='interrupted', result='Application restarted before this action completed. Check the workspace before retrying.' WHERE status IN ('pending','running')"
    );
  }
  get(id: string): Action | undefined {
    const row = this.sql.one<Raw<Action, 'payload'>>('SELECT * FROM actions WHERE id=?', id);
    return row && parsed(row);
  }
  of(sessionId: string): Action[] {
    return this.sql.all<Raw<Action, 'payload'>>('SELECT * FROM actions WHERE session_id=? ORDER BY rowid', sessionId).map(parsed);
  }
  // What was done in a conversation after a moment.
  completedSince(sessionId: string, since: string): Action[] {
    return this.sql
      .all<Raw<Action, 'payload'>>(
        "SELECT * FROM actions WHERE session_id=? AND status='completed' AND created>? ORDER BY rowid",
        sessionId,
        since
      )
      .map(parsed);
  }
}
