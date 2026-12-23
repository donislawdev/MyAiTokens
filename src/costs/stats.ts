// Usage statistics from the ledger. "Saved" compares what a request cost with what the same tokens
// would have cost without prompt caching, using the local price table. It is an estimate and can be
// negative when a cache write was never read back.
import { startOfMonth } from './budget.ts';
import { getPrice, calculateCost } from './pricing.ts';
import type { UsageDay, UsageStats, UsageTotals } from '../page-data.ts';
import type { Rate, UsageRow } from '../types.ts';

const blank = (): UsageTotals => ({
  requests: 0,
  cost: 0,
  saved: 0,
  inputTokens: 0,
  cacheRead: 0,
  cacheWrite: 0,
  outputTokens: 0,
  thinkingTokens: 0,
  webSearches: 0
});

const pad = (number: number) => String(number).padStart(2, '0');
// Calendar day in local time, the same way the daily limit counts.
const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

// The most a request could cost, left in the ledger by a crash. Every other estimate is built from the tokens that were received.
const isAllowance = ({ estimated, note }: UsageRow) => !!estimated && !/estimated from the tokens received/.test(note || '');

// What a day costs: the average of the last two weeks, or of the time since the first request when that is shorter.
// Null in the first three days, when one busy afternoon would look like a habit.
function dailyPace(rows: UsageRow[], now: number): number | null {
  const first = rows.reduce((least, { created }) => Math.min(least, Date.parse(created)), Infinity);
  const days = Math.min(14, (now - first) / 864e5);
  if (Number.isNaN(days) || days < 3) return null;
  return rows.reduce((sum, row) => sum + (Date.parse(row.created) >= now - days * 864e5 && !isAllowance(row) ? row.cost : 0), 0) / days;
}

// The last 30 calendar days, oldest first.
function lastDays(now: number): UsageDay[] {
  return Array.from({ length: 30 }, (_, index) => {
    const date = new Date(now);
    date.setDate(date.getDate() - (29 - index));
    return { date: dayKey(date), cost: 0, estimated: 0, requests: 0 };
  });
}

// What one request adds to every sum it belongs to.
function amountsOf(row: UsageRow, overrides: Record<string, Rate>): UsageTotals {
  const usage = row.tokens || {};
  const cacheRead = usage.cache_read_input_tokens || 0;
  const cacheWrite = usage.cache_creation_input_tokens || 0;
  const inputTokens = (usage.input_tokens || 0) + cacheRead + cacheWrite;
  const outputTokens = usage.output_tokens || 0;
  const measured = Object.keys(usage).length > 0 && !row.estimated;
  const price = measured ? getPrice(row.model, overrides, new Date(row.created)) : null;
  const uncached = { input_tokens: inputTokens, output_tokens: outputTokens, server_tool_use: usage.server_tool_use };
  return {
    requests: 1,
    cost: row.cost,
    saved: price ? calculateCost(uncached, price) - row.cost : 0,
    inputTokens,
    cacheRead,
    cacheWrite,
    outputTokens,
    thinkingTokens: usage.output_tokens_details?.thinking_tokens || 0,
    webSearches: usage.server_tool_use?.web_search_requests || 0
  };
}
const amountNames = Object.keys(blank()) as (keyof UsageTotals)[];
function add(target: UsageTotals, amounts: UsageTotals) {
  for (const name of amountNames) target[name] += amounts[name];
}

export function usageStats(rows: UsageRow[], overrides: Record<string, Rate> = {}, now = Date.now()): UsageStats {
  const pace = dailyPace(rows, now);
  const result: UsageStats = {
    pace,
    monthEnd: null,
    total: blank(),
    week: blank(),
    month: blank(),
    compaction: blank(),
    byModel: {},
    pending: { requests: 0, cost: 0 },
    days: lastDays(now)
  };
  const weekStart = now - 7 * 864e5;
  const monthStart = Date.parse(startOfMonth(new Date(now)));
  const days = new Map(result.days.map(day => [day.date, day]));
  for (const row of rows) {
    const day = days.get(dayKey(new Date(row.created)));
    if (day) {
      // Allowances are kept apart from settled cost.
      day[row.estimated ? 'estimated' : 'cost'] += row.cost;
      day.requests++;
    }
    // What is not confirmed counts towards the budget, so it is part of every sum. How much of them it is, is reported as well.
    if (row.estimated) {
      result.pending.requests++;
      result.pending.cost += row.cost;
    }
    const amounts = amountsOf(row, overrides);
    const created = Date.parse(row.created);
    result.byModel[row.model] ??= blank();
    add(result.total, amounts);
    add(result.byModel[row.model], amounts);
    if (created >= weekStart) add(result.week, amounts);
    if (created >= monthStart) add(result.month, amounts);
    if (row.note?.startsWith('Context compaction')) add(result.compaction, amounts);
  }
  const today = new Date(now);
  const daysToCome = (new Date(today.getFullYear(), today.getMonth() + 1, 1).getTime() - now) / 864e5;
  if (pace !== null) result.monthEnd = result.month.cost + pace * daysToCome;
  return result;
}

// Text that a spreadsheet would run as a formula gets a leading apostrophe, so a conversation title cannot inject one.
const csvCell = (value: string | number | null | undefined) => {
  let text = String(value ?? '');
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

// "allowance" is a reserved worst case left by a crash. "estimate" is a cut-off request settled from the tokens that were received.
function statusOf(row: UsageRow): string {
  if (row.estimated) return isAllowance(row) ? 'allowance' : 'estimate';
  return row.note?.startsWith('Manually reconciled') ? 'reconciled' : 'settled';
}

// The whole ledger as CSV. Rows may carry a `title` from the conversation they belong to.
export function usageCsv(rows: UsageRow[]): string {
  const lines = [
    [
      'date',
      'conversation',
      'model',
      'input_tokens',
      'output_tokens',
      'cache_read_tokens',
      'cache_write_tokens',
      'thinking_tokens',
      'cost_usd',
      'status',
      'note'
    ].join(',')
  ];
  for (const row of rows) {
    const usage = row.tokens || {};
    lines.push(
      [
        row.created,
        row.title ?? '(deleted conversation)',
        row.model,
        usage.input_tokens || 0,
        usage.output_tokens || 0,
        usage.cache_read_input_tokens || 0,
        usage.cache_creation_input_tokens || 0,
        usage.output_tokens_details?.thinking_tokens || 0,
        row.cost,
        statusOf(row),
        row.note || ''
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}
