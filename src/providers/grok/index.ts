// Grok, by xAI. Its API says what every request cost, but does not limit how much a model reasons.
import type { ModelInfo, Rate, ThinkingSupport } from '../../types.ts';
import { isObject, isText, type JsonObject } from '../../values.ts';
import { describeFrom, findModel, keepsForFree, listedThinking, thinks, times, type Catalogue, type CatalogueEntry } from '../catalogue.ts';
import type { OnlineProvider } from '../contract.ts';
import { explainStatus } from '../http.ts';
import { ResponsesClient } from '../responses/client.ts';
import type { Dialect } from '../responses/dialect.ts';
import { GrokBatches } from './batches.ts';

// PDFs would have to be uploaded first, which this app does not do.
const accepts = { images: true, imageTypes: ['image/png', 'image/jpeg', 'image/webp'], pdf: false };
// A request of 200,000 tokens already costs twice as much.
const model = (version: string, price: Rate, thinking: ThinkingSupport, maxInput: number): CatalogueEntry => ({
  name: `Grok ${version}`,
  price: { ...price, threshold: 199999, high: times(price, 2) },
  thinking,
  maxInput,
  maxOutput: 128000,
  ...accepts
});
const catalogue: Catalogue = {
  'grok-4.7': model('4.7', keepsForFree(2, 6, 0.5), thinks('high', [], ['low', 'medium', 'high', 'xhigh']), 500000),
  'grok-4.6': model('4.6', keepsForFree(2, 6, 0.5), thinks('high', [], ['low', 'medium', 'high', 'xhigh']), 500000),
  'grok-4.5': model('4.5', keepsForFree(2, 6, 0.3), thinks('high', [], ['low', 'medium', 'high']), 500000),
  'grok-4.3': model('4.3', keepsForFree(1.25, 2.5, 0.2), thinks('low', ['off'], ['low', 'medium']), 1000000)
};

// The list also holds models that make images, which have no price for text.
const fromList = ({ data }: JsonObject): ModelInfo[] =>
  (Array.isArray(data) ? data : []).filter(isObject).flatMap(({ id, context_length, completion_text_token_price, capabilities }) => {
    if (!isText(id) || !id.startsWith('grok-') || typeof completion_text_token_price !== 'number') return [];
    const known = describeFrom(catalogue, id);
    const { reasoning_effort, default_reasoning_effort } = isObject(capabilities) ? capabilities : {};
    return [
      {
        ...known,
        ...accepts,
        thinking: listedThinking(reasoning_effort, default_reasoning_effort) ?? known.thinking,
        ...(typeof context_length === 'number' ? { maxInput: context_length } : {})
      }
    ];
  });

const ticksPerDollar = 1e10;
const dialect: Dialect = {
  id: 'grok',
  api: {
    company: 'xAI',
    account: 'https://console.x.ai',
    base: 'https://api.grok.com/v1',
    endpoints: [
      { method: 'GET', path: '/models' },
      { method: 'POST', path: '/responses' },
      { method: 'POST', path: '/files' },
      { method: 'POST', path: '/batches' },
      { method: 'GET', path: /^\/batches\/[\w-]{1,100}$/ },
      { method: 'GET', path: /^\/batches\/[\w-]{1,100}\/results$/, query: ['limit', 'pagination_token'] }
    ],
    headers: ({ key }) => ({ authorization: `Bearer ${key}` }),
    explain(status, detail) {
      if (/encrypted_content/.test(detail)) return { kind: 'reasoning' };
      // A wrong key can also be answered like a mistake in the request.
      return status === 400 && /api key/i.test(detail) ? { kind: 'key' } : explainStatus(status, detail);
    }
  },
  systemRole: 'system',
  mediaInResults: false,
  fields: ({ conversation, web }): JsonObject => ({
    include: ['reasoning.encrypted_content', ...(web ? ['web_search_call.action.sources'] : [])],
    ...(conversation ? { prompt_cache_key: conversation } : {}),
    ...(web ? { max_turns: web.searches } : {})
  }),
  webTools: () => [{ type: 'web_search' }],
  models: fromList,
  cost: ({ cost_in_usd_ticks: ticks }) => (typeof ticks === 'number' && ticks >= 0 ? ticks / ticksPerDollar : undefined),
  batches: api => new GrokBatches(api, dialect)
};

export const grok: OnlineProvider = {
  id: 'grok',
  assistant: 'Grok',
  company: 'xAI',
  // Compared with the Models and Pricing pages.
  checked: '2026-12-22',
  environment: { key: 'XAI_API_KEY' },
  keyPage: 'https://console.x.ai/team/default/api-keys',
  pricingPage: 'https://docs.grok.com/developers/pricing',
  dataUse: { training: 'never', keptDays: 30, page: 'https://docs.grok.com/developers/faq/security', checked: '2026-12-22' },
  options: [],
  reasoningScope: 'model',
  searchOpensPages: true,
  reasoningUnlimited: true,
  // A file that is uploaded there may have 50 MB.
  batch: { rate: 0.8, maxBytes: 48e6 },
  webSearchPrice: 0.005,
  modelIds: Object.keys(catalogue),
  defaultModel: 'grok-4.7',
  smallModels: ['grok-4.3'],
  describe: id => describeFrom(catalogue, id),
  price: id => findModel(catalogue, id)?.price ?? null,
  connect: ({ fetchImpl } = {}) => new ResponsesClient(dialect, fetchImpl)
};
