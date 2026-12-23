// Asking the database, for the parts of the store. Only this folder knows SQL.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

// Rows as SQLite returns them, before JSON columns are parsed.
export type Raw<T, K extends keyof T> = Omit<T, K> & Record<K, string>;

// SQLite cannot know the shape of a row, so every query states it, next to its columns.
export class Database {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }
  one<T>(sql: string, ...values: SQLInputValue[]) {
    return this.db.prepare(sql).get(...values) as T | undefined;
  }
  all<T>(sql: string, ...values: SQLInputValue[]) {
    return this.db.prepare(sql).all(...values) as T[];
  }
  total(sql: string, ...values: SQLInputValue[]) {
    return this.one<{ total: number }>(sql, ...values)?.total ?? 0;
  }
  run(sql: string, ...values: SQLInputValue[]) {
    return this.db.prepare(sql).run(...values);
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
}
