// Talks to the Claude API.
import type { ContentBlock, MessageResult, ModelInfo, Refusal, StopReason, Usage } from '../../types.ts';
import { asCount, asObject, asObjects, asText, isObject, isText } from '../../values.ts';
import type {
  BatchAnswer,
  BatchClient,
  FetchLike,
  ModelRequest,
  ProviderClient,
  RequestAuth,
  StreamHandlers,
  TokenCount
} from '../contract.ts';
import { ProviderError } from '../errors.ts';
import { ApiClient, explainStatus, fileTime, type ApiDescription } from '../http.ts';
import { fromList, type ListedModel } from './models.ts';
import { betasFor, countBody, messageBody, type MessageBody } from './request.ts';

export const API_VERSION = '2026-10-21';

const api: ApiDescription = {
  company: 'Anthropic',
  account: 'https://platform.claude.com',
  base: 'https://api.anthropic.com/v1',
  endpoints: [
    { method: 'GET', path: '/models', query: ['limit', 'after_id'] },
    { method: 'POST', path: '/messages' },
    { method: 'POST', path: '/messages/count_tokens' },
    { method: 'POST', path: '/messages/batches' },
    { method: 'GET', path: /^\/messages\/batches\/\w{1,100}(\/results)?$/ }
  ],
  headers({ key, workspace }, body) {
    const betas = isObject(body) ? betasFor(body as Partial<MessageBody>) : [];
    return {
      'x-api-key': key,
      'anthropic-version': API_VERSION,
      ...(workspace ? { 'anthropic-workspace-id': workspace } : {}),
      ...(betas.length ? { 'anthropic-beta': betas.join(',') } : {})
    };
  },
  explain(status, detail) {
    const known = explainStatus(status, detail);
    if (known.kind !== 'request') return known;
    if (/bound to a different conversation/i.test(detail) || (/signature/i.test(detail) && /thinking/i.test(detail))) {
      return { kind: 'reasoning' };
    }
    if (/context_management|context-management|clear_tool_uses/i.test(detail)) return { kind: 'option', option: 'trimToolResults' };
    if (/binding|anthropic-beta/i.test(detail)) return { kind: 'option', option: 'dropStaleReasoning' };
    return { kind: 'request' };
  }
};

const stopReasons: Record<string, StopReason> = {
  end_turn: 'end_turn',
  stop_sequence: 'end_turn',
  tool_use: 'tool_use',
  max_tokens: 'max_tokens',
  pause_turn: 'pause_turn',
  refusal: 'refusal',
  model_context_window_exceeded: 'context_full',
  schema_enforcement_failed: 'invalid'
};
// How an answer ended, and what follows from it. A refusal reports its tokens whether or not they are billed, so that has to be worked
// out: a refusal before any output is free in these categories, and in a category without a name.
const freeCategories = new Set<unknown>([undefined, null, 'cyber', 'cryptanalysis', 'general_harms']);
interface Ending {
  stop_reason?: unknown;
  stop_details?: unknown;
}
function ending(
  { stop_reason, stop_details }: Ending,
  content: ContentBlock[],
  usage: Usage
): Pick<MessageResult, 'stop_reason' | 'refusal' | 'cost'> {
  const reason = typeof stop_reason === 'string' && Object.hasOwn(stopReasons, stop_reason) ? stopReasons[stop_reason] : null;
  if (reason !== 'refusal') return { stop_reason: reason };
  const { category, explanation } = isObject(stop_details) ? stop_details : {};
  const refusal: Refusal = {
    ...(typeof explanation === 'string' && explanation ? { explanation } : {}),
    ...(category === 'reasoning_extraction' ? { rephrase: true } : {})
  };
  const free = !content.length && !usage.output_tokens && freeCategories.has(category);
  return { stop_reason: reason, refusal, ...(free ? { cost: 0 } : {}) };
}

// Puts an answer together from the events of its stream.
class Answer {
  // Partial until the end, so nothing about a block can be relied on before `result`.
  private readonly blocks: any[] = [];
  private readonly inputs = new Map<number, string>();
  private usage: Usage = {};
  private end: Ending = {};
  private complete = false;
  private readonly handlers: StreamHandlers;
  constructor(handlers: StreamHandlers) {
    this.handlers = handlers;
  }

  add(event: any) {
    if (event.type === 'error') {
      throw new ProviderError(`Anthropic: ${event.error?.message || 'the answer broke off.'}`, {
        kind: event.error?.type === 'overloaded_error' ? 'overloaded' : 'network'
      });
    }
    if (event.type === 'message_start') this.usage = { ...event.message?.usage };
    if (event.type === 'content_block_start' && isObject(event.content_block)) this.begin(event.index, event.content_block);
    if (event.type === 'content_block_delta' && this.blocks[event.index]) this.extend(event.index, event.delta ?? {});
    if (event.type === 'message_delta') {
      this.usage = { ...this.usage, ...event.usage };
      this.end = { ...this.end, ...event.delta };
    }
    if (event.type === 'message_stop') this.complete = true;
    this.handlers.usage?.(this.usage);
  }
  private begin(index: number, block: any) {
    this.blocks[index] = { ...block };
    if (block.type === 'thinking') this.handlers.thinking?.('');
    if (block.type === 'tool_use') {
      this.inputs.set(index, '');
      this.handlers.toolCall?.(block.name, 0);
    }
    if (block.type === 'server_tool_use') {
      this.inputs.set(index, '');
      this.handlers.webTool?.(block.name === 'web_fetch' ? 'page' : 'search');
    }
  }
  private extend(index: number, delta: any) {
    const block = this.blocks[index];
    if (delta.type === 'text_delta') {
      block.text = (block.text || '') + delta.text;
      this.handlers.text?.(delta.text);
    }
    if (delta.type === 'thinking_delta') {
      // The estimate also comes for hidden reasoning, which has no text to add to.
      if (Number.isFinite(delta.estimated_tokens)) this.handlers.thinkingTokens?.(delta.estimated_tokens);
      if (block.type === 'thinking' && delta.thinking) {
        block.thinking = (block.thinking || '') + delta.thinking;
        this.handlers.thinking?.(delta.thinking);
      }
    }
    if (delta.type === 'signature_delta') block.signature = (block.signature || '') + delta.signature;
    if (delta.type === 'input_json_delta') {
      this.inputs.set(index, (this.inputs.get(index) || '') + delta.partial_json);
      this.handlers.toolCall?.(block.name, delta.partial_json.length);
    }
  }
  result(): MessageResult {
    if (!this.complete) {
      throw new ProviderError('The connection to Anthropic broke off before the answer was complete.', { kind: 'network' });
    }
    // A tool call that was cut off (usually by the output limit) cannot be run. The request itself finished and was billed, so
    // everything else is kept. Only the incomplete call is left out, and its name is reported.
    const discarded: string[] = [];
    for (const [index, text] of this.inputs) {
      if (!text) continue;
      const block = this.blocks[index];
      try {
        block.input = JSON.parse(text);
      } catch {
        block.input = null;
      }
      if (!isObject(block.input)) {
        discarded.push(block.name || block.type);
        this.blocks[index] = undefined;
      }
    }
    const content = this.blocks.filter(Boolean) as ContentBlock[];
    return { content, usage: this.usage, ...ending(this.end, content, this.usage), ...(discarded.length ? { discarded } : {}) };
  }
}

export class AnthropicClient implements ProviderClient {
  readonly api: ApiClient;
  readonly batches: BatchClient;
  constructor(fetchImpl?: FetchLike) {
    this.api = new ApiClient(api, fetchImpl);
    this.batches = new AnthropicBatches(this.api);
  }

  async models(auth: RequestAuth): Promise<ModelInfo[]> {
    const found: ModelInfo[] = [];
    for (let page = 0, after = ''; page < 10; page++) {
      const { data, has_more, last_id } = await this.api.json(
        `/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ''}`,
        auth
      );
      const listed = Array.isArray(data) ? (data as ListedModel[]) : [];
      found.push(...listed.filter(model => model.lifecycle !== 'retired').map(fromList));
      if (!has_more || typeof last_id !== 'string') break;
      after = last_id;
    }
    return found;
  }
  async count(request: ModelRequest, auth: RequestAuth): Promise<TokenCount> {
    return { tokens: Number((await this.api.json('/messages/count_tokens', { ...auth, body: countBody(request) })).input_tokens) };
  }
  async message(request: ModelRequest, auth: RequestAuth, handlers: StreamHandlers): Promise<MessageResult> {
    const answer = new Answer(handlers);
    for await (const event of this.api.stream('/messages', { ...auth, body: { ...messageBody(request), stream: true } })) answer.add(event);
    return answer.result();
  }
}

// Message Batches: answered within a day (usually much sooner) at half the price. Nothing here streams.
class AnthropicBatches implements BatchClient {
  private readonly api: ApiClient;
  constructor(client: ApiClient) {
    this.api = client;
  }
  async create(requests: Parameters<BatchClient['create']>[0], auth: RequestAuth) {
    const body = { requests: requests.map(item => ({ custom_id: item.id, params: messageBody(item.request) })) };
    const { id } = await this.api.json('/messages/batches', { ...auth, body }, fileTime);
    if (typeof id !== 'string' || !id) {
      throw new ProviderError('Anthropic did not say under which name the batch was saved.', { kind: 'network' });
    }
    return id;
  }
  async status(id: string, auth: RequestAuth) {
    const { processing_status, request_counts } = await this.api.json(`/messages/batches/${encodeURIComponent(id)}`, auth);
    return {
      ended: processing_status === 'ended',
      ...(isObject(request_counts) ? { counts: request_counts as Record<string, number> } : {})
    };
  }
  async results(id: string, auth: RequestAuth): Promise<BatchAnswer[]> {
    const lines = await this.api.lines(`/messages/batches/${encodeURIComponent(id)}/results`, auth);
    return lines.map(({ custom_id: id, result }) => {
      const { type, message, error } = asObject(result);
      if (!isText(id)) throw this.api.unreadable();
      if (type !== 'succeeded') {
        const { error: inner, message: outer } = asObject(error);
        return { id, failure: asText(asObject(inner).message) || asText(outer) || asText(type) || 'Anthropic gave no answer' };
      }
      const whole = asObject(message);
      const usage: Usage = asObject(whole.usage);
      const { input_tokens = 0, output_tokens = 0 } = usage;
      // Without the tokens nobody knows what the answer cost.
      if (asCount(input_tokens) !== input_tokens || asCount(output_tokens) !== output_tokens) throw this.api.unreadable();
      const content = asObjects(whole.content) as unknown as ContentBlock[];
      return { id, result: { content, usage, ...ending(whole, content, usage) } };
    });
  }
}
