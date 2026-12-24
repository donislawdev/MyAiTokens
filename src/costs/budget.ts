import type { Spending } from '../data/spending.ts';
import type { Settings, WayOut } from '../types.ts';

// One place for the spending guard, so chat, tool loops, and summaries obey the same limits.
export function startOfToday(now = new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start.toISOString();
}
// Midnight before the first day of this month, on the clock of this computer.
export const startOfMonth = (now = new Date()) => new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

export const money = (value: number) => `$${value.toFixed(value < 0.1 ? 4 : 2)}`;
// The cost is rounded up and what is left is rounded down, so that two amounts that do not fit never look equal.
const rounded = (value: number, round: (value: number) => number) => {
  const units = value < 0.1 ? 1e4 : 100;
  return money(round(value * units) / units);
};

type Spent = Pick<Spending, 'total' | 'by' | 'since'>;
type Limits = Pick<Settings, 'budget' | 'externalSpend' | 'turnLimit' | 'sessionLimit' | 'dailyLimit' | 'monthlyLimit'>;
interface Limit {
  left: number;
  of: string;
  help: string;
}
// Every limit that is set, and what is left of it. The names in quotes are the ones in Settings.
// Whose request it is and when: what its turn has cost so far, the conversation, and the time that a day and a month are counted from.
interface Asking {
  turnCost?: number;
  sessionId?: string;
  now?: Date;
}
function limitsOf(spent: Spent, settings: Limits, { turnCost = 0, sessionId = '', now = new Date() }: Asking): Limit[] {
  const cheaper = 'choose a less expensive model, or lower "Length of an answer"';
  const total = {
    left: settings.budget - settings.externalSpend - spent.total(),
    of: 'your total budget',
    help: `Raise "Total budget" in Settings, ${cheaper}.`
  };
  const turn = {
    left: settings.turnLimit - turnCost,
    of: 'the money for one turn',
    help: `${turnCost ? 'Send another message to go on. You can also raise' : 'Raise'} "Money for a turn" in Settings, ${cheaper}.`
  };
  // One long Code session cannot use up the whole budget. This counts everything the conversation has spent.
  const conversation = sessionId &&
    settings.sessionLimit > 0 && {
      left: settings.sessionLimit - spent.by(sessionId),
      of: 'the limit for this conversation',
      help: `Start a new conversation, summarize the older messages, raise "Limit for a conversation" in Settings, ${cheaper}.`
    };
  const day = settings.dailyLimit > 0 && {
    left: settings.dailyLimit - spent.since(startOfToday(now)),
    of: 'the limit for today',
    help: `Go on tomorrow, raise "Limit for a day" in Settings, ${cheaper}.`
  };
  const month = settings.monthlyLimit > 0 && {
    left: settings.monthlyLimit - spent.since(startOfMonth(now)),
    of: 'the limit for this month',
    help: `Go on next month, raise "Limit for a month" in Settings, ${cheaper}.`
  };
  return [total, turn, conversation, day, month].filter(limit => !!limit);
}
// Returns an explanation when a request must not start, or null when it may proceed.
export function guardMessage(spent: Spent, settings: Limits, reserve: number, asking: Asking = {}): string | null {
  // A model on this computer costs nothing, also when the budget is used up.
  if (reserve === 0) return null;
  const reached = limitsOf(spent, settings, asking).find(({ left }) => reserve > left);
  if (!reached) return null;
  return `Not sent: this request could cost up to ${rounded(reserve, Math.ceil)}, and only ${rounded(Math.max(0, reached.left), Math.floor)} is left of ${reached.of}. ${reached.help}`;
}
// The most that the first request of a new turn may cost.
export const roomForTurn = (spent: Spent, settings: Limits, asking: Omit<Asking, 'turnCost'> = {}) =>
  Math.max(0, Math.min(...limitsOf(spent, settings, asking).map(({ left }) => left)));

// A request was not sent because of a limit. `ways` are the changes that would let it through.
export class LimitError extends Error {
  readonly ways: WayOut[];
  constructor(message: string, ways: WayOut[] = []) {
    super(message);
    this.ways = ways;
  }
}
