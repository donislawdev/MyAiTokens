// DeepSeek. Its prices double in the busy hours, and it sends its reasoning in plain text.
import type { ModelInfo, Price, Rate } from '../../types.ts';
import { isObject, isText, type JsonObject } from '../../values.ts';
import { describeFrom, findModel, keepsForFree, listedThinking, thinks, times, type Catalogue, type CatalogueEntry } from '../catalogue.ts';
import type { OnlineProvider } from '../contract.ts';
import { explainStatus } from '../http.ts';
import { ResponsesClient } from '../responses/client.ts';
import type { Dialect } from '../responses/dialect.ts';

const model = (name: string, price: Rate, images: boolean): CatalogueEntry => ({
  name: `DeepSeek ${name}`,
  price,
  thinking: thinks('high', ['off'], ['low', 'high', 'max']),
  maxInput: 1048576,
  maxOutput: 393216,
  images,
  pdf: false
});
const catalogue: Catalogue = {
  'deepseek-v4-pro': model('V4 Pro', keepsForFree(0.66, 1.98, 0.022), false),
  'deepseek-flash': model('Flash', keepsForFree(0.15, 0.6, 0.003), true)
};

// 01:00-04:00 and 06:00-10:00 UTC from Monday to Friday. Chinese holidays are cheaper too, but this app does not know them.
export function isBusy(at: Date): boolean {
  const day = at.getUTCDay();
  const hour = at.getUTCHours();
  return day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
}
function price(id: string, at: Date): Price | null {
  const usual = findModel(catalogue, id)?.price;
  if (!usual) return null;
  const busy = times(usual, 2);
  // An answer can run into the busy hours, so their price is always the one that is set aside.
  return isBusy(at) ? busy : { ...usual, threshold: 0, high: busy };
}

const fromList = ({ data }: JsonObject): ModelInfo[] =>
  (Array.isArray(data) ? data : [])
    .filter(isObject)
    .flatMap(({ id, name, context_window, max_output_tokens, input_modalities, effort }) => {
      if (!isText(id)) return [];
      const known = describeFrom(catalogue, id);
      const levels = isObject(effort) ? effort : {};
      // The list names the levels of thinking, but not that it can be turned off, which every model allows.
      const thinking = listedThinking(
        Array.isArray(levels.supported_levels) ? [...levels.supported_levels, 'none'] : undefined,
        levels.default_level
      );
      return [
        {
          ...known,
          name: known.name !== id ? known.name : isText(name) && name ? name : id,
          thinking: thinking ?? known.thinking,
          pdf: false,
          ...(typeof context_window === 'number' ? { maxInput: context_window } : {}),
          ...(typeof max_output_tokens === 'number' ? { maxOutput: max_output_tokens } : {}),
          ...(Array.isArray(input_modalities) ? { images: input_modalities.includes('image') } : {})
        }
      ];
    });

const dialect: Dialect = {
  id: 'deepseek',
  api: {
    company: 'DeepSeek',
    account: 'https://platform.deepseek.com',
    base: 'https://api.deepseek.com',
    endpoints: [
      { method: 'GET', path: '/models' },
      { method: 'POST', path: '/responses' }
    ],
    headers: ({ key }) => ({ authorization: `Bearer ${key}` }),
    explain: explainStatus
  },
  systemRole: 'system',
  mediaInResults: true,
  // With tools, every earlier answer has to come with its reasoning. One that another model wrote, or that was cut off, has none.
  missingReasoning: '(The reasoning behind this answer was not kept.)',
  fields: () => ({}),
  // Only the smaller model has its own two tools, one that searches and one that opens the links in the user's message.
  webTools: id =>
    id.startsWith('deepseek-flash') ? [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }] : [{ type: 'web_search' }],
  models: fromList
};

export const deepseek: OnlineProvider = {
  id: 'deepseek',
  assistant: 'DeepSeek',
  company: 'DeepSeek',
  // Compared with the Models & Pricing page.
  checked: '2026-12-22',
  environment: { key: 'DEEPSEEK_API_KEY' },
  keyPage: 'https://platform.deepseek.com/api_keys',
  pricingPage: 'https://api-docs.deepseek.com/quick_start/pricing',
  dataUse: {
    training: 'allowed',
    country: 'CN',
    page: 'https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html',
    checked: '2026-12-22'
  },
  options: [],
  reasoningScope: 'provider',
  showsAllReasoning: true,
  searchOpensPages: true,
  webSearchPrice: 0,
  modelIds: Object.keys(catalogue),
  defaultModel: 'deepseek-v4-pro',
  smallModels: ['deepseek-flash'],
  describe: id => describeFrom(catalogue, id),
  price,
  connect: ({ fetchImpl } = {}) => new ResponsesClient(dialect, fetchImpl)
};
