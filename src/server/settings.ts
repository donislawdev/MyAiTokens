// Checks the settings that arrive from the page. Anything not listed here is ignored, so a page can never set what has its own route.
import { maxNotes } from '../agent/notes.ts';
import { checkThinking } from '../conversation/thinking.ts';
import { describeModel, isModelName } from '../providers/registry.ts';
import type { CacheMode, Rate, Settings, ThinkingLevel } from '../types.ts';
import { isInteger, isObject, isText, type JsonObject } from '../values.ts';
import { fail } from './http.ts';

type Checks = { [K in keyof Settings]?: (value: unknown, key: K) => Settings[K] };

const number =
  (minimum: number, maximum: number) =>
  (value: unknown, key: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) throw fail(`Invalid ${key}.`);
    return value;
  };
const whole =
  (minimum: number, maximum: number) =>
  (value: unknown, key: string): number => {
    if (!isInteger(value)) throw fail(`Invalid ${key}.`);
    return number(minimum, maximum)(value, key);
  };
const flag =
  (message?: string) =>
  (value: unknown, key: string): boolean => {
    if (typeof value !== 'boolean') throw fail(message ?? `Invalid setting: ${key}.`);
    return value;
  };
const oneOf =
  <T extends string>(values: readonly T[], message: string) =>
  (value: unknown): T => {
    const found = values.find(item => item === value);
    if (found === undefined) throw fail(message);
    return found;
  };
// An empty text means "choose automatically".
const optionalModel =
  (message: string) =>
  (value: unknown): string => {
    if (value !== '' && !isModelName(value)) throw fail(message);
    return value;
  };

const checks: Checks = {
  budget: number(0.01, 1e6),
  externalSpend: number(0, 1e6),
  turnLimit: number(0.001, 10000),
  dailyLimit: number(0, 1e6),
  monthlyLimit: number(0, 1e6),
  sessionLimit: number(0, 1e6),
  budgetAlert: whole(0, 100),
  maxTokens: whole(128, 1280000),
  maxRounds: whole(1, 200),
  webMaxUses: whole(1, 10),
  compactAt: whole(0, 2000000),
  compactKeep: whole(1, 10),
  trimTurnAt: whole(0, 2000000),
  approvalTimeout: whole(1, 1440),
  commandTimeout: whole(5, 1800),
  model: value => {
    if (!isModelName(value)) throw fail('Invalid model ID.');
    return value;
  },
  summaryModel: optionalModel('Invalid summary model ID.'),
  exploreModel: optionalModel('Invalid explorer model ID.'),
  systemPrompt: value => {
    if (!isText(value) || value.length > 16000) throw fail('System instructions must be at most 16,000 characters.');
    return value;
  },
  thinkingLevel: oneOf<ThinkingLevel>(
    ['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'off', 'minimal', 'between_tools'],
    'Invalid thinking level.'
  ),
  autoApprove: oneOf(['manual', 'edits', 'all'], 'Invalid approval mode.'),
  cacheMode: oneOf<CacheMode>(['off', '5m', '1h'], 'Invalid cache mode.'),
  webAccess: oneOf(['off', 'ask', 'on'], 'Invalid web access mode.'),
  webCareful: oneOf(['commands', 'all', 'off'], 'Invalid setting for careful mode after web search.'),
  projectInstructions: flag('Invalid project instructions setting.'),
  pruneResults: flag('Invalid setting for shortening old tool results.'),
  projectMap: flag(),
  blockInstallScripts: flag(),
  offlineAuto: flag(),
  openAtStart: flag(),
  localRoom: whole(8192, 1048576),
  // Notes are edited per project. An empty text removes the project's notes.
  projectNotes: value => {
    if (!isObject(value) || Object.keys(value).length > 100) throw fail('Invalid project notes.');
    const notes: Settings['projectNotes'] = {};
    for (const [folder, text] of Object.entries(value)) {
      if (!isText(text) || text.length > maxNotes || folder.length > 1000) {
        throw fail(`Project notes must be at most ${maxNotes.toLocaleString('en-US')} characters.`);
      }
      if (text.trim()) notes[folder] = text.trim();
    }
    return notes;
  },
  templates: value => {
    if (!Array.isArray(value) || value.length > 30) throw fail('Save at most 30 templates.');
    return value.map(template => {
      const [name, text] = [template?.name, template?.text].map(field => (isText(field) ? field.trim() : ''));
      if (!name || name.length > 60 || !text || text.length > 10000) {
        throw fail('A template needs a name of 1 to 60 characters and text of 1 to 10,000 characters.');
      }
      return { name, text };
    });
  },
  priceOverrides: value => {
    if (!isObject(value) || Object.keys(value).length > 30) throw fail('Invalid price overrides.');
    const overrides: Record<string, Rate> = Object.create(null);
    const valid = (price: unknown): price is number => typeof price === 'number' && Number.isFinite(price) && price > 0 && price <= 10000;
    for (const [model, rate] of Object.entries(value)) {
      if (!isModelName(model) || !isObject(rate) || !valid(rate.input) || !valid(rate.output)) {
        throw fail('Token prices must be positive numbers.');
      }
      overrides[model] = { input: rate.input, output: rate.output, cacheWrite: rate.input * 1.25, cacheRead: rate.input * 0.1 };
    }
    return overrides;
  }
};

function apply<K extends keyof Settings>(next: Settings, key: K, value: unknown) {
  const check = checks[key];
  if (check && value !== undefined) next[key] = check(value, key);
}

// `forModel` is the model of the conversation the user is looking at, when it has its own: the thinking level is checked against that model.
export function validateSettings(input: JsonObject, current: Settings, describe = describeModel, forModel = ''): Settings {
  const next = { ...current };
  for (const key of Object.keys(checks) as (keyof Settings)[]) apply(next, key, input[key]);
  const model = describe(forModel || next.model);
  const fits = (level: ThinkingLevel) => model.thinking.levels.includes(level);
  if (input.model !== undefined && input.thinkingLevel === undefined && !fits(next.thinkingLevel)) next.thinkingLevel = 'auto';
  // The thinking level is shared by all conversations, but each can use its own model. A level that was chosen for another conversation's
  // model may not fit this one. Such a conversation simply runs on Auto (see sessionSettings), so it must not block unrelated settings.
  // Only a level that is being set now, or one that fits, is checked.
  if (input.thinkingLevel !== undefined || fits(next.thinkingLevel)) checkThinking(next, model);
  return next;
}
