// LM Studio: open models on this computer. It answers through the API that OpenAI defined. How much a model keeps in view is decided when it
// is loaded, so the app loads it with the room from Settings.
import type { MessageResult, ModelInfo } from '../../types.ts';
import { asObject, asObjects, asText, type JsonObject } from '../../values.ts';
import { listedThinking } from '../catalogue.ts';
import type { FetchLike, LocalProvider, ModelRequest, ProviderClient, RequestAuth, StreamHandlers, TokenCount } from '../contract.ts';
import { ProviderError } from '../errors.ts';
import { ApiClient, explainStatus, type ApiDescription } from '../http.ts';
import { common, describe, describeApi, limitsOf, recognize, roomOf } from '../local/program.ts';
import { askHere } from '../local/request.ts';
import { ResponsesClient } from '../responses/client.ts';
import type { Dialect } from '../responses/dialect.ts';

const page = 'https://lmstudio.ai/download';
const company = 'LM Studio';
const explain: ApiDescription['explain'] = (status, detail) => {
  if (/context (length|size|window)|tokens to keep/i.test(detail)) return { kind: 'too-long' };
  return explainStatus(status, detail);
};
const advice = {
  key: 'LM Studio is set to ask for an API token, which this app cannot send yet. The switch is in LM Studio under Developer, Server Settings, Require Authentication.'
};
const describeOne = (path: string, endpoints: ApiDescription['endpoints']): ApiDescription => {
  const api = describeApi({ company, page, path, endpoints, explain });
  return { ...api, advice: { ...api.advice, ...advice } };
};
const own = describeOne('/api/v1', [
  { method: 'GET', path: '/models' },
  { method: 'POST', path: '/models/load' }
]);
const dialect: Dialect = {
  id: 'lmstudio',
  api: describeOne('/v1', [{ method: 'POST', path: '/responses' }]),
  systemRole: 'system',
  mediaInResults: false,
  fields: () => ({}),
  webTools: () => [],
  models: () => []
};

function toModel(model: JsonObject, auth: RequestAuth): ModelInfo {
  const id = asText(model.key);
  const { vision, reasoning, trained_for_tool_use } = asObject(model.capabilities);
  // Only the named levels are part of the API that answers. "On" and "off" exist in LM Studio itself.
  const { allowed_options, default: usual } = asObject(reasoning);
  const thinking = listedThinking(allowed_options, usual);
  return {
    ...describe(id),
    name: asText(model.display_name) || id,
    // Its documentation promises tools to every model. In version 0.4.32 one that was not trained for them never saw any (measured 2026-12-24),
    // and it made up what is in the files that it could not read.
    ...(trained_for_tool_use === false ? { tools: false } : {}),
    images: vision === true,
    imageTypes: ['image/png', 'image/jpeg'],
    pdf: false,
    thinking: thinking && thinking.levels.length > 1 ? thinking : { known: true, levels: ['auto'] },
    ...limitsOf(roomOf(auth, model.max_context_length))
  };
}

class LmStudioClient implements ProviderClient {
  private readonly api: ApiClient;
  private readonly answers: ResponsesClient;
  constructor(fetchImpl: FetchLike = askHere) {
    this.api = new ApiClient(own, fetchImpl);
    this.answers = new ResponsesClient(dialect, fetchImpl);
  }

  async models(auth: RequestAuth): Promise<ModelInfo[]> {
    return (await this.list(auth)).filter(({ type, key }) => type === 'llm' && asText(key)).map(model => toModel(model, auth));
  }
  count(request: ModelRequest, auth: RequestAuth): Promise<TokenCount> {
    return this.answers.count(request, auth);
  }
  async message(request: ModelRequest, auth: RequestAuth, handlers: StreamHandlers): Promise<MessageResult> {
    await this.load(request, auth);
    return this.answers.message(request, auth, handlers);
  }

  private async list(auth: RequestAuth): Promise<JsonObject[]> {
    const { models } = await recognize(company, auth, this.api.json('/models', auth), status => status === 401 || status >= 500);
    if (Array.isArray(models)) return asObjects(models);
    throw new ProviderError('This version of LM Studio is too old for this app. Update it to 0.4 or newer, then try again.', {
      kind: 'request'
    });
  }
  // LM Studio does not say what it does with a request that is longer than the model's room, so none is sent.
  private async load(request: ModelRequest, auth: RequestAuth): Promise<void> {
    const { model } = request;
    const found = (await this.list(auth)).find(({ key }) => key === model);
    if (!found) throw refused(`LM Studio has no model called ${model} any more. Choose another one.`);
    const room = roomOf(auth, found.max_context_length);
    const loaded = asObjects(found.loaded_instances).map(({ config }) => Number(asObject(config).context_length));
    if (loaded.length && !loaded.some(length => length >= room)) {
      throw refused(
        `LM Studio has loaded this model with room for ${count(Math.max(...loaded))} tokens, and this app is set to ${count(room)}. Eject the model in LM Studio and try again: the app then loads it with enough room. Or choose less room in Settings \u2192 Providers.`
      );
    }
    const { tokens } = await this.answers.count(request, auth);
    if (tokens > limitsOf(room).maxInput) {
      throw refused(
        `This request has about ${count(tokens)} tokens, and the model has room for ${count(limitsOf(room).maxInput)}. ${this.api.adviceFor('too-long')}`,
        'too-long'
      );
    }
    if (!loaded.length) await this.api.json('/models/load', { ...auth, body: { model, context_length: room } }, dialect.api.patience);
  }
}
const count = (tokens: number) => tokens.toLocaleString('en-US');
// Nothing was generated, as if the program itself had answered with an error.
const refused = (message: string, kind: 'request' | 'too-long' = 'request') => new ProviderError(message, { kind, status: 400 });

export const lmstudio: LocalProvider = {
  ...common,
  id: 'lmstudio',
  assistant: 'LM Studio',
  company,
  checked: '2026-12-23',
  local: { port: 1234, page, models: 'https://lmstudio.ai/models' },
  connect: ({ fetchImpl } = {}) => new LmStudioClient(fetchImpl)
};
