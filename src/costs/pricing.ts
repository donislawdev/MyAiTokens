// What a request costs. The prices themselves belong to the providers. The user can correct any of them in Settings.
import type { ModelInfo, Price, Settings, Usage } from '../types.ts';
import type { ModelRequest, TokenCount } from '../providers/contract.ts';
import { findProvider, modelName, providerOf, providers } from '../providers/registry.ts';
import { isInteger } from '../values.ts';

// The bundled price of every known model, by the name the app uses for it.
export const bundledPrices = (at = new Date()): Record<string, Price> =>
  Object.fromEntries(
    providers.flatMap(provider =>
      provider.modelIds.map(id => [modelName(provider, id), { ...provider.price(id, at)!, webSearch: provider.webSearchPrice }])
    )
  );

// Null for a model whose price nobody knows: such a model cannot be used until the user enters one.
export function getPrice(model: string, overrides: Record<string, Price> = {}, at = new Date()): Price | null {
  const found = findProvider(model);
  if (!found) return null;
  const price = Object.hasOwn(overrides, model) ? overrides[model] : found.provider.price(found.id, at);
  return price && { webSearch: found.provider.webSearchPrice, ...price };
}

// A model on this computer.
export const isFree = ({ input, output }: Price) => !input && !output;

export function calculateCost(usage: Usage, price: Price): number {
  const totalInput = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
  const rate = price.high && price.threshold && totalInput > price.threshold ? price.high : price;
  const creation = usage.cache_creation || {};
  const long = creation.ephemeral_1h_input_tokens || 0;
  const short = Math.max(0, (usage.cache_creation_input_tokens || 0) - long);
  return (
    ((usage.input_tokens || 0) * rate.input +
      (usage.output_tokens || 0) * rate.output +
      short * (rate.cacheWrite ?? rate.input * 1.25) +
      long * (rate.cacheWriteLong ?? rate.input * 2) +
      (usage.cache_read_input_tokens || 0) * (rate.cacheRead ?? rate.input * 0.1)) /
      1e6 +
    (usage.server_tool_use?.web_search_requests || 0) * (price.webSearch ?? 0)
  );
}

// A request that was cut off (Stop, a dropped connection) never reports its final usage. What it most likely cost is built from what is known:
// the input reported when the stream began (or the counted input, if it never did) plus the output received so far (see OutputMeter).
// Reasoning that the API neither showed nor reported cannot be seen, so this can be too low.
// The ledger keeps such a row as an estimate that can be reconciled with the provider's own figure.
export function interruptedUsage({
  observed = {},
  inputTokens = 0,
  outputTokens = 0
}: {
  observed?: Usage;
  inputTokens?: number;
  outputTokens?: number;
}) {
  return {
    ...observed,
    input_tokens: observed.input_tokens ?? inputTokens,
    output_tokens: Math.max(observed.output_tokens || 0, outputTokens)
  };
}
// Never more than the allowance that was reserved for the request.
export const interruptedCost = (usage: Usage, price: Price, reserve: number) => Math.min(reserve, calculateCost(usage, price));

// What a request may cost at most, as far as that can be known before it is sent.
export function reserveFor(
  { model, maxTokens, cache }: Pick<ModelRequest, 'model' | 'maxTokens' | 'cache'>,
  { tokens, estimated }: TokenCount,
  price: Price,
  extra = 0
): number {
  // Code and numbers can take many more tokens than their length suggests.
  const input = estimated ? tokens * 1.4 : tokens;
  // Reasoning without a limit has no worst case. Twice the output limit is far more than an answer usually takes.
  const output = providerOf(model).provider.reasoningUnlimited ? maxTokens * 2 : maxTokens;
  return reserveCost(input, output, price, extra, cache === '1h');
}
export function reserveCost(inputTokens: number, maxOutput: number, price: Price, extra = 0, longCache = false): number {
  // Counting is approximate. Allow headroom and use the highest known tier.
  // `extra` covers costs that token counting cannot see, such as web search results.
  // Assume the whole input could be a cache write, which is the most expensive way to bill it.
  const rate = price.high || price;
  const write = longCache ? (rate.cacheWriteLong ?? rate.input * 2) : (rate.cacheWrite ?? rate.input * 1.25);
  return ((Math.ceil(inputTokens * 1.1) + 512) * Math.max(rate.input, write) + maxOutput * rate.output) / 1e6 + extra;
}

// The output limit a request really uses: the model's own cap wins over a higher global setting, so a model with a lower cap
// is not sent a value it would refuse, and the spending allowance is not inflated.
export function outputLimit(settings: Pick<Settings, 'maxTokens'>, { maxOutput }: Pick<ModelInfo, 'maxOutput'>): number {
  return isInteger(maxOutput) && maxOutput > 0 ? Math.min(settings.maxTokens, maxOutput) : settings.maxTokens;
}
