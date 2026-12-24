// What only Claude's API does: its addresses, headers, and the names of its fields. Everything that all providers have in common is
// in providers.test.ts.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import test from 'node:test';
import { API_VERSION, AnthropicClient } from '../src/providers/anthropic/client.ts';
import { catalogue, fromList, type ListedModel } from '../src/providers/anthropic/models.ts';
import * as requestModule from '../src/providers/anthropic/request.ts';
import { describeFrom } from '../src/providers/catalogue.ts';
import { loosely } from './support/app.ts';

const { betasFor, countBody, messageBody, BINDING_BETA, CONTEXT_BETA, THINKING_COUNT_BETA } = loosely(requestModule);
const auth = { key: 'test-key-only', workspace: 'wrkspc_test' };
const user = (text: string) => ({ role: 'user', content: [{ type: 'text', text }] });
const body = (more = {}) => messageBody({ model: 'claude-sonnet-5-5', maxTokens: 4096, messages: [user('hello')], ...more });
const thinking = (more: object) => {
  const { thinking, output_config } = body(more);
  return { ...(thinking ? { thinking } : {}), ...(output_config ? { output_config } : {}) };
};

test('models, counting, and messages use the documented addresses and headers', async () => {
  const requests: any[] = [];
  const client = new AnthropicClient(async (url, options) => {
    requests.push({ url, ...options });
    if (url.includes('/models')) {
      return Response.json(
        url.includes('after_id=')
          ? {
              data: [
                { id: 'model-2', display_name: 'Two', lifecycle: 'active' },
                { id: 'model-0', display_name: 'Gone', lifecycle: 'retired' }
              ],
              has_more: false
            }
          : { data: [{ id: 'model-1', display_name: 'One', lifecycle: 'active' }], has_more: true, last_id: 'model-1' }
      );
    }
    if (url.endsWith('/count_tokens')) return Response.json({ input_tokens: 101 });
    return new Response('data: {"type":"message_start","message":{"usage":{}}}\n\ndata: {"type":"message_stop"}\n\n');
  });
  assert.deepEqual(
    (await client.models(auth)).map(model => [model.id, model.name]),
    [
      ['model-1', 'One'],
      ['model-2', 'Two']
    ]
  );
  const request: any = { model: 'claude-sonnet-5-5', messages: [user('hello')], maxTokens: 128 };
  assert.deepEqual(await client.count(request, auth), { tokens: 101 });
  await client.message(request, auth, {});
  const base = 'https://api.anthropic.com/v1';
  assert.deepEqual(
    requests.map(sent => `${sent.method} ${sent.url}`),
    [
      `GET ${base}/models?limit=100`,
      `GET ${base}/models?limit=100&after_id=model-1`,
      `POST ${base}/messages/count_tokens`,
      `POST ${base}/messages`
    ]
  );
  assert.equal(JSON.parse(requests[3].body).stream, true);
  assert.equal(JSON.parse(requests[2].body).stream, undefined);
  for (const { headers } of requests) {
    assert.deepEqual(
      [headers['x-api-key'], headers['anthropic-workspace-id'], headers['anthropic-version']],
      [auth.key, auth.workspace, API_VERSION]
    );
  }
});

test('what an answer holds but the API would refuse is left out of the request', () => {
  const search = (id: string, more = {}): any => [
    { type: 'server_tool_use', id, name: 'web_search', input: { query: 'x' } },
    {
      type: 'web_search_tool_result',
      tool_use_id: id,
      content: [{ type: 'web_search_result', url: 'https://example.com', title: 'Example', ...more }]
    }
  ];
  const messages: any[] = [
    user('One'),
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'Unsigned.' }] },
    user('Two'),
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '', signature: 'signed' },
        ...search('a', { encrypted_content: 'e' }),
        ...search('b'),
        { type: 'server_tool_use', id: 'c', name: 'web_search', input: {} },
        { type: 'text', text: 'Found.' }
      ]
    }
  ];
  const kept = (list: any[]) =>
    (body({ messages: list }).messages as any[]).map(({ content }) =>
      content.map((block: any) => block.id ?? block.tool_use_id ?? block.signature ?? block.text)
    );
  // The search in the last answer may still be waiting for its result.
  assert.deepEqual(kept(messages), [['One'], ['Two'], ['signed', 'a', 'a', 'c', 'Found.']]);
  assert.deepEqual(kept([...messages, user('Three')]), [['One'], ['Two'], ['signed', 'a', 'a', 'Found.'], ['Three']]);
});

test('only the listed addresses can be reached, and nothing else leaves this computer', async () => {
  let calls = 0;
  const { api } = new AnthropicClient(async () => {
    calls++;
    return Response.json({});
  });
  for (const [path, sent] of [
    ['/feedback', { text: 'private content' }],
    ['/files', { text: 'private file' }],
    ['/messages/batches'],
    ['/messages/batches?after_id=x', {}],
    ['/messages/batches/msgbatch_1/cancel', {}],
    ['/messages/batches/msgbatch_1', {}],
    ['/messages/batches/../../feedback', {}],
    ['/models?training=true'],
    ['/messages?feedback=true', {}],
    ['/messages#unexpected', {}],
    ['/../feedback', {}],
    ['https://other.example/messages', {}],
    ['//other.example/v1/messages', {}],
    ['/models', { consent: true }],
    ['/messages']
  ] as [string, object?][]) {
    await assert.rejects(api.request(path, { ...auth, body: sent }), /blocked by the app privacy policy/, path);
  }
  assert.equal(calls, 0);
});

test('the bundled models match the list the API gave', async () => {
  const list: ListedModel[] = JSON.parse(await fs.readFile(new URL('fixtures/anthropic-models.json', import.meta.url), 'utf8'));
  assert.ok(list.length > 10);
  for (const listed of list) {
    const { price, ...known } =
      catalogue[listed.id] ?? Object.entries(catalogue).find(([id]) => listed.id.startsWith(id))?.[1] ?? ({} as any);
    assert.deepEqual(fromList(listed), { id: listed.id, ...known });
  }
});

test('the list decides about a model that this version does not know', () => {
  const on = { supported: true };
  const off = { supported: false };
  const listed = {
    id: 'claude-next-7',
    display_name: 'Claude Next 7',
    max_tokens: 9000,
    max_input_tokens: 500000,
    capabilities: {
      thinking: { supported: true, types: { adaptive: on, disabled: off } },
      effort: { supported: true, low: on, high: on, max: off },
      image_input: on,
      pdf_input: off
    }
  };
  assert.deepEqual(fromList(listed), {
    id: 'claude-next-7',
    name: 'Claude Next 7',
    maxInput: 500000,
    maxOutput: 9000,
    images: true,
    pdf: false,
    thinking: { known: true, default: undefined, levels: ['auto', 'low', 'high'] }
  });
  assert.deepEqual(fromList({ id: 'bare' }).thinking, describeFrom({}, 'bare').thinking);
});

test('thinking levels become an effort, a mode, or for older models a budget within the output limit', () => {
  const adaptive = { type: 'adaptive', display: 'summarized' };
  assert.deepEqual(thinking({}), { thinking: adaptive });
  assert.deepEqual(thinking({ thinking: 'auto' }), { thinking: adaptive });
  // A model that does not think unless it is asked to stays that way.
  assert.deepEqual(thinking({ model: 'claude-opus-4-8' }), {});
  assert.deepEqual(thinking({ model: 'a-model-of-the-future' }), {});
  assert.deepEqual(thinking({ thinking: 'max' }), { thinking: adaptive, output_config: { effort: 'max' } });
  assert.deepEqual(thinking({ thinking: 'between_tools', dropStaleReasoning: true }), { thinking: { type: 'between_tools' } });
  assert.deepEqual(thinking({ model: 'claude-opus-4-6', thinking: 'off' }), { thinking: { type: 'disabled' } });
  for (const [level, maxTokens, budget_tokens] of [
    ['low', 4096, 1024],
    ['medium', 4096, 2048],
    ['high', 4096, 3072],
    ['high', 2048, 1536]
  ]) {
    assert.deepEqual(thinking({ model: 'claude-haiku-4-5', thinking: level, maxTokens }), {
      thinking: { type: 'enabled', budget_tokens, display: 'summarized' }
    });
  }
  assert.deepEqual(thinking({ model: 'claude-opus-4-5-20251101', thinking: 'low' }).output_config, { effort: 'low' });
});

test('stale reasoning can be dropped by the API without switching thinking on where it was off', () => {
  const block_binding = { prefix_mismatch_behavior: 'drop_block' };
  assert.deepEqual(thinking({ thinking: 'high', dropStaleReasoning: true }).thinking, {
    type: 'adaptive',
    display: 'summarized',
    block_binding
  });
  assert.deepEqual(thinking({ dropStaleReasoning: true }), { thinking: { type: 'adaptive', display: 'summarized', block_binding } });
  assert.deepEqual(thinking({ model: 'claude-opus-4-8', dropStaleReasoning: true }), {});
});

test('cache markers cover the system prompt and the last two request boundaries without touching the conversation', () => {
  const thought = { type: 'thinking', thinking: '', signature: 'sig' };
  const messages = [
    user('one'),
    { role: 'assistant', content: [thought, { type: 'tool_use', id: 'a', name: 'list_files', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: '[]' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'two' }, thought] },
    user('three')
  ];
  const original = structuredClone(messages);
  const marked = body({ system: 'System text', messages, cache: '5m' });
  assert.deepEqual(messages, original);
  assert.deepEqual(marked.system, [{ type: 'text', text: 'System text', cache_control: { type: 'ephemeral' } }]);
  assert.deepEqual(
    marked.messages.flatMap((message, index) => (message.content.some(block => block.cache_control) ? [index] : [])),
    [2, 4]
  );
  // Reasoning in the last place is skipped in favor of the block in front of it, because it cannot carry a marker.
  const ending = body({ messages: messages.slice(0, 4), cache: '5m' }).messages[3].content;
  assert.equal(ending[0].cache_control.type, 'ephemeral');
  assert.equal(ending[1].cache_control, undefined);
  assert.deepEqual(body({ messages, cache: '1h' }).messages[4].content[0].cache_control, { type: 'ephemeral', ttl: '1h' });
  assert.ok(!JSON.stringify(body({ system: 'System text', messages, cache: 'off' })).includes('cache_control'));
  // The API refuses a marker on an empty text.
  assert.ok(!JSON.stringify(body({ messages: [user('  ')], cache: '5m' })).includes('cache_control'));
});

test('old tool results are left out from the given size on, except those the app names', () => {
  const [edit] = body({ trimToolResults: { from: 60000, keep: ['update_plan'] } }).context_management.edits;
  assert.deepEqual(edit, {
    type: 'clear_tool_uses_20250919',
    trigger: { type: 'input_tokens', value: 60000 },
    keep: { type: 'tool_uses', value: 4 },
    clear_at_least: { type: 'input_tokens', value: 15000 },
    exclude_tools: ['update_plan']
  });
});

test('web access adds search and page reading, which token counting leaves out together with cache markers', () => {
  const tool = { name: 'list_files', description: '', input_schema: { type: 'object' } };
  const request = {
    model: 'claude-sonnet-5-5',
    maxTokens: 4096,
    system: 'System text',
    messages: [user('hello')],
    tools: [tool],
    web: { searches: 3, pages: 5, pageTokens: 40000 },
    cache: '5m',
    thinking: 'high'
  };
  assert.deepEqual(messageBody(request).tools, [
    tool,
    { type: 'web_search_20250305', name: 'web_search', max_uses: 3 },
    { type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 5, max_content_tokens: 40000 }
  ]);
  assert.deepEqual(countBody(request), {
    model: 'claude-sonnet-5-5',
    system: 'System text',
    tools: [tool],
    thinking: { type: 'adaptive', display: 'summarized' },
    output_config: { effort: 'high' },
    messages: request.messages
  });
});

test('beta features in a request are named in the anthropic-beta header, and nothing else is', async () => {
  const seen: (string | undefined)[] = [];
  const client = new AnthropicClient(async (_url, options) => {
    seen.push((options.headers as any)['anthropic-beta']);
    return Response.json({ input_tokens: 1 });
  });
  const request: any = { model: 'claude-sonnet-5-5', maxTokens: 4096, messages: [user('hello')] };
  const trimToolResults = { from: 60000, keep: [] };
  await client.count(request, auth);
  await client.count({ ...request, trimToolResults }, auth);
  await client.count({ ...request, trimToolResults, dropStaleReasoning: true }, auth);
  assert.deepEqual(seen, [undefined, CONTEXT_BETA, `${CONTEXT_BETA},${BINDING_BETA}`]);
  // Only an answer that streams can report how far the reasoning is.
  assert.deepEqual(betasFor({ ...body(), stream: true }), [THINKING_COUNT_BETA]);
  assert.deepEqual(betasFor({ ...body({ thinking: 'between_tools' }), stream: true }), []);
});

const answer = (events: object[], handlers = {}): Promise<any> =>
  new AnthropicClient(
    async () => new Response([...events, { type: 'message_stop' }].map(event => `data: ${JSON.stringify(event)}\n\n`).join(''))
  ).message({ model: 'claude-opus-5-6', maxTokens: 4096, messages: [] }, auth, handlers);

test('reasoning is counted while nothing of it is shown, and hidden reasoning is not damaged by the count', async () => {
  const delta = (index: number, more: object) => ({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', ...more } });
  let tokens = 0;
  let shown = '';
  const { content } = await answer(
    [
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
      delta(0, { thinking: '', estimated_tokens: 150 }),
      delta(0, { thinking: '', estimated_tokens: null }),
      delta(0, { thinking: '', estimated_tokens: 90 }),
      delta(0, { thinking: 'The summary.' }),
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'opaque' } },
      delta(1, { estimated_tokens: 60 }),
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 300 } }
    ],
    {
      thinkingTokens: count => {
        tokens += count;
      },
      thinking: text => {
        shown += text;
      }
    }
  );
  assert.equal(tokens, 300);
  assert.equal(shown, 'The summary.');
  assert.deepEqual(content, [
    { type: 'thinking', thinking: 'The summary.', signature: 'sig' },
    { type: 'redacted_thinking', data: 'opaque' }
  ]);
});

test('a refusal is free only before any output, and only in the categories that are not billed', async () => {
  const refuse = (stop_details: object | null, output_tokens = 0, events: object[] = []) =>
    answer([
      { type: 'message_start', message: { usage: { input_tokens: 400, output_tokens: 1 } } },
      ...events,
      { type: 'message_delta', delta: { stop_reason: 'refusal', stop_details }, usage: { output_tokens } }
    ]);
  for (const category of ['cyber', 'cryptanalysis', 'general_harms', null]) {
    assert.equal((await refuse({ type: 'refusal', category, explanation: null })).cost, 0, String(category));
  }
  assert.equal((await refuse(null)).cost, 0);
  // Without a cost of its own, a request is billed at its tokens. That is also the safe reading of a category nobody has heard of.
  for (const category of ['bio', 'frontier_llm', 'reasoning_extraction', 'a_new_one']) {
    assert.equal((await refuse({ type: 'refusal', category })).cost, undefined, category);
  }
  const text = [
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'First' } }
  ];
  assert.equal((await refuse({ type: 'refusal', category: 'cyber' }, 5, text)).cost, undefined);
  assert.deepEqual((await refuse({ type: 'refusal', category: 'cyber', explanation: 'Because.' })).refusal, { explanation: 'Because.' });
  assert.deepEqual((await refuse({ type: 'refusal', category: 'reasoning_extraction', explanation: null })).refusal, { rephrase: true });
});

test('an error says what the user can do about it, after the words of the API', async () => {
  const fail = (status: number, message: string) =>
    new AnthropicClient(async () => Response.json({ type: 'error', error: { type: 'x', message } }, { status })).count(
      { model: 'claude-opus-5-6', maxTokens: 1, messages: [] },
      auth
    );
  await assert.rejects(
    fail(400, 'Your credit balance is too low to access the Anthropic API.'),
    /^ProviderError: Anthropic: Your credit balance is too low .* \[400\] Nothing was charged\. Add credit to your account at https:\/\/platform\.claude\.com, then try again\.$/
  );
  await assert.rejects(fail(529, 'Overloaded'), /problem at Anthropic, not on your computer/);
  await assert.rejects(fail(400, 'max_tokens: must be greater than 0'), /greater than 0 \[400\]$/);
});

test('searches and hidden reasoning keep what the API needs to read them again', async () => {
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: 100, server_tool_use: { web_search_requests: 0 } } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'redacted_thinking', data: 'opaque-data' } },
    { type: 'content_block_start', index: 1, content_block: { type: 'server_tool_use', id: 'srv', name: 'web_search', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"query":"claude"}' } },
    {
      type: 'content_block_start',
      index: 2,
      content_block: {
        type: 'web_search_tool_result',
        tool_use_id: 'srv',
        content: [{ type: 'web_search_result', url: 'https://example.com', title: 'Example', encrypted_content: 'opaque' }]
      }
    },
    { type: 'content_block_start', index: 3, content_block: { type: 'server_tool_use', id: 'page', name: 'web_fetch', input: {} } },
    {
      type: 'message_delta',
      delta: { stop_reason: 'pause_turn' },
      usage: { output_tokens: 5, server_tool_use: { web_search_requests: 1 } }
    },
    { type: 'message_stop' }
  ];
  const client = new AnthropicClient(async () => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')));
  const used: string[] = [];
  const result: any = await client.message({ model: 'claude-sonnet-5-5', maxTokens: 4096, messages: [] }, auth, {
    webTool: kind => {
      used.push(kind);
    }
  });
  assert.deepEqual(used, ['search', 'page']);
  assert.deepEqual(result.content[0], { type: 'redacted_thinking', data: 'opaque-data' });
  assert.deepEqual(result.content[1].input, { query: 'claude' });
  assert.equal(result.content[2].content[0].encrypted_content, 'opaque');
  assert.equal(result.usage.server_tool_use.web_search_requests, 1);
  assert.equal(result.stop_reason, 'pause_turn');
});

test('a batch is created, watched, and read at the documented addresses', async () => {
  const calls: any[] = [];
  const { batches } = new AnthropicClient(async (url, options) => {
    calls.push([options.method, url, options.body && JSON.parse(String(options.body))]);
    if (url.endsWith('/results')) {
      return new Response(
        [
          {
            custom_id: 'f0',
            result: {
              type: 'succeeded',
              message: { content: [{ type: 'text', text: 'Fine.' }], usage: { input_tokens: 5 }, stop_reason: 'end_turn' }
            }
          },
          {
            custom_id: 'f3',
            result: {
              type: 'succeeded',
              message: {
                content: [],
                usage: { input_tokens: 5, output_tokens: 0 },
                stop_reason: 'refusal',
                stop_details: { type: 'refusal', category: 'cyber', explanation: 'Because.' }
              }
            }
          },
          {
            custom_id: 'f1',
            result: { type: 'errored', error: { type: 'error', error: { type: 'invalid_request_error', message: 'Too long' } } }
          },
          { custom_id: 'f2', result: { type: 'expired' } }
        ]
          .map(line => `${JSON.stringify(line)}\n`)
          .join('')
      );
    }
    return Response.json({ id: 'msgbatch_1', processing_status: 'in_progress', request_counts: { processing: 3 } });
  });
  const request: any = { model: 'claude-sonnet-5-5', maxTokens: 4096, messages: [user('hello')] };
  assert.equal(await batches.create([{ id: 'f0', request }], auth), 'msgbatch_1');
  assert.deepEqual(await batches.status('msgbatch_1', auth, 1), { ended: false, counts: { processing: 3 } });
  assert.deepEqual(await batches.results('msgbatch_1', auth), [
    { id: 'f0', result: { content: [{ type: 'text', text: 'Fine.' }], usage: { input_tokens: 5 }, stop_reason: 'end_turn' } },
    {
      id: 'f3',
      result: {
        content: [],
        usage: { input_tokens: 5, output_tokens: 0 },
        stop_reason: 'refusal',
        refusal: { explanation: 'Because.' },
        cost: 0
      }
    },
    { id: 'f1', failure: 'Too long' },
    { id: 'f2', failure: 'expired' }
  ]);
  const base = 'https://api.anthropic.com/v1/messages/batches';
  assert.deepEqual(calls, [
    ['POST', base, { requests: [{ custom_id: 'f0', params: messageBody(request) }] }],
    ['GET', `${base}/msgbatch_1`, undefined],
    ['GET', `${base}/msgbatch_1/results`, undefined]
  ]);
  await assert.rejects(batches.status('../../feedback', auth, 1), /blocked by the app privacy policy/);
  assert.equal(calls.length, 3);
});
