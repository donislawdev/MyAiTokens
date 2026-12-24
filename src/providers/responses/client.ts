// Talks to a Responses API, whichever provider offers it.
import type { ContentBlock, MessageResult, ModelInfo, Native, StopReason, ToolUseBlock, Usage, WebSearchResult } from '../../types.ts';
import { asCount, asObject, asObjects, asText, isObject, isText, type JsonObject } from '../../values.ts';
import type { BatchClient, FetchLike, ModelRequest, ProviderClient, RequestAuth, StreamHandlers, TokenCount } from '../contract.ts';
import { ProviderError, type ErrorKind } from '../errors.ts';
import { estimateTokens } from '../estimate.ts';
import { ApiClient } from '../http.ts';
import type { Dialect } from './dialect.ts';
import { countBody, responsesBody } from './request.ts';
import { addCited, citations, readArguments } from '../answer-parts.ts';

// Here the cached and the newly saved tokens are part of the input. In the app's words they are not.
function readUsage(raw: JsonObject, searches: number): Usage {
  const input = asObject(raw.input_tokens_details);
  const read = asCount(input.cached_tokens);
  const written = asCount(input.cache_write_tokens);
  const long = asCount(asObject(input.cache_write_tokens_details).ttl_12h_tokens);
  const thought = asCount(asObject(raw.output_tokens_details).reasoning_tokens);
  return {
    input_tokens: Math.max(0, asCount(raw.input_tokens) - read - written),
    output_tokens: asCount(raw.output_tokens),
    ...(read ? { cache_read_input_tokens: read } : {}),
    ...(written ? { cache_creation_input_tokens: written } : {}),
    ...(long ? { cache_creation: { ephemeral_1h_input_tokens: long } } : {}),
    ...(thought ? { output_tokens_details: { thinking_tokens: thought } } : {}),
    ...(searches ? { server_tool_use: { web_search_requests: searches } } : {})
  };
}

// Reasoning comes as a summary, or in full from an API that does not hide it.
function reasoningText(item: JsonObject): string {
  const summary = asObjects(item.summary);
  const pieces = summary.length ? summary : asObjects(item.content);
  return pieces.map(piece => asText(piece.text)).join('\n\n');
}
const isPage = (item: JsonObject) => ['open_page', 'find_in_page'].includes(asText(asObject(item.action).type));

// What a search found. Titles often come only with the citations.
function found(item: JsonObject, cited: WebSearchResult[]): WebSearchResult[] {
  const action = asObject(item.action);
  const listed = [...asObjects(action.sources), ...(isObject(item.page) ? [item.page] : isText(action.url) ? [action] : [])];
  return listed.flatMap(({ url, title }) => {
    const name = asText(title) || cited.find(item => item.url === url && item.title)?.title;
    return isText(url) ? [{ type: 'web_search_result', url, ...(name ? { title: name } : {}) }] : [];
  });
}

const failures: Record<string, ErrorKind> = {
  rate_limit_exceeded: 'rate',
  slow_down: 'rate',
  context_length_exceeded: 'too-long',
  invalid_api_key: 'key'
};
// An answer that the provider's rules stopped, not a fault. Asking again changes nothing.
const isPolicy = (code: string) => /policy|^invalid_prompt$|content_filter/.test(code);

// The text of one kind of part of a message.
const partsOf = (item: JsonObject, type: string, field: string) =>
  asObjects(item.content)
    .map(part => (part.type === type ? asText(part[field]) : ''))
    .join('');
// A call of a tool, or null when it is cut off or cannot be read.
function readCall(item: JsonObject, native: Native): ToolUseBlock | null {
  const name = asText(item.name);
  const input = item.status === 'incomplete' ? null : readArguments(asText(item.arguments));
  return input && name && isText(item.call_id) ? { type: 'tool_use', id: item.call_id, name, input, native } : null;
}
function searchInput(item: JsonObject) {
  const { query, url, queries } = asObject(item.action);
  if (isText(url)) return { url };
  return { query: asText(query) || (Array.isArray(queries) ? queries.filter(isText).join('; ') : '') };
}

// Puts an answer together from the events of its stream.
class Answer {
  private readonly handlers: StreamHandlers;
  private readonly dialect: Dialect;
  // Finished parts of the answer by their place, and the names of the tools that are being called.
  private readonly done = new Map<number, JsonObject>();
  private readonly names = new Map<number, string>();
  private paragraph = '';
  private end: JsonObject | null = null;
  private items: JsonObject[] = [];
  private usage: Usage = {};
  constructor(handlers: StreamHandlers, dialect: Dialect) {
    this.handlers = handlers;
    this.dialect = dialect;
  }

  private error(code: string, message: string): ProviderError {
    return new ProviderError(`${this.dialect.api.company}: ${message || 'the answer broke off.'}`, {
      kind: failures[code] ?? 'overloaded'
    });
  }
  add(event: JsonObject) {
    const at = Number(event.output_index);
    const delta = asText(event.delta);
    switch (event.type) {
      case 'error':
        throw this.error(
          asText(event.code) || asText(asObject(event.error).code),
          asText(event.message) || asText(asObject(event.error).message)
        );
      case 'response.output_item.added':
        return this.begin(at, asObject(event.item));
      case 'response.output_item.done':
        if (isObject(event.item)) this.done.set(at, event.item);
        return;
      case 'response.output_text.delta':
        if (delta) this.handlers.text?.(delta);
        return;
      case 'response.reasoning_summary_text.delta':
        return this.reason(`${at}:${event.summary_index}`, delta);
      case 'response.reasoning_text.delta':
        return this.reason(`${at}:${event.content_index}`, delta);
      case 'response.function_call_arguments.delta':
        return this.handlers.toolCall?.(this.names.get(at) ?? '', delta.length);
      case 'response.completed':
      case 'response.incomplete':
      case 'response.failed':
        return this.finish(asObject(event.response));
    }
  }
  private begin(at: number, item: JsonObject) {
    if (item.type === 'reasoning') this.handlers.thinking?.('');
    if (item.type === 'function_call') {
      this.names.set(at, asText(item.name));
      this.handlers.toolCall?.(asText(item.name), 0);
    }
    if (item.type === 'web_search_call') this.handlers.webTool?.(isPage(item) ? 'page' : 'search');
  }
  // One piece of reasoning can have several paragraphs, which arrive as parts of their own.
  private reason(paragraph: string, delta: string) {
    if (!delta) return;
    const next = this.paragraph !== paragraph && this.paragraph.split(':')[0] === paragraph.split(':')[0];
    this.paragraph = paragraph;
    this.handlers.thinking?.(next ? `\n\n${delta}` : delta);
  }
  // The last event repeats the whole answer. Its parts count as they are there. The ones from before are for an API that leaves them out.
  private finish(response: JsonObject) {
    const output = asObjects(response.output);
    this.end = response;
    this.items = output.length ? output : [...this.done].sort(([a], [b]) => a - b).map(([, item]) => item);
    if (isObject(response.usage)) {
      this.usage = readUsage(response.usage, this.items.filter(item => item.type === 'web_search_call' && !isPage(item)).length);
    }
    this.handlers.usage?.(this.usage);
  }

  private content(discarded: string[]): ContentBlock[] {
    const {
      items,
      dialect: { id: provider }
    } = this;
    const cited = citations(items);
    const searches = items.filter(item => item.type === 'web_search_call');
    const results = new Map(searches.map(item => [item, found(item, cited)]));
    addCited([...results.values()], cited);
    return items.flatMap((item, index): ContentBlock[] => {
      const native: Native = { provider, item };
      if (item.type === 'reasoning') return [{ type: 'thinking', thinking: reasoningText(item), native }];
      if (item.type === 'message') {
        const text = partsOf(item, 'output_text', 'text');
        return text ? [{ type: 'text', text, native }] : [];
      }
      if (item.type === 'function_call') {
        const call = readCall(item, native);
        if (!call) discarded.push(asText(item.name) || 'tool');
        return call ? [call] : [];
      }
      if (item.type !== 'web_search_call') return [];
      const id = asText(item.id) || `${asText(this.end?.id) || 'search'}-${index}`;
      return [
        { type: 'server_tool_use', id, name: isPage(item) ? 'web_fetch' : 'web_search', input: searchInput(item), native },
        { type: 'web_search_tool_result', tool_use_id: id, content: results.get(item) ?? [] }
      ];
    });
  }
  private refused(explanation: string): MessageResult {
    return { content: [], usage: this.usage, stop_reason: 'refusal', refusal: explanation ? { explanation } : {}, ...this.charged() };
  }
  private charged(): Pick<MessageResult, 'cost'> {
    const cost = this.dialect.cost?.(asObject(this.end?.usage));
    return cost === undefined ? {} : { cost };
  }

  result(): MessageResult {
    const { end, items, usage } = this;
    const { company } = this.dialect.api;
    if (!end) throw new ProviderError(`The connection to ${company} broke off before the answer was complete.`, { kind: 'network' });
    const error = asObject(end.error);
    const reason = asText(asObject(end.incomplete_details).reason);
    if (end.status === 'failed') {
      if (isPolicy(asText(error.code))) return this.refused(asText(error.message));
      throw this.error(asText(error.code), asText(error.message));
    }
    if (reason === 'content_filter') return this.refused(`${company} stopped the answer because of its content rules.`);
    const refusal = items.map(item => partsOf(item, 'refusal', 'refusal')).join('');
    if (refusal) return this.refused(refusal);
    const discarded: string[] = [];
    const content = this.content(discarded);
    const finished: StopReason = discarded.length || content.some(block => block.type === 'tool_use') ? 'tool_use' : 'end_turn';
    const stop_reason = end.status === 'completed' ? finished : reason === 'max_output_tokens' ? 'max_tokens' : null;
    return { content, usage, stop_reason, ...(discarded.length ? { discarded } : {}), ...this.charged() };
  }
}
// An answer that comes in one piece.
export function readResponse(response: JsonObject, dialect: Dialect): MessageResult {
  const answer = new Answer({}, dialect);
  answer.add({ type: 'response.completed', response });
  return answer.result();
}

export class ResponsesClient implements ProviderClient {
  readonly batches?: BatchClient;
  private readonly api: ApiClient;
  private readonly dialect: Dialect;
  constructor(dialect: Dialect, fetchImpl?: FetchLike) {
    this.dialect = dialect;
    this.api = new ApiClient(dialect.api, fetchImpl);
    this.batches = dialect.batches?.(this.api);
  }

  async models(auth: RequestAuth): Promise<ModelInfo[]> {
    return this.dialect.models(await this.api.json('/models', auth));
  }
  async count(request: ModelRequest, auth: RequestAuth): Promise<TokenCount> {
    const { dialect } = this;
    const body = countBody(request, dialect);
    if (!dialect.countPath) return { tokens: estimateTokens(body), estimated: true };
    return { tokens: Number((await this.api.json(dialect.countPath, { ...auth, body })).input_tokens) };
  }
  async message(request: ModelRequest, auth: RequestAuth, handlers: StreamHandlers): Promise<MessageResult> {
    const answer = new Answer(handlers, this.dialect);
    for await (const event of this.api.stream('/responses', { ...auth, body: responsesBody(request, this.dialect) })) answer.add(event);
    return answer.result();
  }
}
