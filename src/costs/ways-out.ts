// A request did not fit into a limit. This finds what would: a turn with new money, a shorter answer, or a less expensive model.
import type { ModelAccess, ModelRequest, TokenCount } from '../providers/contract.ts';
import { modelName, providerOf } from '../providers/registry.ts';
import type { ModelInfo, Price, Settings, WayOut } from '../types.ts';
import { getPrice, outputLimit, reserveFor } from './pricing.ts';

// An answer with less than this is hardly worth its money, because the reasoning counts as well.
const shortest = 4000;
const step = 1000;
interface Refused {
  request: Pick<ModelRequest, 'model' | 'maxTokens' | 'cache'>;
  counted: TokenCount;
  settings: Pick<Settings, 'maxTokens' | 'priceOverrides'>;
  models: Pick<ModelAccess, 'describe' | 'siblings'>;
  // What the request may cost on top of its tokens, for example for a web search.
  allowance: (price: Price, inputTokens: number) => number;
}

export function waysOut({ request, counted, settings, models, allowance }: Refused, room: number): WayOut[] {
  const costOf = (model: string, maxTokens: number, price: Price) =>
    reserveFor({ ...request, model, maxTokens }, counted, price, allowance(price, counted.tokens));
  const price = getPrice(request.model, settings.priceOverrides);
  if (!price) return [];
  const cost = costOf(request.model, request.maxTokens, price);
  // The turn had used up its money. A new one has room for the same request.
  if (cost <= room) return [{ cost }];
  return [shorterAnswer(), otherModel(price)].filter(way => way !== null);

  function shorterAnswer(): WayOut | null {
    const fixed = costOf(request.model, 0, price!);
    const perToken = (costOf(request.model, 1e6, price!) - fixed) / 1e6;
    const maxTokens = Math.min(request.maxTokens, Math.floor((room - fixed) / perToken / step) * step);
    const needed = Math.max(shortest, (models.describe(request.model).thinking.minimumOutput ?? 0) + 1);
    return maxTokens >= needed && maxTokens < request.maxTokens ? { maxTokens, cost: costOf(request.model, maxTokens, price!) } : null;
  }
  // The newest model of the same provider that costs less, can read the same files, and fits. Another provider counts tokens differently.
  function otherModel(now: Price): WayOut | null {
    const { provider } = providerOf(request.model);
    const offered = models.siblings(request.model);
    const current = models.describe(request.model);
    const reads = (model: ModelInfo) =>
      (!current.images || model.images) && (!current.pdf || model.pdf) && !(model.maxInput && model.maxInput < counted.tokens * 1.1);
    for (const model of provider.modelIds.map(id => modelName(provider, id))) {
      const other = getPrice(model, settings.priceOverrides);
      const info = models.describe(model);
      if (
        !other ||
        other.output >= now.output ||
        other.input > now.input ||
        !reads(info) ||
        (offered.length && !offered.some(({ id }) => id === model))
      ) {
        continue;
      }
      const cost = costOf(model, outputLimit(settings, info), other);
      if (cost <= room) return { model, cost };
    }
    return null;
  }
}
