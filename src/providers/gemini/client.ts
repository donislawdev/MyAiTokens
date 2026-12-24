// Talks to the Interactions API of Google.
import type { ContentBlock, MessageResult, ModelInfo, Native, Usage, WebSearchResult } from '../../types.ts';
import { asCount, asObject, asObjects, asText, isObject, isText, type JsonObject } from '../../values.ts';
import { addCited, citations, readArguments } from '../answer-parts.ts';
import type { BatchClient, FetchLike, ModelRequest, ProviderClient, RequestAuth, StreamHandlers, TokenCount } from '../contract.ts';
import { ProviderError, type ErrorKind } from '../errors.ts';
import { estimateTokens } from '../estimate.ts';
import { ApiClient, explainStatus, type ApiDescription } from '../http.ts';
import { GeminiBatches } from './batches.ts';
import { isBlocked } from './blocked.ts';
import { fromList, isGemini4 } from './models.ts';
import { interactionBody } from './request.ts';

const company = 'Google';
const api: ApiDescription = {
  company,
  account: 'https://aistudio.google.com',
  base: 'https://generativelanguage.googleapis.com/v1beta',
  endpoints: [
    { method: 'GET', path: '/models', query: ['pageSize'] },
    { method: 'POST', path: '/interactions' },
    { method: 'POST', path: /^\/models\/gemini-[\w.-]{1,100}:batchGenerateContent$/ },
    { method: 'GET', path: /^\/batches\/[\w-]{1,100}$/ }
  ],
  headers: ({ key }) => ({ 'x-goog-api-key': key }),
  explain(status, detail) {
    // A wrong key, a project without billing, and a conversation that is too long can all be answered like a mistake in the request.
    if (/api key/i.test(detail)) return { kind: 'key' };
    if (/billing|prepay/i.test(detail)) return { kind: 'credit' };
    if (/token count.{0,40}exceeds/i.test(detail)) return { kind: 'too-long' };
    return explainStatus(status, detail);
  }
};

const failures: Record<string, ErrorKind> = {
  rate_limit_exceeded: 'rate',
  too_many_requests: 'rate',
  quota_exceeded: 'rate',
  payment_required: 'credit',
  authentication: 'key',
  permission_denied: 'key',
  invalid_request: 'request',
  failed_precondition: 'request'
};

// A request from this size on is saved for the next one, unless that is turned off.
const smallestSaved = 4096;
// Google does not say how much it saved, so everything it had to read is taken as saved. That rather says too much: saving costs more.
function readUsage(raw: JsonObject, searches: number, saves: boolean): Usage {
  const read = asCount(raw.total_cached_tokens);
  const fresh = Math.max(0, asCount(raw.total_input_tokens) - read);
  const written = saves && read + fresh >= smallestSaved ? fresh : 0;
  // Pages and search results the model read on the way are counted on their own, and so is the reasoning.
  const pages = asCount(raw.total_tool_use_tokens);
  const thought = asCount(raw.total_thought_tokens);
  const counted = Math.max(
    searches,
    ...asObjects(raw.grounding_tool_count).map(({ type, count }) => (type === 'google_search' ? asCount(count) : 0))
  );
  return {
    input_tokens: fresh - written + pages,
    output_tokens: asCount(raw.total_output_tokens) + thought,
    ...(read ? { cache_read_input_tokens: read } : {}),
    ...(written ? { cache_creation_input_tokens: written } : {}),
    ...(thought ? { output_tokens_details: { thinking_tokens: thought } } : {}),
    ...(counted ? { server_tool_use: { web_search_requests: counted } } : {})
  };
}
const queries = (step: JsonObject): string[] => {
  const { queries } = asObject(step.arguments);
  return Array.isArray(queries) ? queries.filter(isText) : [];
};

// Puts the steps of an answer together from the events of its stream.
class Answer {
  private readonly handlers: StreamHandlers;
  private readonly saves: boolean;
  private readonly steps = new Map<number, JsonObject>();
  // The arguments of the tool calls, which arrive as pieces of JSON.
  private readonly written = new Map<number, string>();
  private readonly closed = new Set<number>();
  private end: JsonObject | null = null;
  // Why Google's rules stopped the answer, if they did.
  private stopped: string | null = null;
  private usage: Usage = {};
  constructor(handlers: StreamHandlers, saves: boolean) {
    this.handlers = handlers;
    this.saves = saves;
  }

  add(event: JsonObject) {
    const index = Number(event.index);
    switch (event.event_type) {
      case 'step.start':
        if (isObject(event.step)) this.begin(index, structuredClone(event.step));
        return;
      case 'step.delta': {
        const step = this.steps.get(index);
        if (step) this.extend(index, step, asObject(event.delta));
        return;
      }
      case 'step.stop':
        this.closed.add(index);
        return;
      case 'interaction.completed':
        return this.finish(asObject(event.interaction));
      case 'error':
        return this.fail(asObject(event.error));
    }
  }
  private fail({ code, message }: JsonObject) {
    if (isBlocked(code)) {
      this.stopped = asText(message);
      return;
    }
    throw new ProviderError(`${company}: ${asText(message) || 'the answer broke off.'}`, { kind: failures[asText(code)] ?? 'overloaded' });
  }
  private begin(index: number, step: JsonObject) {
    this.steps.set(index, step);
    if (step.type === 'thought') {
      this.handlers.thinking?.(
        asObjects(step.summary)
          .map(part => asText(part.text))
          .join('')
      );
    }
    if (step.type === 'function_call') this.handlers.toolCall?.(asText(step.name), 0);
    if (step.type === 'google_search_call') this.handlers.webTool?.('search');
    if (step.type === 'url_context_call') this.handlers.webTool?.('page');
  }
  private extend(index: number, step: JsonObject, { type, ...delta }: JsonObject) {
    switch (type) {
      case 'text': {
        const text = asText(delta.text);
        append(step, 'content', { type: 'text', text });
        if (text) this.handlers.text?.(text);
        return;
      }
      case 'text_annotation_delta': {
        const part = lastText(step, 'content') ?? append(step, 'content', { type: 'text', text: '' });
        part.annotations = [...asObjects(part.annotations), ...asObjects(delta.annotations)];
        return;
      }
      case 'thought_summary': {
        const part = asObject(delta.content);
        const text = asText(part.text);
        append(step, 'summary', part);
        if (text) this.handlers.thinking?.(text);
        return;
      }
      case 'arguments_delta': {
        const piece = asText(delta.arguments);
        this.written.set(index, (this.written.get(index) ?? '') + piece);
        return this.handlers.toolCall?.(asText(step.name), piece.length);
      }
      // A signature, the words of a search, or what it found: the missing fields of the step.
      default:
        Object.assign(step, delta);
    }
  }
  private finish(interaction: JsonObject) {
    this.end = interaction;
    asObjects(interaction.steps).forEach((step, index) => {
      this.steps.set(index, step);
      this.written.delete(index);
      this.closed.add(index);
    });
    const searches = this.list()
      .filter(({ type }) => type === 'google_search_call')
      .reduce((sum, step) => sum + Math.max(1, queries(step).length), 0);
    if (isObject(interaction.usage)) this.usage = readUsage(interaction.usage, searches, this.saves);
    this.handlers.usage?.(this.usage);
  }
  private list(): JsonObject[] {
    return [...this.steps].sort(([a], [b]) => a - b).map(([, step]) => step);
  }

  private content(discarded: string[]): ContentBlock[] {
    for (const [index, step] of this.steps) {
      if (step.type !== 'function_call') continue;
      const text = this.written.get(index);
      const input = !this.closed.has(index) ? null : text === undefined ? asObject(step.arguments) : readArguments(text);
      if (input && isText(step.id) && isText(step.name)) step.arguments = input;
      else {
        discarded.push(asText(step.name) || 'tool');
        this.steps.delete(index);
      }
    }
    const steps = this.list();
    const cited = citations(steps);
    const found = new Map(steps.filter(({ type }) => type === 'google_search_result').map(step => [step, [] as WebSearchResult[]]));
    addCited([...found.values()], cited);
    return steps.flatMap((step): ContentBlock[] => {
      const native: Native = { provider: 'gemini', item: step };
      switch (step.type) {
        case 'thought':
          return [
            {
              type: 'thinking',
              thinking: asObjects(step.summary)
                .map(part => asText(part.text))
                .join(''),
              native
            }
          ];
        case 'model_output': {
          const text = asObjects(step.content)
            .map(part => asText(part.text))
            .join('');
          return text ? [{ type: 'text', text, native }] : [];
        }
        case 'function_call':
          return [{ type: 'tool_use', id: asText(step.id), name: asText(step.name), input: asObject(step.arguments), native }];
        case 'google_search_call':
          return [{ type: 'server_tool_use', id: asText(step.id), name: 'web_search', input: { query: queries(step).join('; ') }, native }];
        case 'google_search_result':
          return [{ type: 'web_search_tool_result', tool_use_id: asText(step.call_id), content: found.get(step) ?? [], native }];
        case 'url_context_call': {
          const { urls } = asObject(step.arguments);
          return [
            {
              type: 'server_tool_use',
              id: asText(step.id),
              name: 'web_fetch',
              input: { url: Array.isArray(urls) ? urls.filter(isText).join(' ') : '' },
              native
            }
          ];
        }
        case 'url_context_result':
          return [
            {
              type: 'web_search_tool_result',
              tool_use_id: asText(step.call_id),
              content: asObjects(step.result).flatMap(({ url }) => (isText(url) ? [{ type: 'web_search_result', url }] : [])),
              native
            }
          ];
        default:
          return [];
      }
    });
  }
  result(): MessageResult {
    const { end, usage } = this;
    if (this.stopped !== null) {
      return { content: [], usage, stop_reason: 'refusal', refusal: this.stopped ? { explanation: this.stopped } : {} };
    }
    if (!end) throw new ProviderError(`The connection to ${company} broke off before the answer was complete.`, { kind: 'network' });
    if (end.status === 'failed' || end.status === 'cancelled') {
      this.fail(asObjects(end.errors)[0] ?? {});
      return this.result();
    }
    const discarded: string[] = [];
    const content = this.content(discarded);
    const calls = discarded.length > 0 || content.some(block => block.type === 'tool_use');
    return {
      content,
      usage,
      stop_reason: end.status === 'incomplete' ? 'max_tokens' : calls ? 'tool_use' : 'end_turn',
      ...(discarded.length ? { discarded } : {})
    };
  }
}
// Text comes in pieces that belong together, as long as nothing else stands between them.
function lastText(step: JsonObject, list: 'content' | 'summary'): JsonObject | undefined {
  const part = asObjects(step[list]).at(-1);
  return part?.type === 'text' ? part : undefined;
}
function append(step: JsonObject, list: 'content' | 'summary', part: JsonObject): JsonObject {
  const last = part.type === 'text' ? lastText(step, list) : undefined;
  if (last) {
    last.text = asText(last.text) + asText(part.text);
    return last;
  }
  step[list] = [...asObjects(step[list]), part];
  return part;
}

export class GeminiClient implements ProviderClient {
  readonly batches: BatchClient;
  private readonly api: ApiClient;
  constructor(fetchImpl?: FetchLike) {
    this.api = new ApiClient(api, fetchImpl);
    this.batches = new GeminiBatches(this.api);
  }

  async models(auth: RequestAuth): Promise<ModelInfo[]> {
    return fromList(await this.api.json('/models?pageSize=1000', auth));
  }
  // Google counts only requests in the form of its older API, so the tokens are estimated.
  async count(request: ModelRequest): Promise<TokenCount> {
    const { model: _model, generation_config: _config, ...read } = interactionBody(request);
    return { tokens: estimateTokens(read), estimated: true };
  }
  async message(request: ModelRequest, auth: RequestAuth, handlers: StreamHandlers): Promise<MessageResult> {
    const answer = new Answer(handlers, (request.cache ?? 'off') !== 'off' && isGemini4(request.model));
    for await (const event of this.api.stream('/interactions', { ...auth, body: interactionBody(request) })) answer.add(event);
    return answer.result();
  }
}
