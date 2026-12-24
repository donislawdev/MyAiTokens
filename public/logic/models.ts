// Everything the page has to know about a model by its name: whose it is, what it costs, and how it can think.
import type { AppSummary, ProviderSummary } from '../../src/page-data.ts';
import type { ModelInfo, Rate, ThinkingLevel, ThinkingSupport } from '../../src/types.ts';

// "openai:gpt-6-luna" belongs to the provider before the colon. A name without one belongs to the first provider.
export function providerOf(app: Pick<AppSummary, 'providers'>, model: string): ProviderSummary | null {
  const at = model.indexOf(':');
  return at < 0 ? (app.providers[0] ?? null) : (app.providers.find(provider => provider.id === model.slice(0, at)) ?? null);
}
const bare = (model: string) => model.slice(model.indexOf(':') + 1);
export function modelInfo(app: Pick<AppSummary, 'catalogue'>, model: string): ModelInfo {
  return app.catalogue.find(item => item.id === model) ?? { id: model, name: bare(model), thinking: { known: false, levels: ['auto'] } };
}
export const isFree = ({ input, output }: Pick<Rate, 'input' | 'output'>) => !input && !output;
// A price the user entered comes before the bundled one. A model on this computer costs nothing. A dated name ("claude-haiku-4-5-20251001")
// has the price of the plain one.
export function priceOf(app: Pick<AppSummary, 'prices' | 'settings' | 'providers'>, model: string): Rate | null {
  const own = app.settings.priceOverrides ?? {};
  if (Object.hasOwn(own, model)) return own[model];
  if (providerOf(app, model)?.local) return { input: 0, output: 0 };
  if (Object.hasOwn(app.prices, model)) return app.prices[model];
  const plain = Object.keys(app.prices).find(name => model.startsWith(`${name}-`) && /^\d{8}$/.test(model.slice(name.length + 1)));
  return plain ? app.prices[plain] : null;
}

interface ModelGroup {
  provider: ProviderSummary;
  models: ModelInfo[];
}
// The models that can be used now, by provider. `also` is the one in use, which is listed even when its provider has no key or stopped
// offering it: a choice that is not on the list would look like another one. `all` adds the bundled models of providers without a key.
export function modelGroups(app: AppSummary, { also = '', all = false } = {}): ModelGroup[] {
  const usable = new Map(app.models.map(model => [model.id, model]));
  return app.providers
    .map(provider => {
      const mine = (model: ModelInfo) => providerOf(app, model.id) === provider;
      const models = [...usable.values()].filter(mine);
      if (!models.length && (all || provider.configured)) {
        models.push(...app.catalogue.filter(model => mine(model) && priceOf(app, model.id)));
      }
      if (also && !models.some(model => model.id === also) && providerOf(app, also) === provider) models.push(modelInfo(app, also));
      return { provider, models };
    })
    .filter(({ models }) => models.length);
}

// Who could answer what this model declined: the first one its provider names, or else its first other model that costs no more. Only
// one that can be used with the same key, so the conversation does not go to another company by itself.
export function afterRefusal(app: AppSummary, model: string): ModelInfo | null {
  const mine = providerOf(app, model);
  const usable = modelGroups(app).find(({ provider }) => provider === mine)?.models ?? [];
  const named = modelInfo(app, model).afterRefusal;
  const can = (id: string) => usable.find(item => item.id === id);
  const now = priceOf(app, model);
  if (named) return named.map(can).find(item => !!item) ?? null;
  const cheaper = ({ id }: ModelInfo) => {
    const price = priceOf(app, id);
    return id !== model && !!price && !!now && price.output <= now.output && price.input <= now.input;
  };
  return (
    app.catalogue
      .filter(cheaper)
      .map(({ id }) => can(id))
      .find(item => !!item) ?? null
  );
}

interface Thinking {
  levels: ThinkingLevel[];
  level: ThinkingLevel;
  usual?: ThinkingLevel;
  note?: 'unknown' | 'none' | 'budget' | 'always';
}
// What the user has to know about the levels, when there is something to say.
function noteOf({ known, levels, minimumOutput }: ThinkingSupport): Thinking['note'] {
  if (!known) return 'unknown';
  if (levels.length < 2) return 'none';
  if (minimumOutput) return 'budget';
  return levels.some(level => level === 'off' || level === 'between_tools') ? undefined : 'always';
}
// The level in use and the ones to choose from. A level that this model does not have counts as 'auto', as the server does it too.
export function thinkingOf(app: Pick<AppSummary, 'catalogue'>, model: string, chosen: ThinkingLevel): Thinking {
  const support = modelInfo(app, model).thinking;
  const { levels, default: usual } = support;
  return {
    levels,
    level: levels.includes(chosen) ? chosen : 'auto',
    usual,
    note: noteOf(support)
  };
}

// How full the model's window is. While a request runs, what the model has written so far will be part of the next request.
interface ContextUse {
  tokens: number;
  writing: number;
  limit: number;
  assumed: boolean;
  share: number;
  level: '' | 'warn' | 'bad';
}
const usualLimit = 200000;
export function contextUse(model: ModelInfo, tokens: number, writing = 0): ContextUse {
  const limit = model.maxInput || usualLimit;
  const share = (tokens + writing) / limit;
  return { tokens, writing, limit, assumed: !model.maxInput, share, level: share >= 0.85 ? 'bad' : share >= 0.6 ? 'warn' : '' };
}

interface BudgetUse {
  spent: number;
  left: number;
  total: number;
  share: number;
  level: '' | 'warn' | 'bad';
}
export function budgetUse({ spent, settings: { budget, externalSpend, budgetAlert } }: Pick<AppSummary, 'spent' | 'settings'>): BudgetUse {
  const used = spent + externalSpend;
  const share = budget > 0 ? used / budget : 1;
  return {
    spent: used,
    left: Math.max(0, budget - used),
    total: budget,
    share,
    level: share >= 0.95 ? 'bad' : budgetAlert > 0 && share >= budgetAlert / 100 ? 'warn' : ''
  };
}
