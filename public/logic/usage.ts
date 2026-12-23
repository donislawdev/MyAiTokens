// What is known about the cost of a request. The server says it in the note of each row.
import type { UsageStats } from '../../src/page-data.ts';
import type { UsageRow } from '../../src/types.ts';

export type RowKind = 'exact' | 'estimate' | 'allowance' | 'corrected' | 'summary';
export function rowKind({ estimated, note }: Pick<UsageRow, 'estimated' | 'note'>): RowKind {
  if (estimated) return /estimated from the tokens received/.test(note) ? 'estimate' : 'allowance';
  return note.startsWith('Manually reconciled') ? 'corrected' : note.startsWith('Context compaction') ? 'summary' : 'exact';
}

// How long the budget lasts at the pace of the last two weeks. `days` counts whole days.
export type BudgetTime = { kind: 'early' | 'idle' | 'empty' | 'today' | 'long' } | { kind: 'days'; days: number };
export function budgetTime(left: number, { pace }: Pick<UsageStats, 'pace'>): BudgetTime {
  if (left <= 0) return { kind: 'empty' };
  if (pace === null) return { kind: 'early' };
  if (pace <= 0) return { kind: 'idle' };
  const days = Math.floor(left / pace);
  return days < 1 ? { kind: 'today' } : days > 365 ? { kind: 'long' } : { kind: 'days', days };
}
