// GPT, by OpenAI.
import type { JsonObject } from '../../values.ts';
import { isObject, asText } from '../../values.ts';
import { describeFrom, findModel } from '../catalogue.ts';
import type { ModelRequest, OnlineProvider } from '../contract.ts';
import { explainStatus } from '../http.ts';
import { ResponsesClient } from '../responses/client.ts';
import type { Dialect } from '../responses/dialect.ts';
import { OpenAiBatches } from './batches.ts';
import { catalogue, checked, fromList, savesOnRequest } from './models.ts';

const lifetimes = { '5m': '30m', '1h': '12h' };
// Saving costs extra, so it is turned off for a request that is never repeated: "explicit" saves only what is marked, and nothing is.
const saving = ({ cache = 'off' }: ModelRequest) => (cache === 'off' ? { mode: 'explicit' } : { mode: 'implicit', ttl: lifetimes[cache] });

const dialect: Dialect = {
  id: 'openai',
  api: {
    company: 'OpenAI',
    account: 'https://platform.openai.com',
    base: 'https://api.openai.com/v1',
    endpoints: [
      { method: 'GET', path: '/models' },
      { method: 'POST', path: '/responses' },
      { method: 'POST', path: '/responses/input_tokens' },
      { method: 'POST', path: '/files' },
      { method: 'GET', path: /^\/files\/[\w-]{1,100}\/content$/ },
      { method: 'POST', path: '/batches' },
      { method: 'GET', path: /^\/batches\/[\w-]{1,100}$/ }
    ],
    headers: ({ key }) => ({ authorization: `Bearer ${key}` }),
    explain(status, detail, payload) {
      const { code, type, param } = isObject(payload) && isObject(payload.error) ? payload.error : {};
      if (type === 'insufficient_quota' || /^credit_balance_exhausted$|_(spend|usage)_limit_exceeded$/.test(String(code))) {
        return { kind: 'credit' };
      }
      if (code === 'context_length_exceeded') return { kind: 'too-long' };
      // Summaries of the reasoning can be reserved for organizations that proved who they are.
      if (status === 400 && (param === 'reasoning.summary' || (/verif/i.test(detail) && /summar/i.test(detail)))) {
        return { kind: 'option', option: 'showReasoning' };
      }
      if (status === 400 && param !== undefined && /encrypted_content/.test(`${asText(param)} ${detail}`)) return { kind: 'reasoning' };
      return explainStatus(status, detail);
    }
  },
  // The field made for instructions is left out of what the newest models keep, so every request would pay for it in full.
  systemRole: 'developer',
  mediaInResults: true,
  countPath: '/responses/input_tokens',
  fields: (request): JsonObject => ({
    include: ['reasoning.encrypted_content', ...(request.web ? ['web_search_call.action.sources'] : [])],
    // A project can be set to a faster tier, which costs more than the prices this app knows.
    service_tier: 'default',
    ...(request.conversation ? { prompt_cache_key: request.conversation } : {}),
    ...(savesOnRequest(request.model) ? { prompt_cache_options: saving(request) } : {}),
    ...(request.web ? { max_tool_calls: request.web.searches + request.web.pages } : {})
  }),
  webTools: () => [{ type: 'web_search' }],
  models: fromList,
  batches: api => new OpenAiBatches(api, dialect)
};

export const openai: OnlineProvider = {
  id: 'openai',
  assistant: 'GPT',
  company: 'OpenAI',
  checked,
  environment: { key: 'OPENAI_API_KEY' },
  keyPage: 'https://platform.openai.com/settings/organization/api-keys',
  pricingPage: 'https://developers.openai.com/api/docs/pricing',
  dataUse: { training: 'never', keptDays: 30, page: 'https://developers.openai.com/api/docs/guides/your-data', checked: '2026-12-22' },
  options: ['showReasoning'],
  reasoningScope: 'model',
  searchOpensPages: true,
  batch: { rate: 0.5 },
  webSearchPrice: 0.01,
  modelIds: Object.keys(catalogue),
  defaultModel: 'gpt-6.2-sol',
  smallModels: ['gpt-6-luna', 'gpt-5.6-luna'],
  describe: id => describeFrom(catalogue, id),
  price: id => findModel(catalogue, id)?.price ?? null,
  connect: ({ fetchImpl } = {}) => new ResponsesClient(dialect, fetchImpl)
};
