// The Claude models this app version knows, and how the Models API describes the ones a key can use.
import type { Effort, ModelInfo, Rate, ThinkingLevel, ThinkingSupport } from '../../types.ts';
import { allEfforts, describeFrom, findModel, thinks, type Catalogue, type CatalogueEntry } from '../catalogue.ts';

// Compared with the Models overview, Pricing, Extended thinking, and Effort pages, and with the live model list.
export const checked = '2026-12-22';

const rate = (input: number, output: number, cacheRead: number): Rate => ({
  input,
  output,
  cacheWrite: input * 1.25,
  cacheWriteLong: input * 2,
  cacheRead
});

// Older models think only when they are given a budget of tokens, which has to be smaller than the output limit.
const thinksOnBudget: ThinkingSupport = {
  known: true,
  levels: ['auto', 'low', 'medium', 'high', 'off'],
  default: 'off',
  minimumOutput: 1024
};

// From the page Fallback models. Haiku has none there, but the page Retrying a refused request sends its requests to a Sonnet.
const fallbacks: Record<string, readonly string[]> = {
  'claude-fable-5-2': ['claude-fable-5-1', 'claude-opus-5', 'claude-opus-4-8'],
  'claude-fable-5-1': ['claude-opus-5', 'claude-opus-4-8'],
  'claude-fable-5': ['claude-opus-5', 'claude-opus-4-8'],
  'claude-opus-5-6': ['claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8'],
  'claude-opus-5-5': ['claude-opus-5', 'claude-opus-4-8'],
  'claude-opus-5': ['claude-opus-4-8'],
  'claude-sonnet-5-6': ['claude-sonnet-5-5', 'claude-sonnet-5'],
  'claude-sonnet-5-5': ['claude-sonnet-5'],
  'claude-haiku-5-5': ['claude-sonnet-5-5', 'claude-sonnet-5']
};
const withFallbacks = (models: Catalogue): Catalogue =>
  Object.fromEntries(Object.entries(models).map(([id, entry]) => [id, fallbacks[id] ? { ...entry, afterRefusal: fallbacks[id] } : entry]));

const model = (
  name: string,
  price: CatalogueEntry['price'],
  thinking: ThinkingSupport,
  maxInput = 1000000,
  maxOutput = 128000
): CatalogueEntry => ({ name: `Claude ${name}`, price, thinking, maxInput, maxOutput, images: true, pdf: true });

export const catalogue: Catalogue = withFallbacks({
  'claude-opus-5-6': model('Opus 5.6', rate(4, 20, 0.2), thinks('medium')),
  'claude-sonnet-5-6': model('Sonnet 5.6', rate(2, 10, 0.1), thinks('medium')),
  'claude-haiku-5-5': model(
    'Haiku 5.5',
    { ...rate(0.1, 0.5, 0.01), threshold: 100000, high: rate(0.5, 2.5, 0.05) },
    thinks('medium', ['off'])
  ),
  'claude-fable-5-2': model('Fable 5.2', rate(8, 40, 0.2), thinks('high')),
  'claude-mythos-5-2': model('Mythos 5.2', rate(8, 40, 0.2), thinks('high')),
  'claude-opus-5-5': model('Opus 5.5', rate(4, 20, 0.2), thinks('medium')),
  'claude-sonnet-5-5': model('Sonnet 5.5', rate(2, 10, 0.1), thinks('high', ['between_tools'])),
  'claude-fable-5-1': model('Fable 5.1', rate(10, 50, 0.25), thinks('high')),
  'claude-mythos-5-1': model('Mythos 5.1', rate(10, 50, 0.25), thinks('high')),
  'claude-opus-5': model('Opus 5', rate(5, 25, 0.5), thinks('high', ['off'])),
  'claude-sonnet-5': model('Sonnet 5', rate(2, 10, 0.2), thinks('high', ['off'])),
  'claude-fable-5': model('Fable 5', rate(10, 50, 1), thinks('high')),
  'claude-mythos-5': model('Mythos 5', rate(10, 50, 1), thinks('high')),
  'claude-opus-4-8': model('Opus 4.8', rate(5, 25, 0.5), thinks('off', ['off'])),
  'claude-opus-4-7': model('Opus 4.7', rate(5, 25, 0.5), thinks('off', ['off'])),
  'claude-opus-4-6': model('Opus 4.6', rate(5, 25, 0.5), thinks('off', ['off'], ['low', 'medium', 'high', 'max'])),
  'claude-sonnet-4-6': model('Sonnet 4.6', rate(3, 15, 0.3), thinks('off', ['off'], ['low', 'medium', 'high', 'max'])),
  'claude-opus-4-5': model('Opus 4.5', rate(5, 25, 0.5), thinksOnBudget, 200000, 64000),
  'claude-haiku-4-5': model('Haiku 4.5', rate(1, 5, 0.1), thinksOnBudget, 200000, 64000)
});

interface Supported {
  supported?: boolean;
}
// One entry of GET /v1/models, as far as this app reads it.
export interface ListedModel {
  id: string;
  display_name?: string;
  max_tokens?: number | null;
  max_input_tokens?: number | null;
  lifecycle?: string;
  capabilities?: {
    effort?: Supported & Partial<Record<Effort, Supported>>;
    thinking?: Supported & { types?: Partial<Record<'adaptive' | 'enabled' | 'disabled' | 'between_tools', Supported>> };
    image_input?: Supported;
    pdf_input?: Supported;
  };
}

function listedThinking({ capabilities }: ListedModel, known: ThinkingSupport): ThinkingSupport {
  const { thinking, effort } = capabilities ?? {};
  const types = thinking?.types ?? {};
  if (!thinking) return known;
  if (thinking.supported === false) return { known: true, levels: ['auto'] };
  // Only the older models in the catalogue are asked with a budget. One that is not there runs on its default.
  if (types.adaptive?.supported !== true) return known.minimumOutput ? known : { known: true, levels: ['auto'] };
  const off: ThinkingLevel[] = types.disabled?.supported ? ['off'] : types.between_tools?.supported ? ['between_tools'] : [];
  return {
    known: true,
    default: known.default,
    levels: ['auto', ...allEfforts.filter(level => effort?.supported !== false && effort?.[level]?.supported === true), ...off]
  };
}
// What the list says about a model wins over what this app version remembers.
export function fromList(listed: ListedModel): ModelInfo {
  const known = describeFrom(catalogue, listed.id);
  const { capabilities } = listed;
  return {
    id: listed.id,
    name: listed.display_name || known.name,
    maxInput: listed.max_input_tokens ?? known.maxInput,
    maxOutput: listed.max_tokens ?? known.maxOutput,
    images: capabilities?.image_input?.supported ?? known.images,
    pdf: capabilities?.pdf_input?.supported ?? known.pdf,
    thinking: listedThinking(listed, known.thinking),
    ...(known.afterRefusal ? { afterRefusal: known.afterRefusal } : {})
  };
}
export const needsBudget = (id: string) => findModel(catalogue, id)?.thinking.minimumOutput !== undefined;
export const thinksUnasked = (id: string) => (findModel(catalogue, id)?.thinking.default ?? 'off') !== 'off';
