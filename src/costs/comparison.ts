// What the same work would have cost with other models: the tokens in the ledger, at the prices of today.
import type { Comparison } from '../page-data.ts';
import type { ModelInfo, Rate, UsageRow } from '../types.ts';
import { findProvider } from '../providers/registry.ts';
import { calculateCost, getPrice } from './pricing.ts';

// The last 30 calendar days in local time, the ones that the chart of the spending screen shows.
export function recent(rows: UsageRow[], now = new Date()): UsageRow[] {
  const start = new Date(now);
  start.setDate(start.getDate() - 29);
  start.setHours(0, 0, 0, 0);
  return rows.filter(row => Date.parse(row.created) >= start.getTime());
}

const inputOf = ({ tokens }: UsageRow) =>
  (tokens.input_tokens || 0) + (tokens.cache_creation_input_tokens || 0) + (tokens.cache_read_input_tokens || 0);
// A batch has one row for many requests at a price of its own, so its tokens do not say what another model would cost.
const comparable = ({ estimated, tokens, note }: UsageRow) =>
  !estimated && Object.keys(tokens).length > 0 && !note.startsWith('Batch review');

export function compareModels(rows: UsageRow[], models: ModelInfo[], overrides: Record<string, Rate> = {}, now = new Date()): Comparison {
  // A request that the provider refused was free, and has no tokens either.
  const charged = rows.filter(row => row.cost > 0);
  const used = charged.filter(comparable);
  const largest = used.reduce((most, row) => Math.max(most, inputOf(row)), 0);
  const costs = models.flatMap(({ id, maxInput }): [string, number][] => {
    // A model on this computer always costs nothing, which says nothing about the work it would have done.
    if (findProvider(id)?.provider.local) return [];
    const price = getPrice(id, overrides, now);
    // A model that could not have read the largest request could not have done the work.
    if (!price || (maxInput && largest > maxInput)) return [];
    return [[id, used.reduce((sum, { tokens }) => sum + calculateCost(tokens, price), 0)]];
  });
  return {
    requests: used.length,
    left: charged.length - used.length,
    paid: used.reduce((sum, { cost }) => sum + cost, 0),
    used: [...new Set(used.map(({ model }) => model))],
    costs: used.length ? Object.fromEntries(costs) : {}
  };
}
