// Talking to an API, the same way for every provider: only the listed addresses, no redirects, a time limit, readable errors,
// and answers that arrive as a stream of events.
import { asText, isObject, isText, type JsonObject } from '../values.ts';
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
  // For a program on this computer it depends on the port.
  base: string | ((auth: RequestAuth) => string);
  // The only requests this app ever sends there. Everything else an API offers (feedback, saved files, training) stays out of reach.
  endpoints: Endpoint[];
  headers(auth: RequestAuth, body: unknown): Record<string, string>;
  // What an error answer means. `detail` is the provider's own sentence.
  explain(status: number, detail: string, payload: unknown): { kind: ErrorKind; option?: RequestOption };
  // What to do about an error, where the general advice below does not fit. 'network' is for an API that cannot be reached at all.
  advice?: Partial<Record<ErrorKind, string>>;
  // How long an answer may take, in milliseconds.
  patience?: number;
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

// Sending or reading a whole file of requests or answers can take as long as a long answer.
export const fileTime = 15 * 60000;
const limits = { read: 30000, send: 180000, stream: 15 * 60000 };
const maxEvent = 8e6;
const maxFile = 200e6;

// The text up to each `end`. A connection can cut the stream anywhere, also inside a character or a line ending. What comes after the last
// `end` was cut off, so it is left out, unless `whole` can tell that nothing is missing.
async function* pieces(body: AsyncIterable<Uint8Array>, end: string, whole?: (rest: string) => boolean): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true }).replaceAll('\r', '');
    let boundary;
    while ((boundary = buffer.indexOf(end)) >= 0) {
      const piece = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + end.length);
      yield piece;
    }
    if (buffer.length > maxEvent) throw new ProviderError('The answer contained an event that is too large.', { kind: 'network' });
  }
  if (whole?.(buffer)) yield buffer;
}
function readEvent(text: string): JsonObject | null {
  try {
    const event: unknown = JSON.parse(text);
    return isObject(event) ? event : null;
  } catch (cause) {
    throw new ProviderError('The answer contained an event that could not be read.', { kind: 'network', cause });
  }
}
function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}
export type ParseStream = (body: AsyncIterable<Uint8Array>) => AsyncGenerator<any>;
// Yields the JSON object of every event.
export const parseSSE: ParseStream = async function* (body) {
  for await (const packet of pieces(body, '\n\n')) {
    const data = packet
      .split('\n')
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart())
      .join('\n');
    const event = data && data !== '[DONE]' ? readEvent(data) : null;
    if (event) yield event;
  }
};
// The same for an API that sends one JSON object per line. The last line may have no end of its own, and one that was cut off is not JSON.
export const parseLines: ParseStream = async function* (body) {
  for await (const line of pieces(body, '\n', isJson)) {
    const event = line.trim() ? readEvent(line) : null;
    if (event) yield event;
  }
};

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

const adviceOf = (api: ApiDescription, kind: ErrorKind) => api.advice?.[kind] ?? advice[kind]?.(api);
// An answer that had begun and ends with an error. No status comes with it, so without a `kind` it is read like a fault of the server.
export function brokenOff(api: ApiDescription, error: JsonObject, kind?: ErrorKind): ProviderError {
  const detail = asText(error.message);
  const meaning = kind ? { kind } : api.explain(500, detail, { error });
  const text = [`${api.company}: ${detail || 'the answer broke off.'}`, adviceOf(api, meaning.kind)].filter(Boolean).join(' ');
  return new ProviderError(text, meaning);
}

export class ApiClient {
  private readonly api: ApiDescription;
  private readonly fetch: FetchLike;
  constructor(api: ApiDescription, fetchImpl: FetchLike = fetch) {
    this.api = api;
    this.fetch = fetchImpl;
  }

  private address(base: string, path: string, method: Endpoint['method']): string {
    const { endpoints, company } = this.api;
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
        `This request to ${company} is blocked by the app privacy policy. Only models, messages, token counting, and batches are allowed.`
      );
    }
    return url.href;
  }
  adviceFor(kind: ErrorKind): string | undefined {
    return adviceOf(this.api, kind);
  }
  // A request that was stopped by the user keeps its own reason. Everything else means the connection failed.
  private broken(cause: unknown, message: string, signal?: AbortSignal): unknown {
    if (signal?.aborted || cause instanceof ProviderError) return cause;
    const slow = cause instanceof Error && cause.name === 'TimeoutError';
    return new ProviderError(slow ? `${this.api.company} did not answer in time. Try again.` : message, { kind: 'network', cause });
  }

  // No header or field asks for anything about training: that is decided by the user's account, not by a request.
  async request(path: string, { body, signal, ...auth }: Outgoing, limit = body ? limits.send : limits.read): Promise<Response> {
    const { company, headers, base } = this.api;
    const method = body ? 'POST' : 'GET';
    // A form names its own type, together with the line that separates its fields.
    const form = body instanceof FormData;
    const sent = form ? body : JSON.stringify(body);
    const url = this.address(isText(base) ? base : base(auth), path, method);
    const timeout = AbortSignal.timeout(limit);
    let response: Response;
    try {
      response = await this.fetch(url, {
        method,
        redirect: 'error',
        headers: { ...(form ? {} : { 'content-type': 'application/json' }), ...headers(auth, body) },
        body: body ? sent : undefined,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      });
    } catch (error) {
      const help = this.api.advice?.network ?? 'Check the internet connection and try again.';
      throw this.broken(error, `Could not reach ${company}. ${help}`, signal);
    }
    if (response.ok) return response;
    const payload: unknown = await response.json().catch(() => null);
    throw this.failure(response.status, detailOf(payload) ?? `HTTP ${response.status}`, payload);
  }
  // What an error of the API means, with what the user can do about it.
  failure(status: number, detail: string, payload: unknown): ProviderError {
    const { company, explain } = this.api;
    const meaning = explain(status, detail, payload);
    const text = [`${company}: ${detail} [${status}]`, this.adviceFor(meaning.kind)].filter(Boolean).join(' ');
    return new ProviderError(text, { status, ...meaning });
  }
  private get unreadableText(): string {
    const { company, advice: own } = this.api;
    return [`${company} sent an answer that could not be read.`, own?.network].filter(Boolean).join(' ');
  }
  // For an answer that lacks what the app cannot do without.
  unreadable(): ProviderError {
    return new ProviderError(this.unreadableText, { kind: 'network' });
  }
  async json(path: string, outgoing: Outgoing, limit?: number): Promise<JsonObject> {
    const response = await this.request(path, outgoing, limit);
    const payload: unknown = await response.json().catch((error: unknown) => {
      throw this.broken(error, this.unreadableText, outgoing.signal);
    });
    if (!isObject(payload)) throw this.unreadable();
    return payload;
  }
  // A whole file with one JSON object per line. One line that cannot be read spoils it: its answer has a price that would be missing.
  async lines(path: string, outgoing: Outgoing): Promise<JsonObject[]> {
    const response = await this.request(path, outgoing, fileTime);
    const text = await response.text().catch((error: unknown) => {
      throw this.broken(error, this.unreadableText, outgoing.signal);
    });
    if (text.length > maxFile) throw new Error('The batch results are too large to read.');
    try {
      const entries: unknown[] = text
        .split('\n')
        .filter(line => line.trim())
        .map(line => JSON.parse(line));
      if (entries.every(isObject)) return entries;
    } catch {
      /* Said below, in words that help more than those of the parser. */
    }
    throw this.unreadable();
  }
  async *stream(path: string, outgoing: Outgoing, parse = parseSSE): AsyncGenerator<any> {
    const response = await this.request(path, outgoing, this.api.patience ?? limits.stream);
    if (!response.body) throw new ProviderError(`${this.api.company} sent an empty answer.`, { kind: 'network' });
    try {
      yield* parse(response.body);
    } catch (error) {
      throw this.broken(error, `The connection to ${this.api.company} broke off before the answer was complete.`, outgoing.signal);
    }
  }
}
