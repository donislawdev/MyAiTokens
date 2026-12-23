// What only Google's API does: its steps, the names of its fields, and prices that change on a known day. Everything that all providers
// have in common is in providers.test.ts.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { FetchLike, ModelRequest } from '../src/providers/contract.ts';
import { ProviderError } from '../src/providers/errors.ts';
import { gemini } from '../src/providers/gemini/index.ts';
import { fuzz, type Random } from './support/random.ts';
import { completed } from './support/samples.ts';

const auth = { key: 'test-key-only', workspace: '' };
const user = (text: string) => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] });
const step = (index: number, begun: object, ...deltas: object[]) => [
  { event_type: 'step.start', index, step: begun },
  ...deltas.map(delta => ({ event_type: 'step.delta', index, delta })),
  { event_type: 'step.stop', index }
];
const said = (text: string, index = 0) => step(index, { type: 'model_output' }, { type: 'text', text });
async function send(more: Partial<ModelRequest> = {}, events: object[] = [...said('Ok.'), completed({})]) {
  const sent: any[] = [];
  const fetchImpl: FetchLike = async (url, { method, headers, body }) => {
    sent.push({ url, method, headers, body: JSON.parse(String(body)) });
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
  };
  const result = await gemini
    .connect({ fetchImpl })
    .message({ model: 'gemini-helium', maxTokens: 4096, messages: [user('Hello')], ...more }, auth, {});
  return { ...sent[0], result };
}
const tool: any = {
  name: 'read_file',
  description: 'Reads a file.',
  input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }
};
const web = { searches: 4, pages: 5, pageTokens: 1000 };

test('the request has the form the documentation describes', async () => {
  const { url, method, headers, body } = await send({
    system: 'Be brief.',
    tools: [tool],
    thinking: 'minimal',
    showReasoning: true,
    cache: '5m',
    web
  });
  assert.deepEqual(
    [method, url, headers['x-goog-api-key']],
    ['POST', 'https://generativelanguage.googleapis.com/v1beta/interactions', auth.key]
  );
  assert.deepEqual(body, {
    model: 'gemini-helium',
    input: [{ type: 'user_input', content: [{ type: 'text', text: 'Hello' }] }],
    system_instruction: 'Be brief.',
    tools: [
      { type: 'function', name: 'read_file', description: 'Reads a file.', parameters: tool.input_schema },
      { type: 'google_search' },
      { type: 'url_context' }
    ],
    generation_config: { max_output_tokens: 4096, thinking_level: 'minimal', thinking_summaries: 'auto' },
    store: false,
    stream: true
  });
  // Saving costs extra with Gemini 4, so it is turned off for what is never repeated. Older models have no such switch.
  assert.deepEqual((await send()).body.cache_control, { mode: 'off' });
  assert.equal((await send({ model: 'gemini-3.8-flash' })).body.cache_control, undefined);
  assert.deepEqual((await send({ thinking: 'auto' })).body.generation_config, { max_output_tokens: 4096 });
});

test('a conversation becomes a list of steps, and a result names the tool it came from', async () => {
  const messages: any[] = [
    user('Look'),
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Not from here.', signature: 's' },
        { type: 'text', text: 'Looking.' },
        { type: 'tool_use', id: 'a', name: 'screenshot', input: { path: 'x' } },
        { type: 'tool_use', id: 'b', name: 'read_file', input: {} }
      ]
    },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Hurry.' },
        {
          type: 'tool_result',
          tool_use_id: 'a',
          content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }]
        },
        { type: 'tool_result', tool_use_id: 'b', content: '', is_error: true }
      ]
    }
  ];
  assert.deepEqual((await send({ messages })).body.input.slice(1), [
    { type: 'model_output', content: [{ type: 'text', text: 'Looking.' }] },
    { type: 'function_call', id: 'a', name: 'screenshot', arguments: { path: 'x' } },
    { type: 'function_call', id: 'b', name: 'read_file', arguments: {} },
    { type: 'function_result', call_id: 'a', name: 'screenshot', result: [{ type: 'image', data: 'QUJD', mime_type: 'image/png' }] },
    { type: 'function_result', call_id: 'b', name: 'read_file', is_error: true, result: [{ type: 'text', text: '(no output)' }] },
    { type: 'user_input', content: [{ type: 'text', text: 'Hurry.' }] }
  ]);
});

test('searches and pages are shown with what the answer cites, and go back signed as they came', async () => {
  const call = { type: 'google_search_call', id: 's1', arguments: { queries: ['node release', 'node 26'] }, signature: 'sig-call' };
  const found = {
    type: 'google_search_result',
    call_id: 's1',
    result: [{ search_suggestions: '<div>chips</div>' }],
    signature: 'sig-found'
  };
  const read = { type: 'url_context_call', id: 'u1', arguments: { urls: ['https://nodejs.org/'] }, signature: 'sig-read' };
  const page = {
    type: 'url_context_result',
    call_id: 'u1',
    result: [{ url: 'https://nodejs.org/', status: 'success' }],
    signature: 'sig-page'
  };
  const annotation = { type: 'url_citation', url: 'https://nodejs.org/blog', title: 'nodejs.org', start_index: 0, end_index: 4 };
  const { arguments: args, signature, ...begun } = call;
  const { result } = await send({ web }, [
    ...step(0, begun, { type: 'google_search_call', arguments: args, signature }),
    ...step(1, found),
    ...step(2, read),
    ...step(3, page),
    ...step(
      4,
      { type: 'model_output' },
      { type: 'text', text: 'Node ' },
      { type: 'text_annotation_delta', annotations: [annotation] },
      { type: 'text', text: '26.' }
    ),
    completed({
      total_input_tokens: 50,
      total_output_tokens: 10,
      total_thought_tokens: 5,
      total_tool_use_tokens: 900,
      grounding_tool_count: [{ type: 'google_search', count: 3 }]
    })
  ]);
  assert.deepEqual(
    result.content.map(({ native, ...block }: any) => block),
    [
      { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'node release; node 26' } },
      {
        type: 'web_search_tool_result',
        tool_use_id: 's1',
        content: [{ type: 'web_search_result', url: 'https://nodejs.org/blog', title: 'nodejs.org' }]
      },
      { type: 'server_tool_use', id: 'u1', name: 'web_fetch', input: { url: 'https://nodejs.org/' } },
      { type: 'web_search_tool_result', tool_use_id: 'u1', content: [{ type: 'web_search_result', url: 'https://nodejs.org/' }] },
      { type: 'text', text: 'Node 26.' }
    ]
  );
  // Every search is billed, also the ones the answer does not show, and so is everything that was read on the way.
  assert.deepEqual(result.usage, {
    input_tokens: 950,
    output_tokens: 15,
    output_tokens_details: { thinking_tokens: 5 },
    server_tool_use: { web_search_requests: 3 }
  });
  const again = await send({ messages: [user('When?'), { role: 'assistant', content: result.content }, user('Sure?')] });
  assert.deepEqual(again.body.input.slice(1, -1), [
    call,
    found,
    read,
    page,
    { type: 'model_output', content: [{ type: 'text', text: 'Node 26.', annotations: [annotation] }] }
  ]);
});

test('a call without arguments runs, and one that never ended does not', async () => {
  const call = { type: 'function_call', id: 'c', name: 'list_files', arguments: {} };
  assert.deepEqual(
    (await send({}, [...step(0, call), completed({}, { status: 'requires_action' })])).result.content.map(block => block.type),
    ['tool_use']
  );
  const { result } = await send({}, [{ event_type: 'step.start', index: 0, step: call }, completed({}, { status: 'incomplete' })]);
  assert.deepEqual([result.content, result.discarded, result.stop_reason], [[], ['list_files'], 'max_tokens']);
});

test('a failed interaction says why', async () => {
  await assert.rejects(
    send({}, [completed(undefined, { status: 'failed', errors: [{ code: 'api_error', message: 'Broken.' }] })]),
    (error: any) => error instanceof ProviderError && error.kind === 'overloaded' && /Broken\./.test(error.message)
  );
  const { result } = await send({}, [completed(undefined, { status: 'failed', errors: [{ code: 'safety', message: 'Not this.' }] })]);
  assert.deepEqual(result, { content: [], usage: {}, stop_reason: 'refusal', refusal: { explanation: 'Not this.' } });
});

test('prices change on the days Google announced', () => {
  const at = (id: string, day: string) => gemini.price(id, new Date(`${day}T12:00:00Z`))!;
  assert.deepEqual([at('gemini-3.8-flash', '2026-12-31').input, at('gemini-3.8-flash', '2027-01-01').input], [0.75, 1.5]);
  assert.deepEqual([at('gemini-3.8-flash', '2026-12-31').output, at('gemini-3.8-flash', '2027-01-01').cacheRead], [3.75, 0.15]);
  assert.deepEqual([at('gemini-helium', '2027-01-11').cacheWrite, at('gemini-helium', '2027-01-12').cacheWrite], [1.5, 1.875]);
  assert.equal(at('gemini-3.8-flash', '2027-02-01').cacheWrite, 1.5);
});

test('input that is saved for the next request is reported as saved, because it will cost more', async () => {
  const events = (total_input_tokens: number) => [
    ...said('Ok.'),
    completed({ total_input_tokens, total_cached_tokens: 1000, total_output_tokens: 1 })
  ];
  const usage = async (tokens: number, more: Partial<ModelRequest>) => {
    const { input_tokens, cache_creation_input_tokens } = (await send(more, events(tokens))).result.usage;
    return [input_tokens, cache_creation_input_tokens];
  };
  assert.deepEqual(await usage(9000, { cache: '5m' }), [0, 8000]);
  assert.deepEqual(await usage(9000, { cache: 'off' }), [8000, undefined]);
  // Too short to be saved, and a model that saves for free.
  assert.deepEqual(await usage(4000, { cache: '5m' }), [3000, undefined]);
  assert.deepEqual(await usage(9000, { cache: '5m', model: 'gemini-3.8-flash' }), [8000, undefined]);
});

test('the list becomes the models that can hold a conversation', async () => {
  const methods = ['generateContent', 'countTokens'];
  const entry = (name: string, more = {}) => ({
    name: `models/${name}`,
    displayName: `Shown ${name}`,
    inputTokenLimit: 1000,
    outputTokenLimit: 100,
    supportedGenerationMethods: methods,
    ...more
  });
  let asked = '';
  const models = await gemini
    .connect({
      fetchImpl: async url => {
        asked = url;
        return Response.json({
          models: [
            entry('gemini-helium'),
            entry('gemini-5-neon'),
            entry('gemini-4-live'),
            entry('gemini-nano-banana-3'),
            entry('gemini-flash-latest'),
            entry('gemma-4-31b-it'),
            entry('gemini-embedding-2', { supportedGenerationMethods: ['embedContent'] }),
            {}
          ]
        });
      }
    })
    .models(auth);
  assert.equal(asked, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000');
  assert.deepEqual(
    models.map(({ id, name, maxInput, maxOutput }) => [id, name, maxInput, maxOutput]),
    [
      ['gemini-helium', 'Gemini Helium', 1000, 100],
      ['gemini-5-neon', 'Shown gemini-5-neon', 1000, 100]
    ]
  );
});

test('tokens are estimated without sending anything', async () => {
  const counted = await gemini
    .connect({ fetchImpl: async () => assert.fail('Nothing is sent to estimate.') })
    .count({ model: 'gemini-helium', maxTokens: 100, messages: [user('Hello '.repeat(1000))] }, auth);
  assert.ok(counted.estimated && counted.tokens >= 2000 && counted.tokens < 2100);
  // An image and a PDF are billed by what is seen, not by the size of the file.
  const file = (type: string, media_type: string, data: Buffer): any => ({
    type,
    source: { type: 'base64', media_type, data: data.toString('base64') }
  });
  const pages = Buffer.from(`%PDF-1.4\n${'<< /Type /Page >>\n'.repeat(3)}<< /Type /Pages >>\n${' '.repeat(3e6)}\n%%EOF`);
  const shown = async (...files: any[]) =>
    (await gemini.connect().count({ model: 'gemini-helium', maxTokens: 100, messages: [{ role: 'user', content: files }] }, auth)).tokens;
  const image = await shown(file('image', 'image/png', Buffer.alloc(3e6)));
  const document = await shown(file('document', 'application/pdf', pages));
  assert.ok(image >= 2000 && image < 2100, String(image));
  assert.ok(document >= 2100 && document < 2200, String(document));
});

const junk = (random: Random, depth = 0): any =>
  random.pick<() => any>([
    () => null,
    () => random.between(-5, 5),
    () => random.pick(['', 'text', 'thought', 'function_call', '{"a":']),
    () => true,
    ...(depth < 3
      ? [() => Array.from({ length: random.between(0, 3) }, () => junk(random, depth + 1)), () => strange(random, depth + 1)]
      : [])
  ])();
const strange = (random: Random, depth = 0) =>
  Object.fromEntries(
    Array.from({ length: random.between(0, 5) }, () => [
      random.pick([
        'type',
        'id',
        'call_id',
        'name',
        'arguments',
        'content',
        'summary',
        'signature',
        'result',
        'annotations',
        'text',
        'queries',
        'urls',
        'usage',
        'steps',
        'errors'
      ]),
      junk(random, depth)
    ])
  );
test('an answer with steps of any form never breaks the app', async () => {
  const kinds = [
    'thought',
    'model_output',
    'function_call',
    'google_search_call',
    'google_search_result',
    'url_context_call',
    'url_context_result',
    'other'
  ];
  const deltas = ['text', 'thought_summary', 'thought_signature', 'arguments_delta', 'text_annotation_delta', 'google_search_result'];
  const check = (client: (events: object[]) => Promise<any>) =>
    fuzz(async random => {
      const events = Array.from({ length: random.between(0, 4) }, (_, index) =>
        step(
          index,
          { ...strange(random), type: random.pick(kinds) },
          ...Array.from({ length: random.between(0, 3) }, () => ({ ...strange(random), type: random.pick(deltas) }))
        )
      ).flat();
      const { content, usage } = await client([...events, completed(strange(random), { steps: junk(random) })]);
      for (const block of content) {
        if (block.type === 'tool_use') {
          assert.ok(
            typeof block.id === 'string' &&
              typeof block.name === 'string' &&
              typeof block.input === 'object' &&
              block.input &&
              !Array.isArray(block.input)
          );
        }
        if (block.type === 'text') assert.ok(typeof block.text === 'string' && block.text);
        assert.ok(block.native);
      }
      for (const amount of Object.values(usage)) assert.ok(typeof amount === 'object' || Number.isFinite(amount));
    }, 500);
  await check(async events => (await send({}, events)).result);
  // The same check notices a reader that trusts what it gets.
  await assert.rejects(
    check(async events => ({
      content: events.flatMap((event: any) => (event.step ? [{ type: 'text', text: event.step.text }] : [])),
      usage: {}
    })),
    /FUZZ_SEED=\d+/
  );
});
