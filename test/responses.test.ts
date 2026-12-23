// The Responses API as OpenAI, DeepSeek, and xAI offer it: the names of its fields, and what differs between the three. Everything that
// all providers have in common is in providers.test.ts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { reserveFor } from '../src/costs/pricing.ts';
import { deepseek, isBusy } from '../src/providers/deepseek/index.ts';
import type { FetchLike, ModelRequest, ProviderDefinition } from '../src/providers/contract.ts';
import { ProviderError } from '../src/providers/errors.ts';
import { estimateTokens } from '../src/providers/estimate.ts';
import { grok } from '../src/providers/grok/index.ts';
import { openai } from '../src/providers/openai/index.ts';
import { fuzz, type Random } from './support/random.ts';
import { callItem, ended, textItem } from './support/samples.ts';

const auth = { key: 'test-key-only', workspace: '' };
const user = (text: string) => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] });
const sse = (events: object[]) => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
const done = [ended([textItem('Ok.')], { input_tokens: 5, output_tokens: 2 })];
async function send(provider: ProviderDefinition, more: Partial<ModelRequest> = {}, events: object[] = done) {
  const sent: any[] = [];
  const fetchImpl: FetchLike = async (url, { method, headers, body }) => {
    sent.push({ url, method, headers, body: JSON.parse(String(body)) });
    return sse(events);
  };
  const result = await provider
    .connect({ fetchImpl })
    .message({ model: provider.defaultModel, maxTokens: 4096, messages: [user('Hello')], ...more }, auth, {});
  return { ...sent[0], result };
}
const tool = {
  name: 'read_file',
  description: 'Reads a file.',
  input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false }
} as const;
const web = { searches: 4, pages: 5, pageTokens: 1000 };

test('each provider gets the request at its own address, with only the fields it has', async () => {
  const request = {
    system: 'Be brief.',
    tools: [tool as any],
    thinking: 'high' as const,
    showReasoning: true,
    conversation: 'session-1',
    cache: '5m' as const,
    web
  };
  const shared = {
    tools: [{ type: 'function', name: 'read_file', description: 'Reads a file.', parameters: tool.input_schema, strict: false }],
    reasoning: { effort: 'high', summary: 'auto' },
    max_output_tokens: 4096,
    store: false,
    stream: true
  };
  const input = (role: string) => [
    { role, content: 'Be brief.' },
    { role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }
  ];
  const expected: [ProviderDefinition, string, object, object[]][] = [
    [
      openai,
      'https://api.openai.com/v1/responses',
      {
        input: input('developer'),
        include: ['reasoning.encrypted_content', 'web_search_call.action.sources'],
        service_tier: 'default',
        prompt_cache_key: 'session-1',
        prompt_cache_options: { mode: 'implicit', ttl: '30m' },
        max_tool_calls: 9
      },
      [{ type: 'web_search' }]
    ],
    [deepseek, 'https://api.deepseek.com/responses', { input: input('system') }, [{ type: 'web_search' }]],
    [
      grok,
      'https://api.grok.com/v1/responses',
      {
        input: input('system'),
        include: ['reasoning.encrypted_content', 'web_search_call.action.sources'],
        prompt_cache_key: 'session-1',
        max_turns: 4
      },
      [{ type: 'web_search' }]
    ]
  ];
  for (const [provider, address, fields, searching] of expected) {
    const { url, method, headers, body } = await send(provider, request);
    assert.deepEqual([method, url, headers.authorization], ['POST', address, `Bearer ${auth.key}`]);
    assert.deepEqual(body, { model: provider.defaultModel, ...shared, ...fields, tools: [...shared.tools, ...searching] });
  }
  assert.deepEqual((await send(deepseek, { model: 'deepseek-flash', web })).body.tools, [
    { type: 'deepseek_web_search' },
    { type: 'deepseek_read_url' }
  ]);
  // Nothing that was not asked for.
  const { body } = await send(openai);
  assert.deepEqual(Object.keys(body).sort(), [
    'include',
    'input',
    'max_output_tokens',
    'model',
    'prompt_cache_options',
    'service_tier',
    'store',
    'stream'
  ]);
});

test('saving for reuse is off for a request that is never repeated, and older GPT models are not asked about it', async () => {
  const options = async (model: string, cache?: '5m' | '1h' | 'off') => (await send(openai, { model, cache })).body.prompt_cache_options;
  assert.deepEqual(await options('gpt-6.2-sol'), { mode: 'explicit' });
  assert.deepEqual(await options('gpt-6.2-sol', 'off'), { mode: 'explicit' });
  assert.deepEqual(await options('gpt-5.6-luna', '1h'), { mode: 'implicit', ttl: '12h' });
  for (const model of ['gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano-2026-03-17']) {
    assert.equal(await options(model, '1h'), undefined);
  }
});

test('the thinking level is translated, and left out when the model decides', async () => {
  const reasoning = async (more: Partial<ModelRequest>) => (await send(openai, more)).body.reasoning;
  assert.equal(await reasoning({}), undefined);
  assert.equal(await reasoning({ thinking: 'auto' }), undefined);
  assert.deepEqual(await reasoning({ thinking: 'auto', showReasoning: true }), { summary: 'auto' });
  assert.deepEqual(await reasoning({ thinking: 'max' }), { effort: 'max' });
  assert.deepEqual(await reasoning({ thinking: 'off', showReasoning: true }), { effort: 'none' });
});

test('results come right after their calls, with images where the provider takes them', async () => {
  const image = { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'QUJD' } };
  const pdf = {
    type: 'document' as const,
    title: 'plan.pdf',
    source: { type: 'base64' as const, media_type: 'application/pdf', data: 'REVG' }
  };
  const messages: any[] = [
    user('Look'),
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Looking.' },
        { type: 'tool_use', id: 'a', name: 'screenshot', input: { path: 'x.html' } },
        { type: 'tool_use', id: 'b', name: 'read_file', input: {} }
      ]
    },
    {
      role: 'user',
      content: [
        pdf,
        { type: 'text', text: 'And this?' },
        { type: 'tool_result', tool_use_id: 'a', content: [{ type: 'text', text: 'Taken.' }, image] },
        { type: 'tool_result', tool_use_id: 'b', content: 'No such file.', is_error: true }
      ]
    }
  ];
  const calls = [
    { role: 'assistant', content: 'Looking.' },
    { type: 'function_call', call_id: 'a', name: 'screenshot', arguments: '{"path":"x.html"}' },
    { type: 'function_call', call_id: 'b', name: 'read_file', arguments: '{}' }
  ];
  const shown = { type: 'input_image', image_url: 'data:image/png;base64,QUJD' };
  const file = { type: 'input_file', filename: 'plan.pdf', file_data: 'data:application/pdf;base64,REVG' };
  const text = { type: 'input_text', text: 'And this?' };
  const failed = { type: 'function_call_output', call_id: 'b', output: '[The tool reported an error]\nNo such file.' };
  assert.deepEqual((await send(openai, { messages })).body.input.slice(1), [
    ...calls,
    { type: 'function_call_output', call_id: 'a', output: [{ type: 'input_text', text: 'Taken.' }, shown] },
    failed,
    { role: 'user', content: [file, text] }
  ]);
  assert.deepEqual((await send(grok, { messages })).body.input.slice(1), [
    ...calls,
    { type: 'function_call_output', call_id: 'a', output: 'Taken.' },
    failed,
    { role: 'user', content: [shown, file, text] }
  ]);
});

test('an answer goes back in its original form to its own provider only', async () => {
  const item = { id: 'rs_1', type: 'reasoning', summary: [], encrypted_content: 'secret' };
  const call = callItem('c', 'read_file', '{ "path": "a" }');
  const messages: any[] = [
    user('Read a'),
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '', native: { provider: 'openai', item } },
        { type: 'tool_use', id: 'c', name: 'read_file', input: { path: 'a' }, native: { provider: 'openai', item: call } }
      ]
    },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c', content: 'text' }] }
  ];
  assert.deepEqual((await send(openai, { messages })).body.input.slice(1, 3), [item, call]);
  assert.deepEqual((await send(grok, { messages })).body.input.slice(1, 2), [
    { type: 'function_call', call_id: 'c', name: 'read_file', arguments: '{"path":"a"}' }
  ]);
});

test('DeepSeek gets a note where the reasoning of an earlier answer is missing, but only when it would insist on it', async () => {
  const reasoning = { id: 'rs_1', type: 'reasoning', content: [{ type: 'reasoning_text', text: 'Hm.' }] };
  const messages: any[] = [
    user('One'),
    { role: 'assistant', content: [{ type: 'text', text: 'First.' }] },
    user('Two'),
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Hm.', native: { provider: 'deepseek', item: reasoning } },
        { type: 'text', text: 'Second.' }
      ]
    },
    user('Three')
  ];
  const kinds = async (more: Partial<ModelRequest>) =>
    (await send(deepseek, { messages, ...more })).body.input
      .filter((entry: any) => entry.type === 'reasoning')
      .map((entry: any) => entry.content[0].text);
  assert.deepEqual(await kinds({ tools: [tool as any] }), ['(The reasoning behind this answer was not kept.)', 'Hm.']);
  assert.deepEqual(await kinds({}), ['Hm.']);
  assert.deepEqual(await kinds({ tools: [tool as any], thinking: 'off' }), ['Hm.']);
});

const search = (id: string, action: object, more = {}) => ({ type: 'web_search_call', id, status: 'completed', action, ...more });
const cited = (text: string, ...annotations: object[]) => textItem(text, { content: [{ type: 'output_text', text, annotations }] });
test('web searches are shown with their sources, counted, and sent back as they came', async () => {
  const output = [
    search('ws_1', {
      type: 'search',
      query: 'node release',
      queries: ['node release'],
      sources: [
        { type: 'url', url: 'https://nodejs.org/a' },
        { type: 'url', url: 'https://nodejs.org/b' }
      ]
    }),
    search('ws_2', { type: 'open_page', url: 'https://nodejs.org/a' }),
    cited(
      'Node 26.',
      { type: 'url_citation', url: 'https://nodejs.org/a', title: 'Node.js', start_index: 0, end_index: 4 },
      { type: 'url_citation', url: 'https://other.example/', title: '2' }
    )
  ];
  const { result } = await send(openai, { web }, [ended(output, { input_tokens: 10, output_tokens: 5 })]);
  assert.deepEqual(
    result.content.map(({ native, ...block }: any) => block),
    [
      { type: 'server_tool_use', id: 'ws_1', name: 'web_search', input: { query: 'node release' } },
      {
        type: 'web_search_tool_result',
        tool_use_id: 'ws_1',
        content: [
          { type: 'web_search_result', url: 'https://nodejs.org/a', title: 'Node.js' },
          { type: 'web_search_result', url: 'https://nodejs.org/b' }
        ]
      },
      { type: 'server_tool_use', id: 'ws_2', name: 'web_fetch', input: { url: 'https://nodejs.org/a' } },
      {
        type: 'web_search_tool_result',
        tool_use_id: 'ws_2',
        content: [
          { type: 'web_search_result', url: 'https://nodejs.org/a', title: 'Node.js' },
          { type: 'web_search_result', url: 'https://other.example/' }
        ]
      },
      { type: 'text', text: 'Node 26.' }
    ]
  );
  // Only searches cost extra, not the pages.
  assert.deepEqual(result.usage.server_tool_use, { web_search_requests: 1 });
  assert.equal(result.stop_reason, 'end_turn');
  const again = await send(openai, { messages: [user('When?'), { role: 'assistant', content: result.content }, user('Sure?')] });
  assert.deepEqual(again.body.input.slice(1, 4), output);
  // DeepSeek names the page next to the action.
  const page = search(
    'ws_3',
    { type: 'open_page', url: 'https://example.com' },
    { kind: 'read_link', page: { url: 'https://example.com', title: 'Example' }, signature: 'signed' }
  );
  const read = await send(deepseek, { web }, [ended([page, textItem('Ok.')], {})]);
  assert.deepEqual((read.result.content[1] as any).content, [{ type: 'web_search_result', url: 'https://example.com', title: 'Example' }]);
  assert.equal(read.result.usage.server_tool_use, undefined);
});

test('an answer that the rules of the provider stopped is a refusal, and a fault is an error', async () => {
  const failed = (code: string) => [
    { type: 'response.failed', response: { status: 'failed', error: { code, message: 'Why.' }, output: [], usage: null } }
  ];
  for (const code of ['bio_policy', 'misalignment_policy_violation', 'image_content_policy_violation', 'invalid_prompt']) {
    assert.deepEqual((await send(openai, {}, failed(code))).result, {
      content: [],
      usage: {},
      stop_reason: 'refusal',
      refusal: { explanation: 'Why.' }
    });
  }
  for (const [code, kind] of [
    ['server_error', 'overloaded'],
    ['rate_limit_exceeded', 'rate'],
    ['data_residency_mismatch', 'overloaded']
  ]) {
    await assert.rejects(
      send(openai, {}, failed(code)),
      (error: any) => error instanceof ProviderError && error.kind === kind && /Why\./.test(error.message)
    );
  }
  // Ended for a reason this version does not know: the answer stays, and the reason is said to be unknown.
  const { result } = await send(openai, {}, [
    ended([textItem('Part.')], {}, { status: 'incomplete', incomplete_details: { reason: 'something_new' } })
  ]);
  assert.deepEqual([result.stop_reason, result.content.length], [null, 1]);
});

test('an API that leaves the answer out of its last event is read from the events before it', async () => {
  const item = textItem('Hi.');
  const { result } = await send(openai, {}, [
    { type: 'response.output_item.done', output_index: 1, item },
    { type: 'response.output_item.done', output_index: 0, item: { type: 'reasoning', id: 'r', summary: [] } },
    ended([], {})
  ]);
  assert.deepEqual(
    result.content.map(block => block.type),
    ['thinking', 'text']
  );
});

test('tokens are counted where the API can do it, and estimated generously everywhere else', async () => {
  const request: ModelRequest = {
    model: 'gpt-6.2-sol',
    maxTokens: 4096,
    system: 'Be brief.',
    messages: [user('Hello')],
    thinking: 'low',
    web,
    conversation: 'x'
  };
  let sent: any;
  const counted = await openai
    .connect({
      fetchImpl: async (url, { body }) => {
        sent = { url, body: JSON.parse(String(body)) };
        return Response.json({ object: 'response.input_tokens', input_tokens: 42 });
      }
    })
    .count(request, auth);
  assert.deepEqual(counted, { tokens: 42 });
  assert.equal(sent.url, 'https://api.openai.com/v1/responses/input_tokens');
  // Anything else in this request is refused.
  assert.deepEqual(Object.keys(sent.body).sort(), ['input', 'model', 'reasoning', 'tools']);
  const estimate = await grok
    .connect({ fetchImpl: async () => assert.fail('Nothing is sent to estimate.') })
    .count({ ...request, model: 'grok-4.7' }, auth);
  assert.ok(estimate.estimated && estimate.tokens > 30 && estimate.tokens < 200);
  const words = 'The quick brown fox jumps over the lazy dog. '.repeat(100);
  assert.ok(estimateTokens(words) >= 1000 && estimateTokens(words) < 2000);
  // An image is billed by its size in pixels, not by the length of the file.
  assert.ok(Math.abs(estimateTokens({ image_url: `data:image/png;base64,${'A'.repeat(3e6)}` }) - 2000) < 20);
  assert.ok(estimateTokens({ encrypted_content: 'A'.repeat(6000) }) < 1100);
});

test('more money is set aside when something about the request is not known', () => {
  const rate = { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 2, cacheWriteLong: 4 };
  const about = (model: string) => ({ model, maxTokens: 1000, cache: '5m' as const });
  const exact = reserveFor(about('openai:gpt-6.2-sol'), { tokens: 1000 }, rate);
  assert.ok(reserveFor(about('openai:gpt-6.2-sol'), { tokens: 1000, estimated: true }, rate) > exact);
  // Nothing limits how long this one reasons.
  assert.ok(reserveFor(about('grok:grok-4.7'), { tokens: 1000 }, rate) >= exact + (1000 * 6) / 1e6);
  assert.ok(reserveFor({ ...about('openai:gpt-6.2-sol'), cache: '1h' }, { tokens: 1000 }, rate) > exact);
});

test('DeepSeek costs twice as much in its busy hours, and the higher price is the one set aside', () => {
  const at = (time: string) => new Date(`2026-12-${time}:00Z`);
  const input = (time: string) => deepseek.price('deepseek-flash', at(time))!.input;
  // 21 December 2026 is a Monday.
  for (const [time, busy] of [
    ['21T00:59', false],
    ['21T01:00', true],
    ['21T03:59', true],
    ['21T04:00', false],
    ['21T06:00', true],
    ['21T09:59', true],
    ['21T10:00', false],
    ['25T02:00', true],
    ['26T02:00', false],
    ['27T07:00', false]
  ] as const) {
    assert.equal(isBusy(at(time)), busy, time);
    assert.equal(input(time), busy ? 0.3 : 0.15, time);
  }
  const quiet = deepseek.price('deepseek-v4-pro', at('21T12:00'))!;
  assert.deepEqual([quiet.threshold, quiet.high?.input, quiet.high?.output], [0, 1.32, 3.96]);
});

test('the lists of the providers become the models that can hold a conversation', async () => {
  const list = async (provider: ProviderDefinition, data: object[]) =>
    provider.connect({ fetchImpl: async () => Response.json({ object: 'list', data }) }).models(auth);
  const ids = (names: string[]) => names.map(id => ({ id, object: 'model' }));
  const gpt = await list(
    openai,
    ids([
      'gpt-6.2-sol',
      'gpt-6.2-sol-2026-10-01',
      'gpt-6-luna-2026-05-18',
      'gpt-7-sol',
      'gpt-image-3',
      'gpt-realtime',
      'text-embedding-4',
      'gpt-5.4-mini',
      'gpt-6-sol-search-preview'
    ])
  );
  assert.deepEqual(
    gpt.map(({ id }) => id),
    ['gpt-6.2-sol', 'gpt-6-luna-2026-05-18', 'gpt-7-sol', 'gpt-5.4-mini']
  );
  assert.deepEqual(gpt[2], { id: 'gpt-7-sol', name: 'gpt-7-sol', thinking: { known: false, levels: ['auto'] } });
  const [flash, next] = await list(deepseek, [
    {
      id: 'deepseek-flash',
      name: 'V4.1 Flash',
      context_window: 900000,
      max_output_tokens: 1000,
      input_modalities: ['text', 'image'],
      effort: { supported_levels: ['low', 'high', 'ultra'], default_level: 'high' }
    },
    { id: 'deepseek-v5', name: 'DeepSeek V5' },
    { id: 7 }
  ]);
  assert.deepEqual([flash.name, flash.maxInput, flash.maxOutput, flash.images, flash.pdf], ['DeepSeek Flash', 900000, 1000, true, false]);
  assert.deepEqual(flash.thinking, { known: true, levels: ['auto', 'low', 'high', 'off'], default: 'high' });
  assert.equal(next.name, 'DeepSeek V5');
  const text = { completion_text_token_price: 60000 };
  const models = await list(grok, [
    {
      id: 'grok-4.7',
      context_length: 400000,
      ...text,
      capabilities: { reasoning_effort: ['none', 'low'], default_reasoning_effort: 'none' }
    },
    { id: 'latest', ...text },
    { id: 'grok-imagine-image', image_price: 2 }
  ]);
  assert.deepEqual(
    models.map(({ id, maxInput, thinking }) => [id, maxInput, thinking]),
    [['grok-4.7', 400000, { known: true, levels: ['auto', 'low', 'off'], default: 'off' }]]
  );
  for (const provider of [openai, deepseek, grok]) {
    assert.deepEqual(await provider.connect({ fetchImpl: async () => Response.json({ data: 'nothing' }) }).models(auth), []);
  }
});

// Any JSON at all in the place of an answer: this app does not crash on it, and never runs a tool that was not asked for completely.
const junk = (random: Random, depth = 0): any =>
  random.pick<() => any>([
    () => null,
    () => random.between(-5, 5),
    () => random.pick(['', 'text', 'function_call', 'message', 'reasoning', 'web_search_call', '{"a":']),
    () => true,
    ...(depth < 3
      ? [() => Array.from({ length: random.between(0, 3) }, () => junk(random, depth + 1)), () => strange(random, depth + 1)]
      : [])
  ])();
const fields = [
  'type',
  'id',
  'call_id',
  'name',
  'arguments',
  'status',
  'content',
  'summary',
  'action',
  'sources',
  'annotations',
  'text',
  'url',
  'title',
  'usage',
  'input_tokens_details',
  'page',
  'queries'
];
const strange = (random: Random, depth: number) =>
  Object.fromEntries(Array.from({ length: random.between(0, 5) }, () => [random.pick(fields), junk(random, depth)]));
test('an answer with parts of any form never breaks the app', async () => {
  const check = (client: (events: object[]) => Promise<any>) =>
    fuzz(async random => {
      const output = Array.from({ length: random.between(0, 4) }, () => ({
        type: random.pick(['function_call', 'message', 'reasoning', 'web_search_call', 'other']),
        ...strange(random, 0)
      }));
      const events = [
        { type: 'response.output_item.added', output_index: junk(random), item: junk(random) },
        { type: 'response.output_text.delta', delta: junk(random) },
        ended(output, junk(random))
      ];
      const { content, usage } = await client(events);
      for (const block of content) {
        assert.ok(['thinking', 'text', 'tool_use', 'server_tool_use', 'web_search_tool_result'].includes(block.type));
        if (block.type === 'tool_use') {
          assert.ok(typeof block.id === 'string' && block.name && typeof block.input === 'object' && block.input);
        }
        if (block.type === 'text') assert.ok(typeof block.text === 'string');
      }
      for (const amount of [usage.input_tokens ?? 0, usage.output_tokens ?? 0]) assert.ok(Number.isFinite(amount) && amount >= 0);
    }, 500);
  await check(async events => (await send(openai, {}, events)).result);
  // The same check notices a reader that trusts what it gets.
  await assert.rejects(
    check(async events => ({ content: (events.at(-1) as any).response.output, usage: {} })),
    /FUZZ_SEED=\d+/
  );
});
