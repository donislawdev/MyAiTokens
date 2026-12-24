// What the test files share: a temporary folder, a scripted model, and the real app running on a free port with a signed-in client.
// Nothing here reaches the internet: the provider is simulated, and every test works in its own folder that is deleted afterwards.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { BatchClient, ProviderClient, RequestAuth, StreamHandlers } from '../../src/providers/contract.ts';
import { describeModel, onlineProviders } from '../../src/providers/registry.ts';
import { createApp, type AppOptions } from '../../src/server/app.ts';
import { listenAnywhere } from '../../src/server/port.ts';
import { defaults } from '../../src/data/default-settings.ts';
import { Store } from '../../src/data/store.ts';
import type { MessageResult, ModelInfo, Usage } from '../../src/types.ts';

// The same functions with the same arguments, but their results are read loosely (`any`). A test looks deep into stored data, and a
// value that is missing there fails the assertion that looks at it, so checking each step for undefined would only add noise.
type Loose<T> = { [K in keyof T]: T[K] extends (...args: infer A) => unknown ? (...args: A) => any : T[K] };
// The functions of a module, for tests that call them with only the fields that matter there. Names are still checked, arguments are not.
export const loosely = <T extends object>(module: T) =>
  module as { [K in keyof T]: T[K] extends (...args: any[]) => unknown ? (...args: any[]) => any : T[K] };
// The parts of the store, read loosely in the same way.
type Part = 'conversations' | 'messages' | 'attachments' | 'actions' | 'spending' | 'batches';
type LooseStore = Omit<Loose<Store>, Part> & { [P in Part]: Loose<Store[P]> };
export const openStore = (folder: string): LooseStore => new Store(folder);

// Runs when the test ends, before its folder is deleted: things that keep files open are closed here.
const cleanups = new Map<string, (() => unknown)[]>();
export const beforeCleanup = (root: string, cleanup: () => unknown) => {
  cleanups.get(root)?.push(cleanup);
};
// The conversations of a test, beside its project and not inside it.
export const dataOf = (root: string) => `${root}-data`;
export async function fixture(t: TestContext): Promise<string> {
  // The app keeps the real path of a project, and the temporary folder can be a link (macOS) or have a short name (Windows).
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, 'my-ai-tokens-test-'));
  cleanups.set(root, []);
  t.after(async () => {
    for (const cleanup of cleanups.get(root) ?? []) await cleanup();
    cleanups.delete(root);
    const resolved = path.resolve(root);
    assert.equal(path.dirname(resolved).toLowerCase(), temporary.toLowerCase());
    assert.ok(path.basename(resolved).startsWith('my-ai-tokens-test-'));
    // Windows keeps the folder of a program that was just stopped for a moment longer.
    await Promise.all(
      [resolved, dataOf(resolved)].map(folder => fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
    );
  });
  return root;
}

export const usage: Usage = { input_tokens: 100, output_tokens: 20 };
export const textResponse = (text = 'Answer.'): any => ({ content: [{ type: 'text', text }], usage, stop_reason: 'end_turn' });
export const toolResponse = (name: string, input: any, id = 'tool-1'): any => ({
  content: [{ type: 'tool_use', id, name, input }],
  usage,
  stop_reason: 'tool_use'
});

// The model of a new installation, which the tests use unless they need another one.
export const defaultModel = defaults.model;
// A model as the API lists it, with its limits changed where a test needs other ones.
export const listed = (id: string, limits: Partial<ModelInfo> = {}): ModelInfo => ({ ...describeModel(id), ...limits });
interface AppFixtureOptions {
  count?: (request: any) => Promise<number>;
  // Every handler can be called, also when the app did not ask for it.
  message?: (request: any, auth: RequestAuth, handlers: Required<StreamHandlers>) => Promise<MessageResult>;
  modelList?: ModelInfo[];
  batches?: Partial<BatchClient>;
  screenshot?: NonNullable<AppOptions['screenshot']>;
  // May refuse a request, like the real API does.
  check?: (request: any) => void;
  // More providers (by their id) that have a key here. The same script answers for them.
  also?: string[];
  // Without it there is no key at all at first.
  withKey?: boolean;
  safe?: NonNullable<AppOptions['safe']>;
}
type TestApp = Awaited<ReturnType<typeof appFixture>>;
interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
}
const unused = async (): Promise<never> => {
  throw new Error('This test did not expect a batch.');
};
const silent: Required<StreamHandlers> = { text() {}, thinking() {}, thinkingTokens() {}, webTool() {}, toolCall() {}, usage() {} };
// The app with a scripted model: a test pushes the answers it wants into `queue`, each one a response or a function that builds it from the
// request (an empty queue answers "Answer."), or passes its own `message`. `bodies` holds every request, and `reserves` the allowance on
// the ledger when each one began.
// The requests are the app's own (see src/providers/contract.ts), not those of an API: what a provider makes of them is tested in its own file.
export async function appFixture(
  t: TestContext,
  {
    modelList = [listed(defaultModel, { maxInput: 200000 })],
    batches = {},
    check,
    screenshot,
    also = [],
    count = async () => 100,
    message,
    withKey = true,
    safe
  }: AppFixtureOptions = {}
) {
  const root = await fixture(t);
  const queue: any[] = [];
  const bodies: any[] = [];
  const reserves: (number | undefined)[] = [];
  const answer =
    message ??
    (async (request, _auth, handlers) => {
      check?.(request);
      const next = queue.shift() ?? textResponse();
      const result: MessageResult = typeof next === 'function' ? next(request) : next;
      handlers.usage(result.usage);
      for (const block of result.content) if (block.type === 'text') handlers.text(block.text);
      return result;
    });
  const client: ProviderClient = {
    models: async () => modelList,
    count: async request => ({ tokens: await count(request) }),
    batches: { create: unused, status: unused, results: unused, ...batches },
    message: (request, auth, handlers) => {
      bodies.push(structuredClone(request));
      reserves.push(app.store.spending.ledger()[0]?.cost);
      return answer(request, auth, { ...silent, ...handlers });
    }
  };
  const connected = onlineProviders.filter((provider, index) => !index || also.includes(provider.id));
  const app = createApp({
    dataDir: dataOf(root),
    safe,
    environment: Object.fromEntries((withKey ? connected : []).map(provider => [provider.environment.key, 'test-key-not-a-real-key'])),
    clients: Object.fromEntries(
      connected.map(provider => [
        provider.id,
        provider === onlineProviders[0] ? client : { ...client, models: async () => provider.modelIds.map(id => provider.describe(id)) }
      ])
    ),
    screenshot
  });
  const base = `http://127.0.0.1:${await listenAnywhere(app.server)}`;
  beforeCleanup(root, async () => {
    await app.stop();
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    app.store.close();
  });
  const bootstrap = await fetch(`${base}/api/bootstrap`);
  const cookie = (bootstrap.headers.get('set-cookie') ?? '').split(';')[0];
  const state = (await bootstrap.json()) as any;
  // Answers are read loosely (`any`): a field that is not there fails the assertion that looks at it.
  // `raw` sends a body as it is, also one that is not JSON.
  const raw = (route: string, body?: BodyInit, options: RequestOptions = {}): Promise<Omit<Response, 'json'> & { json(): Promise<any> }> =>
    fetch(`${base}${route}`, {
      method: options.method || (body === undefined ? 'GET' : 'POST'),
      headers: {
        cookie,
        'x-csrf-token': state.csrf,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...options.headers
      },
      body
    });
  const request = (route: string, body?: unknown, options?: RequestOptions) =>
    raw(route, body === undefined ? undefined : JSON.stringify(body), options);
  const create = async (mode = 'chat', extra = {}) => (await request('/api/sessions', { mode, repo: root, ...extra })).json();
  // Starts a turn that goes on in the background, like the page does.
  const run = (session: { id: string }, text: string) => request(`/api/sessions/${session.id}/run`, { text, detach: true });
  return {
    ...app,
    store: app.store as LooseStore,
    root,
    base,
    raw,
    request,
    create,
    run,
    queue,
    bodies,
    reserves,
    requests: () => bodies.length,
    state
  };
}

interface StreamEvent {
  type: string;
  id?: string;
  data: any;
}
// The complete events in `buffer`, and what is left of it: a chunk can end in the middle of an event.
function takeEvents(buffer: string): { events: StreamEvent[]; rest: string } {
  const packets = buffer.split('\n\n');
  const rest = packets.pop() ?? '';
  const events = packets.flatMap(packet => {
    const line = (prefix: string) =>
      packet
        .split('\n')
        .find(item => item.startsWith(prefix))
        ?.slice(prefix.length)
        .trim();
    const type = line('event:');
    const data = line('data:');
    return type && data ? [{ type, id: line('id:'), data: JSON.parse(data) }] : [];
  });
  return { events, rest };
}
type StreamSource = Pick<Response, 'status' | 'body'>;
// Reads a stream to its end.
export async function collectEvents(response: StreamSource, onEvent: (event: StreamEvent) => unknown = () => {}): Promise<StreamEvent[]> {
  assert.equal(response.status, 200);
  const all: StreamEvent[] = [];
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    const { events, rest } = takeEvents(buffer + decoder.decode(chunk, { stream: true }));
    buffer = rest;
    for (const event of events) {
      all.push(event);
      await onEvent(event);
    }
  }
  return all;
}
// Reads a stream until `done` says enough has arrived, then closes it.
export async function readEvents(response: StreamSource, done: (events: StreamEvent[]) => boolean): Promise<StreamEvent[]> {
  assert.equal(response.status, 200);
  assert.ok(response.body);
  const all: StreamEvent[] = [];
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let buffer = '';
  while (!done(all)) {
    const chunk = await reader.read();
    if (chunk.done) break;
    const { events, rest } = takeEvents(buffer + decoder.decode(chunk.value, { stream: true }));
    buffer = rest;
    all.push(...events);
  }
  await reader.cancel();
  return all;
}
// Sends one message and decides every approval the turn asks for (everything is approved by default).
export const turn = async (app: TestApp, session: { id: string }, body: unknown, decide: (action: any) => unknown = () => true) =>
  collectEvents(await app.request(`/api/sessions/${session.id}/run`, body), async event => {
    if (event.type === 'action' && event.data.status === 'pending') {
      await app.request(`/api/actions/${event.data.id}`, { approved: await decide(event.data) });
    }
  });
