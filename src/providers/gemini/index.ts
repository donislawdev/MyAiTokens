// Gemini, by Google.
import type { ContentBlock } from '../../types.ts';
import { asObject, asText } from '../../values.ts';
import type { OnlineProvider } from '../contract.ts';
import { GeminiClient } from './client.ts';
import { checked, describe, modelIds, price } from './models.ts';

// The search suggestions, which Google wants to be shown as they are: https://aistudio.google.com/docs/terms
const searchNotice = (content: ContentBlock[]) =>
  content
    .flatMap(block => {
      const result = block.type === 'web_search_tool_result' && block.native?.provider === 'gemini' ? block.native.item.result : null;
      return Array.isArray(result) ? result.map(entry => asText(asObject(entry).search_suggestions)) : [];
    })
    .join('');

export const gemini: OnlineProvider = {
  id: 'gemini',
  assistant: 'Gemini',
  company: 'Google',
  checked,
  environment: { key: 'GEMINI_API_KEY' },
  keyPage: 'https://aistudio.google.com/apikey',
  pricingPage: 'https://aistudio.google.com/docs/pricing',
  // The terms do not say for how long content is kept, only that it is.
  dataUse: { training: 'free-tier', page: 'https://aistudio.google.com/docs/terms', checked: '2026-12-22' },
  // Every search the model runs is billed, also one that the answer does not show.
  options: ['showReasoning'],
  reasoningScope: 'provider',
  searchOpensPages: true,
  searchNotice,
  // The requests of a batch may have 20 MB together. More would have to be uploaded first, to an address that is not known before.
  batch: { rate: 0.5, maxBytes: 19e6 },
  webSearchPrice: 0.014,
  modelIds,
  defaultModel: 'gemini-helium',
  smallModels: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  describe,
  price,
  connect: ({ fetchImpl } = {}) => new GeminiClient(fetchImpl)
};
