// Usage statistics from the ledger. "Saved" compares what a request cost with what the same tokens
// would have cost without prompt caching, using the local price table. It is an estimate and can be
// negative when a cache write was never read back.
import { getPrice, calculateCost } from './pricing.ts';
import type { UsageDay, UsageStats, UsageTotals } from '../page-data.ts';
import type { Rate, UsageRow } from '../types.ts';

const blank = (): UsageTotals => ({ requests: 0, cost: 0, saved: 0, inputTokens: 0, cacheRead: 0, cacheWrite: 0, outputTokens: 0, thinkingTokens: 0, webSearches: 0 });

const pad = (number: number) => String(number).padStart(2, '0');
// Calendar day in local time, the same way the daily limit counts.
const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

export function usageStats(rows: UsageRow[], overrides: Record<string, Rate> = {}, now = Date.now()): UsageStats {
  const result: UsageStats = { total: blank(), week: blank(), compaction: blank(), byModel: {}, pending: { requests: 0, cost: 0 }, days: [] };
  const weekStart = now - 7 * 864e5;
  // The last 30 calendar days, oldest first. Allowances are kept apart from settled cost.
  const days = new Map<string, UsageDay>();
  for (let back = 29; back >= 0; back--) {
    const date = new Date(now); date.setDate(date.getDate() - back);
    const entry: UsageDay = { date: dayKey(date), cost: 0, estimated: 0, requests: 0 };
    days.set(entry.date, entry); result.days.push(entry);
  }
  for (const row of rows) {
    const day = days.get(dayKey(new Date(row.created)));
    if (day) { day[row.estimated ? 'estimated' : 'cost'] += row.cost; day.requests++; }
    // Allowances are guesses until reconciled, so they are reported separately.
    if (row.estimated) { result.pending.requests++; result.pending.cost += row.cost; continue; }
    const usage = row.tokens || {};
    const measured = Object.keys(usage).length > 0;
    const price = getPrice(row.model, overrides, new Date(row.created));
    const cacheRead = usage.cache_read_input_tokens || 0, cacheWrite = usage.cache_creation_input_tokens || 0;
    const input = (usage.input_tokens || 0) + cacheRead + cacheWrite;
    const baseline = measured && price ? calculateCost({ input_tokens: input, output_tokens: usage.output_tokens || 0, server_tool_use: usage.server_tool_use }, price) : null;
    const add = (target: UsageTotals) => {
      target.requests++; target.cost += row.cost; target.inputTokens += input; target.cacheRead += cacheRead; target.cacheWrite += cacheWrite;
      target.outputTokens += usage.output_tokens || 0; target.thinkingTokens += usage.output_tokens_details?.thinking_tokens || 0;
      target.webSearches += usage.server_tool_use?.web_search_requests || 0;
      if (baseline !== null) target.saved += baseline - row.cost;
    };
    add(result.total);
    if (Date.parse(row.created) >= weekStart) add(result.week);
    if (row.note?.startsWith('Context compaction')) add(result.compaction);
    add(result.byModel[row.model] ??= blank());
  }
  return result;
}

// Text that a spreadsheet would run as a formula gets a leading apostrophe, so a conversation title cannot inject one.
const csvCell = (value: unknown) => {
  let text = value === null || value === undefined ? '' : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// The whole ledger as CSV. Rows may carry a `title` from the conversation they belong to.
export function usageCsv(rows: UsageRow[]): string {
  const lines = [['date', 'conversation', 'model', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'thinking_tokens', 'cost_usd', 'status', 'note'].join(',')];
  for (const row of rows) {
    const usage = row.tokens || {};
    // "allowance" is a reserved worst case left by a crash; "estimate" is a cut-off request settled from the tokens that were received.
    const status = row.estimated ? (/estimated from the tokens received/.test(row.note || '') ? 'estimate' : 'allowance') : row.note?.startsWith('Manually reconciled') ? 'reconciled' : 'settled';
    lines.push([row.created, row.title ?? '(deleted conversation)', row.model, usage.input_tokens || 0, usage.output_tokens || 0, usage.cache_read_input_tokens || 0,
      usage.cache_creation_input_tokens || 0, usage.output_tokens_details?.thinking_tokens || 0, row.cost, status, row.note || ''].map(csvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
