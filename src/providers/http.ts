// Talking to an API, the same way for every provider: only the listed addresses, no redirects, a time limit, readable errors,
// and answers that arrive as a stream of events.
import { isObject, isText, type JsonObject } from '../values.ts';
import type { FetchLike, RequestAuth, RequestOption } from './contract.ts';
import { ProviderError, type ErrorKind } from './errors.ts';

interface Endpoint {
  method: 'GET' | 'POST';
  path: string | RegExp;
  query?: string[];
}
export interface ApiDescription {
  // The company, and the page where the user manages the account, for messages.
  company: string;
  account: string;
  base: string;
  // The only requests this app ever sends there. Everything else an API offers (uploading files, feedback) stays out of reach.
  endpoints: Endpoint[];
  headers(auth: RequestAuth, body: unknown): Record<string, string>;
  // What an error answer means. `detail` is the provider's own sentence.
  explain(status: number, detail: string, payload: unknown): { kind: ErrorKind; option?: RequestOption };
}
interface Outgoing extends RequestAuth {
  body?: unknown;
}

// What the user can do about an error, said after the provider's own words.
const advice: Partial<Record<ErrorKind, (api: ApiDescription) => string>> = {
  key: ({ account }) => `Check your API key at ${account}.`,
  credit: ({ account }) => `Nothing was charged. Add credit to your account at ${account}, then try again.`,
  rate: () => 'Wait a minute, then try again.',
  overloaded: ({ company }) => `This is a problem at ${company}, not on your computer. Try again in a few minutes.`,
  'too-long': () => 'Press Compact to summarize the older messages, or continue in a new conversation.'
};

const limits = { read: 30000, send: 180000, stream: 15 * 60000 };
const maxEvent = 8e6;

// Yields the JSON object of every event. A connection can cut the stream anywhere, also inside a character or a line ending.
export async function* parseSSE(body: AsyncIterable<Uint8Array>): AsyncGenerator<any> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true }).replaceAll('\r', '');
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const packet = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = packet
        .split('\n')
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart())
        .join('\n');
      if (!data || data === '[DONE]') continue;
      let event: unknown;
      try {
        event = JSON.parse(data);
      } catch (cause) {
        throw new ProviderError('The answer contained an event that could not be read.', { kind: 'network', cause });
      }
      if (isObject(event)) yield event;
    }
    if (buffer.length > maxEvent) throw new ProviderError('The answer contained an event that is too large.', { kind: 'network' });
  }
}

const detailOf = (payload: unknown): string | undefined => {
  const error = isObject(payload) ? payload.error : undefined;
  const detail = isObject(error) ? error.message : error;
  return isText(detail) && detail ? detail : undefined;
};
// What an error means wherever a provider has no words of its own for it.
export function explainStatus(status: number, detail: string): { kind: ErrorKind } {
  if (
    status === 402 ||
    /credit balance|insufficient (quota|balance)|(spend|spending|usage) limit|(out of|used all).{0,20}credits/i.test(detail)
  ) {
    return { kind: 'credit' };
  }
  if (status === 401 || status === 403) return { kind: 'key' };
  if (status === 429) return { kind: 'rate' };
  if (status >= 500) return { kind: 'overloaded' };
  return {
    kind:
      status === 413 || /prompt is too long|exceeds?.{0,40}context|maximum (context|prompt) length/i.test(detail) ? 'too-long' : 'request'
  };
}

export class ApiClient {
  private readonly api: ApiDescription;
  private readonly fetch: FetchLike;
  constructor(api: ApiDescription, fetchImpl: FetchLike = fetch) {
    this.api = api;
    this.fetch = fetchImpl;
  }

  private address(path: string, method: Endpoint['method']): string {
    const { base, endpoints, company } = this.api;
    const root = new URL(`${base}/`);
    const url = path.startsWith('/') ? new URL(`${base}${path}`) : null;
    const inside =
      url?.origin === root.origin && !url.hash && !url.username && !url.password && url.pathname.startsWith(root.pathname)
        ? url.pathname.slice(root.pathname.length - 1)
        : null;
    const endpoint =
      inside &&
      endpoints.find(item => item.method === method && (typeof item.path === 'string' ? item.path === inside : item.path.test(inside)));
    if (!url || !endpoint || [...url.searchParams.keys()].some(key => !endpoint.query?.includes(key))) {
      throw new Error(
        `This request to ${company} is blocked by the app privacy policy. Only models, messages, and token counting are allowed.`
      );
    }
    return url.href;
  }
  // A request that was stopped by the user keeps its own reason. Everything else means the connection failed.
  private broken(cause: unknown, message: string, signal?: AbortSignal): unknown {
    if (signal?.aborted || cause instanceof ProviderError) return cause;
    const slow = cause instanceof Error && cause.name === 'TimeoutError';
    return new ProviderError(slow ? `${this.api.company} did not answer in time. Try again.` : message, { kind: 'network', cause });
  }

  // No header or field asks for anything about training: that is decided by the user's account, not by a request.
  async request(path: string, { body, signal, ...auth }: Outgoing, limit = body ? limits.send : limits.read): Promise<Response> {
    const { company, headers, explain } = this.api;
    const method = body ? 'POST' : 'GET';
    const url = this.address(path, method);
    const timeout = AbortSignal.timeout(limit);
    let response: Response;
    try {
      response = await this.fetch(url, {
        method,
        redirect: 'error',
        headers: { 'content-type': 'application/json', ...headers(auth, body) },
        body: body ? JSON.stringify(body) : undefined,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      });
    } catch (error) {
      throw this.broken(error, `Could not reach ${company}. Check the internet connection and try again.`, signal);
    }
    if (response.ok) return response;
    const payload: unknown = await response.json().catch(() => null);
    const detail = detailOf(payload) ?? `HTTP ${response.status}`;
    const meaning = explain(response.status, detail, payload);
    const help = advice[meaning.kind]?.(this.api);
    throw new ProviderError(`${company}: ${detail} [${response.status}]${help ? ` ${help}` : ''}`, { status: response.status, ...meaning });
  }
  async json(path: string, outgoing: Outgoing): Promise<JsonObject> {
    const payload: unknown = await (await this.request(path, outgoing)).json();
    if (!isObject(payload)) throw new ProviderError(`${this.api.company} sent an answer that could not be read.`, { kind: 'network' });
    return payload;
  }
  async *stream(path: string, outgoing: Outgoing): AsyncGenerator<any> {
    const response = await this.request(path, outgoing, limits.stream);
    if (!response.body) throw new ProviderError(`${this.api.company} sent an empty answer.`, { kind: 'network' });
    try {
      yield* parseSSE(response.body);
    } catch (error) {
      throw this.broken(error, `The connection to ${this.api.company} broke off before the answer was complete.`, outgoing.signal);
    }
  }
}
