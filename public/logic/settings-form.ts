// What the user changed in Settings and has not saved yet. Only that is sent, so what can be changed while a task runs can also be saved then.
import type { Rate, Settings } from '../../src/types.ts';

// The same limits as in src/server/settings.ts, which has the last word.
interface NumberRule {
  min: number;
  max: number;
  whole?: boolean;
  unit: 'usd' | 'tokens' | 'seconds' | 'minutes' | 'percent' | 'requests' | 'searches' | 'turns';
}
export const numberRules = {
  budget: { min: 0.01, max: 1e6, unit: 'usd' },
  externalSpend: { min: 0, max: 1e6, unit: 'usd' },
  budgetAlert: { min: 0, max: 100, whole: true, unit: 'percent' },
  dailyLimit: { min: 0, max: 1e6, unit: 'usd' },
  monthlyLimit: { min: 0, max: 1e6, unit: 'usd' },
  sessionLimit: { min: 0, max: 1e6, unit: 'usd' },
  turnLimit: { min: 0.001, max: 10000, unit: 'usd' },
  maxRounds: { min: 1, max: 200, whole: true, unit: 'requests' },
  maxTokens: { min: 128, max: 1280000, whole: true, unit: 'tokens' },
  webMaxUses: { min: 1, max: 10, whole: true, unit: 'searches' },
  compactAt: { min: 0, max: 2000000, whole: true, unit: 'tokens' },
  compactKeep: { min: 1, max: 10, whole: true, unit: 'turns' },
  trimTurnAt: { min: 0, max: 2000000, whole: true, unit: 'tokens' },
  commandTimeout: { min: 5, max: 1800, whole: true, unit: 'seconds' },
  localRoom: { min: 8192, max: 1048576, whole: true, unit: 'tokens' },
  approvalTimeout: { min: 1, max: 1440, whole: true, unit: 'minutes' }
} as const satisfies Partial<Record<keyof Settings, NumberRule>>;
export type NumberSetting = keyof typeof numberRules;
const priceRule: NumberRule = { min: 0.0001, max: 10000, unit: 'usd' };
export const textLimits = { systemPrompt: 16000, notes: 8000, templates: 30, templateName: 60, templateText: 10000 };

// "1 000,5", "1,000.5", and "1000.5" are the same number. A lone comma with exactly three digits after it separates thousands.
export function readNumber(text: string): number | null {
  const bare = text.trim().replace(/[\s_']/g, '');
  const decimal =
    /^-?\d+,(\d{1,2}|\d{4,})$/.test(bare) || /^-?0,\d+$/.test(bare) ? bare.replace(',', '.') : bare.replace(/,(?=\d{3}(?:\D|$))/g, '');
  return /^-?(\d+(\.\d*)?|\.\d+)$/.test(decimal) ? Number(decimal) : null;
}
type NumberProblem = 'range' | 'whole';
export function checkNumber(rule: NumberRule, text: string): number | NumberProblem {
  const value = readNumber(text);
  const wrong = rule.whole ? 'whole' : 'range';
  return value === null || value < rule.min || value > rule.max || (rule.whole && !Number.isInteger(value)) ? wrong : value;
}

// The problem with a setting: which one, and what is wrong with it.
export type SettingProblem =
  { kind: NumberProblem; min: number; max: number } | { kind: 'prices' } | { kind: 'long'; max: number } | { kind: 'template' };
interface PriceTexts {
  input: string;
  output: string;
}

export class Edits {
  private changes: Partial<Settings> = {};
  // What was typed into a number field, for as long as it is not a number that can be saved.
  private readonly typed = new Map<NumberSetting, string>();
  private readonly prices = new Map<string, PriceTexts>();
  private readonly saved: () => Settings;
  constructor(saved: () => Settings) {
    this.saved = saved;
  }

  get<K extends keyof Settings>(key: K): Settings[K] {
    const own = this.changes[key];
    return own === undefined ? this.saved()[key] : (own as Settings[K]);
  }
  set<K extends keyof Settings>(key: K, value: Settings[K]) {
    if (JSON.stringify(value) === JSON.stringify(this.saved()[key])) delete this.changes[key];
    else this.changes[key] = value;
  }
  numberText(key: NumberSetting) {
    return this.typed.get(key) ?? String(this.get(key));
  }
  setNumber(key: NumberSetting, text: string) {
    const value = checkNumber(numberRules[key], text);
    if (typeof value === 'number') {
      this.typed.delete(key);
      this.set(key, value);
    } else this.typed.set(key, text);
  }
  priceTexts(model: string): PriceTexts {
    const own = this.get('priceOverrides')[model];
    return this.prices.get(model) ?? { input: own ? String(own.input) : '', output: own ? String(own.output) : '' };
  }
  setPrice(model: string, texts: PriceTexts) {
    const { [model]: _, ...others } = this.get('priceOverrides');
    const input = checkNumber(priceRule, texts.input);
    const output = checkNumber(priceRule, texts.output);
    this.prices.delete(model);
    if (!texts.input.trim() && !texts.output.trim()) this.set('priceOverrides', others);
    else if (typeof input === 'number' && typeof output === 'number') {
      // The server adds the prices of the cache, so going back to the saved prices means the saved entry and not a new one.
      const kept = this.saved().priceOverrides[model];
      const rate: Rate = kept?.input === input && kept.output === output ? kept : { input, output };
      this.set('priceOverrides', { ...this.get('priceOverrides'), [model]: rate });
    } else this.prices.set(model, texts);
  }

  // The model whose prices cannot be saved as they are.
  get brokenPrice() {
    return [...this.prices.keys()][0];
  }
  get changed() {
    return this.typed.size > 0 || this.prices.size > 0 || Object.keys(this.changes).length > 0;
  }
  // Some choices can be saved at any time. The server refuses the others while a task runs, because a request that has begun would not see them.
  get waitsForTasks() {
    return (
      this.typed.size > 0 ||
      this.prices.size > 0 ||
      Object.keys(this.changes).some(key => !['thinkingLevel', 'templates', 'model', 'systemPrompt', 'openAtStart'].includes(key))
    );
  }
  problems(): Map<keyof Settings, SettingProblem> {
    const found = new Map<keyof Settings, SettingProblem>();
    for (const [key, text] of this.typed) {
      const { min, max } = numberRules[key];
      const kind = checkNumber(numberRules[key], text);
      if (typeof kind === 'string') found.set(key, { kind, min, max });
    }
    if (this.prices.size) found.set('priceOverrides', { kind: 'prices' });
    if (this.get('systemPrompt').length > textLimits.systemPrompt) {
      found.set('systemPrompt', { kind: 'long', max: textLimits.systemPrompt });
    }
    if (Object.values(this.get('projectNotes')).some(text => text.length > textLimits.notes)) {
      found.set('projectNotes', { kind: 'long', max: textLimits.notes });
    }
    if (this.get('templates').some(({ name, text }) => !name.trim() || !text.trim())) found.set('templates', { kind: 'template' });
    return found;
  }
  toSave(): Partial<Settings> {
    return { ...this.changes };
  }
  clear() {
    this.changes = {};
    this.typed.clear();
    this.prices.clear();
  }
}
