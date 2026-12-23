import type { Store } from '../data/store.ts';
import type { Settings } from '../types.ts';

// One place for the spending guard, so chat, tool loops, and summaries obey the same limits.
export function startOfToday(now = new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start.toISOString();
}

export const money = (value: number) => `$${value.toFixed(value < 0.1 ? 4 : 2)}`;
// The cost is rounded up and what is left is rounded down, so that two amounts that do not fit never look equal.
const rounded = (value: number, round: (value: number) => number) => { const units = value < 0.1 ? 1e4 : 100; return money(round(value * units) / units); };

type Spending = Pick<Store, 'spent' | 'spentBy' | 'spentSince'>;
type Limits = Pick<Settings, 'budget' | 'externalSpend' | 'turnLimit' | 'sessionLimit' | 'dailyLimit'>;
// Returns an explanation when a request must not start, or null when it may proceed. The names in quotes are the ones in Settings.
export function guardMessage(store: Spending, settings: Limits, reserve: number, turnCost = 0, now = new Date(), sessionId = ''): string | null {
  const cheaper = 'choose a less expensive model, or lower "Length of an answer"';
  const limits = [
    { left: settings.budget - settings.externalSpend - store.spent(), of: 'your total budget', help: `Raise "Total budget" in Settings, ${cheaper}.` },
    { left: settings.turnLimit - turnCost, of: 'the money for one turn', help: `${turnCost ? 'Send another message to go on. You can also raise' : 'Raise'} "Money for a turn" in Settings, ${cheaper}.` },
    // One long Code session cannot use up the whole budget. This counts everything the conversation has spent.
    sessionId && settings.sessionLimit > 0 && { left: settings.sessionLimit - store.spentBy(sessionId), of: 'the limit for this conversation', help: `Start a new conversation, summarize the older messages, raise "Limit for a conversation" in Settings, ${cheaper}.` },
    settings.dailyLimit > 0 && { left: settings.dailyLimit - store.spentSince(startOfToday(now)), of: 'the limit for today', help: `Go on tomorrow, raise "Limit for a day" in Settings, ${cheaper}.` }
  ];
  const reached = limits.find(limit => limit && reserve > limit.left);
  if (!reached) return null;
  return `Not sent: this request could cost up to ${rounded(reserve, Math.ceil)}, and only ${rounded(Math.max(0, reached.left), Math.floor)} is left of ${reached.of}. ${reached.help}`;
}
