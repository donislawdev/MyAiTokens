// The batches of every provider that has them, against answers written after its documentation. What the app makes of a batch is in
// batch.test.ts, and the addresses of Claude's are in anthropic.test.ts.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { BatchRequest, FetchLike } from '../src/providers/contract.ts';
import { ProviderError } from '../src/providers/errors.ts';
import { onlineProviders, providers } from '../src/providers/registry.ts';
import { fuzz, type Random } from './support/random.ts';
import { ended, textItem } from './support/samples.ts';

const auth = { key: 'test-key-only', workspace: '' };
const request = (model: string, id = 'f0', more = {}): BatchRequest => ({
  id,
  request: {
    model,
    maxTokens: 4096,
    system: 'Review it.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'żółw' }] }],
    ...more
  }
});
function providerOf(id: string) {
  const provider = providers.find(one => one.id === id);
  assert.ok(provider, id);
  return provider;
}
interface Sent {
  method: string;
  path: string;
  body: any;
  headers: Record<string, string>;
}
// The batches of a provider whose API answers with what `answer` gives for an address: an object, a text, or an error.
function batchesOf(id: string, answer: (sent: Sent) => unknown) {
  const sent: Sent[] = [];
  const fetchImpl: FetchLike = async (url, { method = '', body, headers }) => {
    const { pathname, search } = new URL(url);
    const one = {
      method,
      path: pathname + search,
      headers: headers as Record<string, string>,
      body: body instanceof FormData ? body : body && JSON.parse(String(body))
    };
    sent.push(one);
    const said = answer(one);
    if (said instanceof Error) throw said;
    if (said instanceof Response) return said;
    return typeof said === 'string' ? new Response(said) : Response.json(said);
  };
  const { batches } = providerOf(id).connect({ fetchImpl });
  assert.ok(batches, id);
  return { sent, batches };
}
const lines = (entries: unknown[]) => entries.map(entry => `${JSON.stringify(entry)}\n`).join('');
const refusal = (status: number, message: string) => Response.json({ error: { message } }, { status });
const reply = (text: string, input = 1000, output = 200) =>
  ended([textItem(text)], { input_tokens: input, output_tokens: output, output_tokens_details: { reasoning_tokens: 50 } }).response;

test('OpenAI gets the requests as a file that it deletes on its own, and answers with one file or two', async () => {
  let batch: object = { id: 'batch_1', status: 'validating', output_file_id: null, error_file_id: null, errors: null };
  const { batches, sent } = batchesOf('openai', ({ path }) => {
    if (path === '/v1/files') return { id: 'file-in', object: 'file' };
    if (path === '/v1/files/file-out/content') {
      return lines([
        { id: 'r2', custom_id: 'f1', response: { status_code: 200, request_id: 'q', body: reply('Two.') }, error: null },
        { id: 'r1', custom_id: 'f0', response: { status_code: 200, request_id: 'q', body: reply('One.') }, error: null }
      ]);
    }
    if (path === '/v1/files/file-bad/content') {
      return lines([
        { id: 'r3', custom_id: 'f2', response: null, error: { code: 'batch_expired', message: 'This request could not be executed.' } },
        { id: 'r4', custom_id: 'f3', response: { status_code: 400, body: { error: { message: 'Too long.' } } }, error: null },
        { id: 'r5', custom_id: 'f4', response: { status_code: 500, body: null }, error: null }
      ]);
    }
    return batch;
  });
  const model = 'gpt-6.2-sol';
  assert.equal(await batches.create([request(model), request(model, 'f1', { thinking: 'low' })], auth), 'batch_1');
  const [upload, order] = sent;
  assert.deepEqual([upload.method, upload.path, order.method, order.path], ['POST', '/v1/files', 'POST', '/v1/batches']);
  // The form writes its own type, with the line between its fields. Another one would make it unreadable.
  assert.equal(upload.headers['content-type'], undefined);
  assert.equal(upload.headers.authorization, 'Bearer test-key-only');
  assert.deepEqual([...upload.body.keys()], ['purpose', 'expires_after[anchor]', 'expires_after[seconds]', 'file']);
  assert.equal(upload.body.get('purpose'), 'batch');
  assert.equal(upload.body.get('expires_after[seconds]'), String(2 * 24 * 3600));
  const file = (await upload.body.get('file').text()).trimEnd().split('\n').map(JSON.parse);
  assert.deepEqual(file[0], {
    custom_id: 'f0',
    method: 'POST',
    url: '/v1/responses',
    body: {
      model,
      input: [
        { role: 'developer', content: 'Review it.' },
        { role: 'user', content: [{ type: 'input_text', text: 'żółw' }] }
      ],
      max_output_tokens: 4096,
      store: false,
      prompt_cache_options: { mode: 'explicit' }
    }
  });
  assert.deepEqual(file[1].body.reasoning, { effort: 'low' });
  assert.deepEqual(order.body, { input_file_id: 'file-in', endpoint: '/v1/responses', completion_window: '24h' });

  assert.deepEqual(await batches.status('batch_1', auth, 2), { ended: false });
  batch = { ...batch, status: 'finalizing', request_counts: { total: 5, completed: 2, failed: 3 } };
  assert.deepEqual(await batches.status('batch_1', auth, 5), { ended: false, counts: { total: 5, completed: 2, failed: 3 } });
  batch = { ...batch, status: 'expired', output_file_id: 'file-out', error_file_id: 'file-bad' };
  assert.deepEqual(await batches.status('batch_1', auth, 5), {
    ended: true,
    counts: { total: 5, completed: 2, failed: 3 },
    problem: 'OpenAI did not get to it within a day'
  });
  const answers = await batches.results('batch_1', auth);
  assert.deepEqual(
    answers.map(answer => ('result' in answer ? [answer.id, answer.result.stop_reason, answer.result.usage] : [answer.id, answer.failure])),
    [
      ['f1', 'end_turn', { input_tokens: 1000, output_tokens: 200, output_tokens_details: { thinking_tokens: 50 } }],
      ['f0', 'end_turn', { input_tokens: 1000, output_tokens: 200, output_tokens_details: { thinking_tokens: 50 } }],
      ['f2', 'This request could not be executed.'],
      ['f3', 'Too long.'],
      ['f4', 'OpenAI answered with error 500']
    ]
  );
  assert.equal((answers[1] as any).result.content[0].text, 'One.');

  // Refused as a whole, before anything ran.
  batch = { id: 'batch_1', status: 'failed', errors: { data: [{ message: 'Enqueued token limit reached.' }, { code: 'x' }] } };
  assert.deepEqual(await batches.status('batch_1', auth, 5), { ended: true, problem: 'OpenAI: Enqueued token limit reached.' });
  assert.deepEqual(await batches.results('batch_1', auth), []);
  // It says that answers exist, and not where. They were paid for, so this is no end.
  batch = { id: 'batch_1', status: 'completed', request_counts: { completed: 2 } };
  await assert.rejects(batches.results('batch_1', auth), /sent an answer that could not be read/);
});

test('xAI reads the file only after it made the batch, so a batch without waiting requests can still be unfinished', async () => {
  const state = { num_requests: 0, num_pending: 0, num_success: 0, num_error: 0, num_cancelled: 0 };
  let batch: object = { batch_id: 'batch_1', name: 'x', expire_time: '2999-01-01T00:00:00Z', cancel_time: null, state };
  const { batches, sent } = batchesOf('grok', ({ path }) => (path === '/v1/files' ? { id: 'file_in' } : batch));
  assert.equal(await batches.create([request('grok-4.7')], auth), 'batch_1');
  assert.deepEqual(sent[1].body, { name: 'My AI Tokens', input_file_id: 'file_in' });
  const [line] = (await sent[0].body.get('file').text()).trimEnd().split('\n').map(JSON.parse);
  assert.deepEqual([line.custom_id, line.url, line.body.model, line.body.stream], ['f0', '/v1/responses', 'grok-4.7', undefined]);
  // Its upload wants to know in front of the file how long the file stays.
  assert.deepEqual([...sent[0].body.keys()].at(-1), 'file');

  const status = async (more: object, about = {}) => {
    batch = { ...batch, ...about, state: { ...state, ...more } };
    const { ended: over, problem } = await batches.status('batch_1', auth, 7);
    return [over, problem];
  };
  // Nothing waits here, because the file was not read yet, or only a part of it.
  assert.deepEqual(await status({}), [false, undefined]);
  assert.deepEqual(await status({ num_requests: 3, num_success: 3 }), [false, undefined]);
  assert.deepEqual(await status({ num_requests: 7, num_pending: 1, num_success: 6 }), [false, undefined]);
  assert.deepEqual(await status({ num_requests: 7, num_success: 5, num_error: 2 }), [true, undefined]);
  assert.deepEqual(await status({}, { cancel_time: '2026-12-24', cancel_by_xai_message: 'Line 3 is invalid.' }), [
    true,
    'xAI: Line 3 is invalid.'
  ]);
  const late = { cancel_time: null, cancel_by_xai_message: null, expire_time: '2026-01-01' };
  assert.deepEqual(await status({ num_requests: 7, num_pending: 7 }, late), [true, 'xAI did not get to it in time']);
});

// From the reference: the reasoning is not part of completion_tokens, only of the total.
const completion = {
  object: 'chat.completion',
  choices: [{ index: 0, message: { role: 'assistant', content: 'Fine.', refusal: null }, finish_reason: 'stop' }],
  usage: {
    prompt_tokens: 706,
    completion_tokens: 22,
    total_tokens: 827,
    prompt_tokens_details: { cached_tokens: 679 },
    completion_tokens_details: { reasoning_tokens: 99 },
    cost_in_usd_ticks: 12300000
  }
};
const cut = { ...completion, choices: [{ message: { content: 'Fi' }, finish_reason: 'length' }], usage: { prompt_tokens: 5 } };
const no = { ...completion, choices: [{ message: { content: null, refusal: 'I cannot help.' }, finish_reason: 'stop' }], usage: {} };
const pages: Record<string, object> = {
  '/v1/batches/batch_1/results?limit=100': {
    results: [
      { batch_request_id: 'f0', batch_result: { response: { chat_get_completion: completion } } },
      { batch_request_id: 'f1', batch_result: { error: 'The model is busy.' } }
    ],
    pagination_token: 'a/b='
  },
  '/v1/batches/batch_1/results?limit=100&pagination_token=a%2Fb%3D': {
    results: [
      { batch_request_id: 'f2', batch_result: { response: { chat_get_completion: cut } } },
      { batch_request_id: 'f3', batch_result: { response: { chat_get_completion: no } } },
      { batch_request_id: 'f4', batch_result: { response: { responses: reply('New form.') } } },
      { batch_request_id: 'f5', error_message: 'Not accepted.' },
      { batch_request_id: 'f6', batch_result: { response: 'unknown' } }
    ],
    pagination_token: null
  }
};
test('xAI answers page by page, and says what each request cost', async () => {
  const { batches } = batchesOf('grok', ({ path }) => pages[path]);
  const answers = await batches.results('batch_1', auth);
  assert.deepEqual(answers.slice(0, 4), [
    {
      id: 'f0',
      result: {
        content: [{ type: 'text', text: 'Fine.' }],
        usage: {
          input_tokens: 27,
          cache_read_input_tokens: 679,
          output_tokens: 121,
          output_tokens_details: { thinking_tokens: 99 }
        },
        stop_reason: 'end_turn',
        cost: 0.00123
      }
    },
    { id: 'f1', failure: 'The model is busy.' },
    {
      id: 'f2',
      result: { content: [{ type: 'text', text: 'Fi' }], usage: { input_tokens: 5, output_tokens: 0 }, stop_reason: 'max_tokens' }
    },
    {
      id: 'f3',
      result: {
        content: [],
        usage: { input_tokens: 0, output_tokens: 0 },
        stop_reason: 'refusal',
        refusal: { explanation: 'I cannot help.' }
      }
    }
  ]);
  assert.equal((answers[4] as any).result.content[0].text, 'New form.');
  assert.deepEqual(answers.slice(5), [
    { id: 'f5', failure: 'Not accepted.' },
    { id: 'f6', failure: 'xAI gave no answer' }
  ]);
  // Paid for, in a form that this version does not know. And a list that never ends.
  const unknown = batchesOf('grok', () => ({
    results: [{ batch_request_id: 'f0', batch_result: { response: { new_api: { a: 1 } } } }]
  }));
  await assert.rejects(unknown.batches.results('batch_1', auth), /sent an answer that could not be read/);
  const endless = batchesOf('grok', () => ({ results: [], pagination_token: 'again' }));
  await assert.rejects(endless.batches.results('batch_1', auth), /sent an answer that could not be read/);
  assert.equal(endless.sent.length, 100);
});

test('Google gets all requests at once in the form of its older API', async () => {
  const { batches, sent } = batchesOf('gemini', () => ({ name: 'batches/abc-1' }));
  const asked = [request('gemini-helium'), request('gemini-helium', 'f1', { thinking: 'low' })];
  assert.equal(await batches.create(asked, auth), 'abc-1');
  assert.equal(sent[0].path, '/v1beta/models/gemini-helium:batchGenerateContent');
  assert.equal(sent[0].headers['x-goog-api-key'], 'test-key-only');
  const whole = {
    contents: [{ role: 'user', parts: [{ text: 'żółw' }] }],
    systemInstruction: { parts: [{ text: 'Review it.' }] },
    generationConfig: { maxOutputTokens: 4096 }
  };
  assert.deepEqual(sent[0].body, {
    batch: {
      model: 'models/gemini-helium',
      displayName: 'My AI Tokens',
      inputConfig: {
        requests: {
          requests: [
            { request: whole, metadata: { key: 'f0' } },
            {
              request: { ...whole, generationConfig: { maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: 'LOW' } } },
              metadata: { key: 'f1' }
            }
          ]
        }
      }
    }
  });
  // A picture has no place there, and nothing may get lost without a word.
  const picture = [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } }] }];
  await assert.rejects(batches.create([request('gemini-helium', 'f0', { messages: picture })], auth), /can only hold text/);
});

test('Google answers under the names that the requests had, wherever it puts the answers', async () => {
  const content = (text: string, finishReason: string, more = {}) => ({
    candidates: [{ content: { role: 'model', parts: [{ text: 'Hm.', thought: true }, { text }] }, finishReason, ...more }],
    usageMetadata: { promptTokenCount: 5000, cachedContentTokenCount: 4096, candidatesTokenCount: 200, thoughtsTokenCount: 300 }
  });
  const usage = {
    input_tokens: 904,
    output_tokens: 500,
    cache_read_input_tokens: 4096,
    output_tokens_details: { thinking_tokens: 300 }
  };
  const inlinedResponses = [
    { response: content('One.', 'STOP'), metadata: { key: 'f0' } },
    { response: content('Tw', 'MAX_TOKENS'), metadata: { key: 'f1' } },
    { response: content('', 'SAFETY', { finishMessage: 'It was stopped.' }), metadata: { key: 'f2' } },
    { response: { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }, metadata: { key: 'f3' } },
    { error: { code: 13, message: 'Internal error.' }, metadata: { key: 'f4' } },
    { response: content('What?', 'SOMETHING_NEW'), metadata: { key: 'f5' } }
  ];
  const metadata = {
    model: 'models/gemini-helium',
    state: 'BATCH_STATE_RUNNING',
    batchStats: { requestCount: '6', successfulRequestCount: '1', pendingRequestCount: '5' }
  };
  let batch: object = { name: 'batches/abc-1', metadata };
  const { batches, sent } = batchesOf('gemini', () => batch);
  const counts = { total: 6, completed: 1, failed: 0, pending: 5 };
  assert.deepEqual(await batches.status('abc-1', auth, 6), { ended: false, counts });
  assert.equal(sent.at(-1)?.path, '/v1beta/batches/abc-1');
  const expected = [
    { id: 'f0', result: { content: [{ type: 'text', text: 'One.' }], usage, stop_reason: 'end_turn' } },
    { id: 'f1', result: { content: [{ type: 'text', text: 'Tw' }], usage, stop_reason: 'max_tokens' } },
    { id: 'f2', result: { content: [], usage, stop_reason: 'refusal', refusal: { explanation: 'It was stopped.' } } },
    {
      id: 'f3',
      result: {
        content: [],
        usage: { input_tokens: 0, output_tokens: 0 },
        stop_reason: 'refusal',
        refusal: { explanation: 'prohibited content' }
      }
    },
    { id: 'f4', failure: 'Internal error.' },
    { id: 'f5', result: { content: [{ type: 'text', text: 'What?' }], usage, stop_reason: null } }
  ];
  // The guide and the reference name the states differently, and put the answers in different places.
  for (const [state, response] of [
    ['JOB_STATE_SUCCEEDED', { inlinedResponses }],
    ['JOB_STATE_SUCCEEDED', { inlinedResponses: { inlinedResponses } }],
    ['BATCH_STATE_SUCCEEDED', { output: { inlinedResponses: { inlinedResponses } } }]
  ] as const) {
    batch = { name: 'batches/abc-1', done: true, metadata: { ...metadata, state }, response };
    assert.deepEqual(await batches.status('abc-1', auth, 6), { ended: true, counts });
    assert.deepEqual(await batches.results('abc-1', auth), expected);
  }
  // This model does not make what it reads again cheaper in a batch.
  batch = { ...batch, metadata: { ...metadata, model: 'models/gemini-3.1-pro-preview', state: 'BATCH_STATE_SUCCEEDED' } };
  assert.equal(((await batches.results('abc-1', auth))[0] as any).result.usage.input_tokens, 5000);

  batch = { done: true, metadata: { ...metadata, state: 'BATCH_STATE_EXPIRED' } };
  assert.equal((await batches.status('abc-1', auth, 6)).problem, 'Google did not get to it within two days');
  assert.deepEqual(await batches.results('abc-1', auth), []);
  batch = { done: true, error: { code: 3, message: 'The model has no batches.' }, metadata };
  assert.equal((await batches.status('abc-1', auth, 6)).problem, 'Google: The model has no batches.');
  assert.deepEqual(await batches.results('abc-1', auth), []);
  // Finished, but without its answers, or with one that nobody can name.
  batch = { done: true, metadata: { ...metadata, state: 'BATCH_STATE_SUCCEEDED' }, response: {} };
  await assert.rejects(batches.results('abc-1', auth), /could not be read/);
  batch = { done: true, metadata, response: { inlinedResponses: [{ response: content('One.', 'STOP') }] } };
  await assert.rejects(batches.results('abc-1', auth), /could not be read/);
});

const withBatches = onlineProviders.filter(({ batch }) => batch);
const modelOf = (id: string) => providerOf(id).defaultModel;
test('what was certainly not ordered costs nothing, and what may have been ordered does', async () => {
  assert.deepEqual(
    withBatches.map(({ id }) => id),
    ['anthropic', 'openai', 'gemini', 'grok']
  );
  // Who has a price for batches can send them, and nobody else.
  for (const provider of providers) assert.equal(!!provider.connect().batches, !!provider.batch, provider.id);
  const broken = new TypeError('fetch failed');
  for (const { id } of withBatches) {
    const failed = async (answer: (sent: Sent) => unknown) => {
      const error = await batchesOf(id, answer)
        .batches.create([request(modelOf(id))], auth)
        .catch(problem => problem);
      assert.ok(error instanceof ProviderError, id);
      return [error.kind, error.unbilled];
    };
    const order = ({ path }: Sent) => !path.endsWith('/files');
    const uploads = id === 'openai' || id === 'grok';
    assert.deepEqual(await failed(() => refusal(400, 'No.')), ['request', true], id);
    assert.deepEqual(await failed(() => broken), ['network', uploads], id);
    assert.deepEqual(await failed(sent => (order(sent) ? broken : { id: 'file-1' })), ['network', false], id);
    assert.deepEqual(await failed(sent => (order(sent) ? refusal(429, 'Slow down.') : { id: 'file-1' })), ['rate', true], id);
    // An answer without the name of the batch: it may exist.
    assert.deepEqual(await failed(sent => (order(sent) ? {} : { id: 'file-1' })), ['network', false], id);
    // The name of a batch goes into an address.
    const { batches, sent } = batchesOf(id, () => ({}));
    for (const name of ['../../feedback', 'a/b', 'a?b=1', '', 'x'.repeat(101)]) {
      await assert.rejects(batches.status(name, auth, 1), /blocked by the app privacy policy/, `${id} ${name}`);
    }
    assert.equal(sent.length, 0);
  }
});

// Takes a value of an answer away, or puts something else in its place.
function damage(random: Random, value: any): any {
  if (random.between(0, 12) === 0) return random.pick([null, undefined, '', 'text', -1, 1e9, NaN, true, [], {}, [null], { a: { b: 1 } }]);
  if (Array.isArray(value)) return value.map(item => damage(random, item));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, damage(random, item)]));
  return value;
}
test('damaged answers become an error that can be read or a review that is missing, and never an impossible price', () =>
  fuzz(async random => {
    const usage = { input_tokens: 5, output_tokens: 5, prompt_tokens: 5, completion_tokens: 5, total_tokens: 10, cost_in_usd_ticks: 100 };
    const chat = { choices: [{ message: { content: 'Fine.' }, finish_reason: 'stop' }], usage };
    const content = {
      candidates: [{ content: { parts: [{ text: 'Fine.' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 }
    };
    const message = { content: [{ type: 'text', text: 'Fine.' }], usage, stop_reason: 'end_turn' };
    const entries: Record<string, object[]> = {
      anthropic: [{ custom_id: 'f0', result: { type: 'succeeded', message } }],
      openai: [{ custom_id: 'f0', response: { status_code: 200, body: reply('Fine.') }, error: null }]
    };
    const documents: Record<string, object> = {
      anthropic: { id: 'b', processing_status: 'ended', request_counts: { succeeded: 1 } },
      openai: { id: 'b', status: 'completed', output_file_id: 'file-out', request_counts: { completed: 1 } },
      grok: {
        batch_id: 'b',
        state: { num_requests: 1, num_pending: 0, num_success: 1 },
        results: [{ batch_request_id: 'f0', batch_result: { response: { chat_get_completion: chat } } }]
      },
      gemini: {
        name: 'batches/b',
        done: true,
        metadata: { state: 'BATCH_STATE_SUCCEEDED', model: 'models/gemini-helium' },
        response: { inlinedResponses: [{ response: content, metadata: { key: 'f0' } }] }
      }
    };
    const { id } = random.pick(withBatches);
    const { batches } = batchesOf(id, ({ path }) => {
      if (!/\/(results|content)$/.test(path)) return damage(random, documents[id]) ?? {};
      const text = lines(damage(random, entries[id]) ?? []);
      return random.between(0, 5) ? text : text.slice(0, random.between(0, text.length));
    });
    const known = (error: unknown) => {
      if (!(error instanceof ProviderError)) throw error;
      return null;
    };
    const state = await batches.status('b', auth, 1).catch(known);
    if (state) assert.equal(typeof state.ended, 'boolean');
    for (const answer of (await batches.results('b', auth).catch(known)) ?? []) {
      assert.equal(typeof answer.id, 'string');
      if ('failure' in answer) assert.ok(answer.failure && typeof answer.failure === 'string', JSON.stringify(answer));
      else {
        const { input_tokens = 0, output_tokens = 0 } = answer.result.usage;
        assert.ok(input_tokens >= 0 && output_tokens >= 0 && Number.isFinite(input_tokens + output_tokens), JSON.stringify(answer));
      }
    }
  }, 3000));
