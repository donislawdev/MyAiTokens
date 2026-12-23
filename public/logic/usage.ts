// What is known about the cost of a request. The server says it in the note of each row.
import type { UsageRow } from '../../src/types.ts';

export type RowKind = 'exact' | 'estimate' | 'allowance' | 'corrected' | 'summary';
export function rowKind({ estimated, note }: Pick<UsageRow, 'estimated' | 'note'>): RowKind {
  if (estimated) return /estimated from the tokens received/.test(note) ? 'estimate' : 'allowance';
  return note.startsWith('Manually reconciled') ? 'corrected' : note.startsWith('Context compaction') ? 'summary' : 'exact';
}
