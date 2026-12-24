// Ollama: open models on this computer. It also has the API that OpenAI defined, but a request there cannot say how much the model should keep
// in view. Ollama then takes 4,096 tokens on most computers, which is less than this app's own instructions, and cuts off the rest.
import type { MessageResult, ModelInfo, ThinkingSupport } from '../../types.ts';
import { asObject, asObjects, asText, type JsonObject } from '../../values.ts';
import { listedThinking } from '../catalogue.ts';
import type { FetchLike, LocalProvider, ModelRequest, ProviderClient, RequestAuth, StreamHandlers, TokenCount } from '../contract.ts';
import { ProviderError } from '../errors.ts';
import { estimateTokens } from '../estimate.ts';
import { ApiClient, explainStatus, parseLines } from '../http.ts';
import { common, describe, describeApi, limitsOf, recognize, roomOf, stranger } from '../local/program.ts';
import { askHere } from '../local/request.ts';
import { Answer } from './answer.ts';
import { chatBody } from './request.ts';

const page = 'https://ollama.com/download';
const api = describeApi({
  company: 'Ollama',
  page,
  path: '/api',
  endpoints: [
    { method: 'GET', path: '/version' },
    { method: 'GET', path: '/tags' },
    { method: 'POST', path: '/show' },
    { method: 'POST', path: '/chat' }
  ],
  explain(status, detail) {
    if (/longer than the context length|exceeds the (available )?context|context (size|length)/i.test(detail)) return { kind: 'too-long' };
    const meaning = explainStatus(status, detail);
    // There is no key and no account. What the general rules take for one is a plain refusal here.
    return meaning.kind === 'key' || meaning.kind === 'credit' ? { kind: 'request' } : meaning;
  }
});

// Before this one, a request that is too long was cut without a word, and the result of a tool did not say which call it belongs to.
const oldest = [0, 13];
function checkVersion(version: string) {
  const [major, minor] = version.split('.').map(Number);
  // A version that somebody built themselves calls itself 0.0.0.
  if (version === '0.0.0' || !(major < oldest[0] || (major === oldest[0] && minor < oldest[1]))) return;
  throw new ProviderError(`Ollama ${version} is too old for this app. Update it to version ${oldest.join('.')} or newer, then try again.`, {
    kind: 'request'
  });
}

const isElsewhere = ({ remote_host, remote_model }: JsonObject) => !!(asText(remote_host) || asText(remote_model));
const capabilitiesOf = ({ capabilities }: JsonObject) => (Array.isArray(capabilities) ? capabilities : null);
function thinkingOf(about: JsonObject): ThinkingSupport {
  const { values, default: usual } = asObject(about.thinking);
  const never: ThinkingSupport = { known: true, levels: ['auto'] };
  // Older versions only say that a model can think. Then it can also be told not to.
  if (!Array.isArray(values)) return capabilitiesOf(about)?.includes('thinking') ? { known: true, levels: ['auto', 'off'] } : never;
  if (!values.some(value => value !== false)) return never;
  const named = (value: unknown) => (value === false ? 'none' : value);
  return listedThinking(values.map(named), named(usual)) ?? never;
}
function contextLength(about: JsonObject): unknown {
  const info = asObject(about.model_info);
  return info[`${asText(info['general.architecture'])}.context_length`];
}
function toModel(id: string, about: JsonObject, auth: RequestAuth): ModelInfo {
  const can = (what: string) => capabilitiesOf(about)?.includes(what) ?? true;
  return {
    ...describe(id),
    ...(can('tools') ? {} : { tools: false }),
    images: can('vision'),
    imageTypes: ['image/png', 'image/jpeg'],
    pdf: false,
    thinking: thinkingOf(about),
    ...limitsOf(roomOf(auth, contextLength(about)))
  };
}

class OllamaClient implements ProviderClient {
  private readonly api: ApiClient;
  constructor(fetchImpl: FetchLike = askHere) {
    this.api = new ApiClient(api, fetchImpl);
  }

  async models(auth: RequestAuth): Promise<ModelInfo[]> {
    const { version } = await recognize(api.company, auth, this.api.json('/version', auth));
    if (version === undefined) throw stranger(api.company, auth);
    checkVersion(asText(version));
    const installed = asObjects((await this.api.json('/tags', auth)).models)
      .filter(model => !isElsewhere(model))
      .map(({ name }) => asText(name))
      .filter(Boolean);
    const found = await Promise.all(
      installed.map(async (id): Promise<ModelInfo | null> => {
        // One damaged model does not hide the others. Whoever chooses it gets the error of Ollama itself.
        const about = await this.show(id, auth).catch(() => null);
        if (!about) return { ...describe(id), ...limitsOf(roomOf(auth)) };
        const answers = capabilitiesOf(about)?.includes('completion') ?? true;
        return answers && !isElsewhere(about) ? toModel(id, about, auth) : null;
      })
    );
    return found.filter(model => model !== null);
  }
  async count(request: ModelRequest, auth: RequestAuth): Promise<TokenCount> {
    const { messages, tools } = chatBody(request, roomOf(auth), image => `data:image/png;base64,${image}`);
    return { tokens: estimateTokens({ messages, tools }), estimated: true };
  }
  async message(request: ModelRequest, auth: RequestAuth, handlers: StreamHandlers): Promise<MessageResult> {
    // Some names in Ollama stand for a model on its own servers. The promise that nothing leaves this computer is checked every time, because
    // a name can be given to another model at any time.
    if (isElsewhere(await this.show(request.model, auth))) {
      throw new ProviderError(
        `${request.model} runs on the servers of Ollama and not on this computer, so nothing was sent. Choose another model.`,
        { kind: 'request', status: 400 }
      );
    }
    const answer = new Answer(handlers, request.maxTokens);
    const body = chatBody(request, roomOf(auth));
    for await (const piece of this.api.stream('/chat', { ...auth, body }, parseLines)) {
      // An answer that has begun cannot get another status any more, so the error is one of its pieces.
      const error = asText(piece.error);
      if (error) throw this.api.failure(typeof piece.status === 'number' ? piece.status : 500, error, piece);
      answer.add(piece);
    }
    return answer.result();
  }
  private show(model: string, auth: RequestAuth): Promise<JsonObject> {
    return this.api.json('/show', { ...auth, body: { model } });
  }
}

export const ollama: LocalProvider = {
  ...common,
  id: 'ollama',
  assistant: 'Ollama',
  company: 'Ollama',
  checked: '2026-12-23',
  local: { port: 11434, page, models: 'https://ollama.com/search?c=tools' },
  connect: ({ fetchImpl } = {}) => new OllamaClient(fetchImpl)
};
