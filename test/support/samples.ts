// What each provider's API sends, for the tests that every provider has to pass (providers.test.ts). Written after the provider's
// own documentation. A new provider adds its samples here and nothing else.
import type { ErrorKind } from '../../src/providers/errors.ts';
import type { ContentBlock, MessageResult, Usage } from '../../src/types.ts';

export interface Samples {
  // One answer as a list of events, and what the app makes of it: reasoning, text, and two tool calls.
  answer: { events: object[]; result: MessageResult };
  // What of that answer has to be in the next request exactly as it came.
  opaque: string[];
  // The output limit cuts the second tool call off.
  cutOff: { events: object[]; kept: ContentBlock['type'][]; discarded: string[] };
  // Missing where the API has no way to say that a model refused.
  refusal?: object[];
  // Events, or fields of events, that this app version does not know.
  unknown: object[];
  // An error in the middle of an answer.
  broken: object;
  // A program on this computer is asked about the model before it gets the message. This is what it says, by the path of the address.
  before?: Record<string, object>;
  // It sends one object per line instead of events.
  lines?: true;
  errors: { status: number; payload: unknown; kind: ErrorKind; option?: string }[];
}

const usage = { input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 1 };
const begin = { type: 'message_start', message: { usage } };
const block = (index: number, content_block: object, ...deltas: object[]) => [
  { type: 'content_block_start', index, content_block },
  ...deltas.map(delta => ({ type: 'content_block_delta', index, delta })),
  { type: 'content_block_stop', index }
];
const json = (partial_json: string) => ({ type: 'input_json_delta', partial_json });
const end = (stop_reason: string, output_tokens = 50, more = {}) => [
  { type: 'message_delta', delta: { stop_reason, ...more }, usage: { output_tokens, output_tokens_details: { thinking_tokens: 12 } } },
  { type: 'message_stop' }
];
const refused = (status: number, type: string, message: string, kind: ErrorKind, option?: string) => ({
  status,
  payload: { type: 'error', error: { type, message }, request_id: 'req_1' },
  kind,
  option
});

const anthropic: Samples = {
  answer: {
    events: [
      begin,
      ...block(
        0,
        { type: 'thinking', thinking: '', signature: '' },
        { type: 'thinking_delta', thinking: 'Two files, ' },
        { type: 'thinking_delta', thinking: 'so two calls.' },
        { type: 'signature_delta', signature: 'opaque-' },
        { type: 'signature_delta', signature: 'signature' }
      ),
      ...block(1, { type: 'text', text: '' }, { type: 'text_delta', text: 'Zażółć 🦊 ' }, { type: 'text_delta', text: 'and more.' }),
      ...block(2, { type: 'tool_use', id: 'call-1', name: 'read_file', input: {} }, json(''), json('{"path":'), json('"żółw.md"}')),
      ...block(3, { type: 'tool_use', id: 'call-2', name: 'list_files', input: {} }, json('')),
      ...end('tool_use')
    ],
    result: {
      content: [
        { type: 'thinking', thinking: 'Two files, so two calls.', signature: 'opaque-signature' },
        { type: 'text', text: 'Zażółć 🦊 and more.' },
        { type: 'tool_use', id: 'call-1', name: 'read_file', input: { path: 'żółw.md' } },
        { type: 'tool_use', id: 'call-2', name: 'list_files', input: {} }
      ],
      usage: { ...usage, output_tokens: 50, output_tokens_details: { thinking_tokens: 12 } },
      stop_reason: 'tool_use'
    }
  },
  opaque: ['opaque-signature'],
  cutOff: {
    events: [
      begin,
      ...block(0, { type: 'text', text: '' }, { type: 'text_delta', text: 'Writing it.' }),
      ...block(1, { type: 'tool_use', id: 'a', name: 'list_files', input: {} }, json('{}')),
      ...block(2, { type: 'tool_use', id: 'b', name: 'create_file', input: {} }, json('{"path":"big.txt","content":"abc')),
      ...end('max_tokens', 4096)
    ],
    kept: ['text', 'tool_use'],
    discarded: ['create_file']
  },
  refusal: [begin, ...end('refusal', 0, { stop_details: { type: 'refusal', category: 'cyber', explanation: 'It could enable harm.' } })],
  unknown: [
    { type: 'ping' },
    { type: 'something_new', index: 0, data: { deep: [1, null] } },
    { type: 'content_block_delta', index: 0, delta: { type: 'delta_of_the_future', value: 1 } },
    { type: 'content_block_delta', index: 99, delta: { type: 'text_delta', text: 'nowhere' } }
  ],
  broken: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
  errors: [
    refused(401, 'authentication_error', 'invalid x-api-key', 'key'),
    refused(403, 'permission_error', 'Your API key does not have permission to use the specified resource.', 'key'),
    refused(
      400,
      'invalid_request_error',
      'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing.',
      'credit'
    ),
    refused(429, 'rate_limit_error', 'This request would exceed your rate limit.', 'rate'),
    refused(529, 'overloaded_error', 'Overloaded', 'overloaded'),
    refused(500, 'api_error', 'Internal server error', 'overloaded'),
    refused(413, 'request_too_large', 'Request exceeds the maximum size', 'too-long'),
    refused(400, 'invalid_request_error', 'prompt is too long: 1200000 tokens > 1000000 maximum', 'too-long'),
    refused(400, 'invalid_request_error', 'messages.1.content.0: Invalid `signature` in `thinking` block', 'reasoning'),
    refused(
      400,
      'invalid_request_error',
      'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to "drop_block". That setting requires the `thinking-binding-controls-2026-08-01` value in the `anthropic-beta` header.',
      'reasoning'
    ),
    refused(400, 'invalid_request_error', 'context_management: not supported for this model', 'option', 'trimToolResults'),
    refused(400, 'invalid_request_error', 'thinking.block_binding: Extra inputs are not permitted', 'option', 'dropStaleReasoning'),
    refused(400, 'invalid_request_error', 'max_tokens: must be greater than 0', 'request')
  ]
};

// --- Providers with the Responses API ---
// They send the same events. What differs is how reasoning looks, what the usage says, how a refusal arrives, and the errors.
interface Variant {
  reasoning: object;
  reasoningDelta: (delta: string, part: number) => object;
  opaque: string[];
  usage: (output: number) => object;
  counted: (output: number) => Usage;
  cost?: number;
  refusal: { items: object[]; status?: string; incomplete_details?: object };
  errors: Samples['errors'];
}
export const written = 'Zażółć 🦊 and more.';
const path = '{"path":"żółw.md"}';
export const textItem = (text: string, more = {}) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  status: 'completed',
  phase: 'final_answer',
  content: [{ type: 'output_text', text, annotations: [] }],
  ...more
});
export const callItem = (call_id: string, name: string, args: string, more = {}) => ({
  id: `fc_${call_id}`,
  type: 'function_call',
  status: 'completed',
  call_id,
  name,
  arguments: args,
  ...more
});
export const ended = (output: object[], usage: object, more = {}) => ({
  type: 'response.completed',
  response: { id: 'resp_1', object: 'response', status: 'completed', error: null, incomplete_details: null, output, usage, ...more }
});
const item = (output_index: number, whole: object, ...deltas: object[]) => [
  { type: 'response.output_item.added', output_index, item: { ...whole, status: 'in_progress' } },
  ...deltas.map(delta => ({ output_index, ...delta })),
  { type: 'response.output_item.done', output_index, item: whole }
];
const textDelta = (delta: string) => ({ type: 'response.output_text.delta', content_index: 0, delta });
const argumentsDelta = (delta: string) => ({ type: 'response.function_call_arguments.delta', delta });
export const failure = (status: number, code: string | null, message: string, kind: ErrorKind, more = {}) => ({
  status,
  payload: { error: { message, type: 'invalid_request_error', code, param: null, ...more } },
  kind,
  option: undefined as string | undefined
});

export function responses(
  provider: string,
  { reasoning, reasoningDelta, opaque, usage: used, counted, cost, refusal, errors }: Variant
): Samples {
  const first = { type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [] } };
  const native = (whole: object) => ({ provider, item: whole as Record<string, unknown> });
  const charged = cost === undefined ? {} : { cost };
  const answer = [reasoning, textItem(written), callItem('call-1', 'read_file', path), callItem('call-2', 'list_files', '{}')];
  const cut = [
    textItem('Writing it.'),
    callItem('a', 'list_files', '{}'),
    callItem('b', 'create_file', '{"path":"big.txt","content":"abc', { status: 'incomplete' })
  ];
  return {
    answer: {
      events: [
        first,
        ...item(0, answer[0], reasoningDelta('Two files, ', 0), reasoningDelta('so two calls.', 0)),
        ...item(1, answer[1], textDelta('Zażółć 🦊 '), textDelta('and more.')),
        ...item(2, answer[2], argumentsDelta('{"path":'), argumentsDelta('"żółw.md"}')),
        ...item(3, answer[3], argumentsDelta('{}')),
        ended(answer, used(50))
      ],
      result: {
        content: [
          { type: 'thinking', thinking: 'Two files, so two calls.', native: native(answer[0]) },
          { type: 'text', text: written, native: native(answer[1]) },
          { type: 'tool_use', id: 'call-1', name: 'read_file', input: { path: 'żółw.md' }, native: native(answer[2]) },
          { type: 'tool_use', id: 'call-2', name: 'list_files', input: {}, native: native(answer[3]) }
        ],
        usage: counted(50),
        stop_reason: 'tool_use',
        ...charged
      }
    },
    opaque: [...opaque, '"id":"msg_1"', '"phase":"final_answer"', JSON.stringify(path)],
    cutOff: {
      events: [
        first,
        ...cut.flatMap((whole, index) => item(index, whole)),
        {
          ...ended(cut, used(4096), { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }),
          type: 'response.incomplete'
        }
      ],
      kept: ['text', 'tool_use'],
      discarded: ['create_file']
    },
    refusal: [
      first,
      {
        ...ended(refusal.items, used(9), { status: refusal.status ?? 'completed', incomplete_details: refusal.incomplete_details ?? null }),
        type: `response.${refusal.status ?? 'completed'}`
      }
    ],
    unknown: [
      { type: 'keepalive' },
      { type: 'response.something_new', output_index: 0, data: { deep: [1, null] } },
      { type: 'response.output_item.done', output_index: 99 },
      { type: 'response.function_call_arguments.done', output_index: 77, arguments: '{}' }
    ],
    broken: { type: 'error', code: 'server_error', message: 'The server had an error.', param: null },
    errors
  };
}
const summaryDelta = (delta: string, summary_index: number) => ({ type: 'response.reasoning_summary_text.delta', summary_index, delta });
export const says = { items: [textItem('', { content: [{ type: 'refusal', refusal: 'I cannot help with that.' }] })] };

const openai = responses('openai', {
  reasoning: {
    id: 'rs_1',
    type: 'reasoning',
    summary: [{ type: 'summary_text', text: 'Two files, so two calls.' }],
    encrypted_content: 'opaque+encrypted/content=='
  },
  reasoningDelta: summaryDelta,
  opaque: ['opaque+encrypted/content==', '"id":"rs_1"'],
  usage: output_tokens => ({
    input_tokens: 7100,
    input_tokens_details: {
      cached_tokens: 5000,
      cache_write_tokens: 2000,
      cache_write_tokens_details: { ttl_30m_tokens: 500, ttl_12h_tokens: 1500 }
    },
    output_tokens,
    output_tokens_details: { reasoning_tokens: 12 },
    total_tokens: 7100 + output_tokens
  }),
  counted: output_tokens => ({
    input_tokens: 100,
    output_tokens,
    cache_read_input_tokens: 5000,
    cache_creation_input_tokens: 2000,
    cache_creation: { ephemeral_1h_input_tokens: 1500 },
    output_tokens_details: { thinking_tokens: 12 }
  }),
  refusal: says,
  errors: [
    failure(401, 'invalid_api_key', 'Incorrect API key provided.', 'key'),
    failure(403, 'unsupported_country_region_territory', 'Country, region, or territory not supported', 'key'),
    failure(429, 'credit_balance_exhausted', 'Your credit balance is exhausted.', 'credit', { type: 'insufficient_quota' }),
    failure(429, 'project_spend_limit_exceeded', 'The project reached its limit.', 'credit'),
    failure(429, 'organization_usage_limit_exceeded', 'The organization reached its limit.', 'credit'),
    failure(429, 'rate_limit_exceeded', 'Rate limit reached for gpt-6.2-sol on tokens per min.', 'rate', { type: 'rate_limit_error' }),
    failure(429, 'slow_down', 'Slow down.', 'rate', { type: 'rate_limit_error' }),
    failure(503, 'server_is_overloaded', 'The model is temporarily overloaded.', 'overloaded', { type: 'service_unavailable_error' }),
    failure(400, 'context_length_exceeded', 'Your input exceeds the context window of this model.', 'too-long'),
    {
      ...failure(400, null, 'Your organization must be verified to generate reasoning summaries.', 'option', {
        param: 'reasoning.summary'
      }),
      option: 'showReasoning'
    },
    failure(404, 'model_not_found', 'The model does not exist.', 'request')
  ]
});

const deepseek = responses('deepseek', {
  reasoning: {
    id: 'rs_1',
    type: 'reasoning',
    status: 'completed',
    summary: [],
    content: [{ type: 'reasoning_text', text: 'Two files, so two calls.' }]
  },
  reasoningDelta: (delta, content_index) => ({ type: 'response.reasoning_text.delta', content_index, delta }),
  opaque: ['{"type":"reasoning_text","text":"Two files, so two calls."}'],
  usage: output_tokens => ({
    input_tokens: 5100,
    input_tokens_details: { cached_tokens: 5000 },
    output_tokens,
    output_tokens_details: { reasoning_tokens: 12 }
  }),
  counted: output_tokens => ({
    input_tokens: 100,
    output_tokens,
    cache_read_input_tokens: 5000,
    output_tokens_details: { thinking_tokens: 12 }
  }),
  // Its content review keeps nothing of the answer.
  refusal: { items: [], status: 'incomplete', incomplete_details: { reason: 'content_filter' } },
  errors: [
    failure(401, 'invalid_request_error', 'Authentication Fails (no such user)', 'key'),
    failure(402, 'invalid_request_error', 'Insufficient Balance', 'credit'),
    failure(422, 'invalid_request_error', 'Failed to deserialize the JSON body', 'request'),
    failure(429, 'rate_limit', 'Rate limit reached', 'rate'),
    failure(500, null, 'Server error', 'overloaded'),
    failure(503, null, 'The server is overloaded', 'overloaded'),
    failure(
      400,
      'invalid_request_error',
      "This model's maximum context length is 1048576 tokens. However, you requested 2000000 tokens.",
      'too-long'
    )
  ]
});

const grok = responses('grok', {
  reasoning: {
    id: 'rs_1',
    type: 'reasoning',
    status: 'completed',
    summary: [{ type: 'summary_text', text: 'Two files, so two calls.' }],
    encrypted_content: 'opaque+encrypted/content=='
  },
  reasoningDelta: summaryDelta,
  opaque: ['opaque+encrypted/content==', '"id":"rs_1"'],
  usage: output_tokens => ({
    input_tokens: 5100,
    input_tokens_details: { cached_tokens: 5000 },
    output_tokens,
    output_tokens_details: { reasoning_tokens: 12 },
    cost_in_usd_ticks: 30000000,
    num_server_side_tools_used: 0
  }),
  counted: output_tokens => ({
    input_tokens: 100,
    output_tokens,
    cache_read_input_tokens: 5000,
    output_tokens_details: { thinking_tokens: 12 }
  }),
  cost: 0.003,
  refusal: says,
  errors: [
    { status: 400, payload: { code: 'invalid-argument', error: 'Incorrect API key provided: te***ly.' }, kind: 'key' },
    failure(401, null, 'Invalid authorization token', 'key'),
    failure(403, null, 'The team is not allowed to do this.', 'key'),
    {
      status: 429,
      payload: {
        code: 'resource-exhausted',
        error: 'Your team has either used all available credits or reached its monthly spending limit.'
      },
      kind: 'credit'
    },
    failure(429, 'slow_down', 'Too many requests', 'rate'),
    failure(400, null, 'Could not decrypt the provided encrypted_content', 'reasoning'),
    failure(400, null, "This model's maximum prompt length is 500000 but the request contains 600000 tokens.", 'too-long'),
    failure(404, null, 'The model does not exist', 'request'),
    failure(503, null, 'Service unavailable', 'overloaded')
  ]
});

// --- Gemini ---
const thoughtStep = {
  type: 'thought',
  summary: [{ type: 'text', text: 'Two files, so two calls.' }],
  signature: 'opaque+thought/signature=='
};
const outputStep = { type: 'model_output', content: [{ type: 'text', text: written }] };
const geminiCall = (id: string, name: string, args: object) => ({
  type: 'function_call',
  id,
  name,
  arguments: args,
  signature: `opaque-${id}`
});
const step = (index: number, begun: object, ...deltas: object[]) => [
  { event_type: 'step.start', index, step: begun },
  ...deltas.map(delta => ({ event_type: 'step.delta', index, delta })),
  { event_type: 'step.stop', index }
];
export const completed = (usage: object | undefined, more = {}) => ({
  event_type: 'interaction.completed',
  interaction: { id: 'v1_1', object: 'interaction', status: 'completed', ...(usage ? { usage } : {}), ...more }
});
const geminiUsage = (total_output_tokens: number) => ({
  total_input_tokens: 5100,
  total_cached_tokens: 5000,
  total_output_tokens,
  total_thought_tokens: 12,
  total_tool_use_tokens: 0,
  total_tokens: 5112 + total_output_tokens
});
const geminiItem = (item: object) => ({ provider: 'gemini', item: item as Record<string, unknown> });
const started = { event_type: 'interaction.created', interaction: { id: 'v1_1', status: 'in_progress', object: 'interaction' } };
const googleError = (status: number, code: string, message: string, kind: ErrorKind) => ({
  status,
  payload: { error: { code, message } },
  kind
});
const [firstCall, secondCall] = [geminiCall('call-1', 'read_file', { path: 'żółw.md' }), geminiCall('call-2', 'list_files', {})];
const gemini: Samples = {
  answer: {
    events: [
      started,
      { event_type: 'interaction.status_update', interaction_id: 'v1_1', status: 'in_progress' },
      ...step(
        0,
        { type: 'thought' },
        { type: 'thought_summary', content: { type: 'text', text: 'Two files, ' } },
        { type: 'thought_summary', content: { type: 'text', text: 'so two calls.' } },
        { type: 'thought_signature', signature: thoughtStep.signature }
      ),
      ...step(1, { type: 'model_output' }, { type: 'text', text: 'Zażółć 🦊 ' }, { type: 'text', text: 'and more.' }),
      ...step(
        2,
        { ...firstCall, arguments: {} },
        { type: 'arguments_delta', arguments: '{"path":' },
        { type: 'arguments_delta', arguments: '"żółw.md"}' }
      ),
      ...step(3, secondCall),
      completed(geminiUsage(50), { status: 'requires_action' })
    ],
    result: {
      content: [
        { type: 'thinking', thinking: 'Two files, so two calls.', native: geminiItem(thoughtStep) },
        { type: 'text', text: written, native: geminiItem(outputStep) },
        { type: 'tool_use', id: 'call-1', name: 'read_file', input: { path: 'żółw.md' }, native: geminiItem(firstCall) },
        { type: 'tool_use', id: 'call-2', name: 'list_files', input: {}, native: geminiItem(secondCall) }
      ],
      // Google bills the reasoning on top of the answer.
      usage: { input_tokens: 100, output_tokens: 62, cache_read_input_tokens: 5000, output_tokens_details: { thinking_tokens: 12 } },
      stop_reason: 'tool_use'
    }
  },
  opaque: [thoughtStep.signature, 'opaque-call-1', 'opaque-call-2'],
  cutOff: {
    events: [
      started,
      ...step(0, { type: 'model_output' }, { type: 'text', text: 'Writing it.' }),
      ...step(1, geminiCall('a', 'list_files', {})),
      ...step(2, geminiCall('b', 'create_file', {}), { type: 'arguments_delta', arguments: '{"path":"big.txt","content":"abc' }),
      completed(geminiUsage(4084), { status: 'incomplete' })
    ],
    kept: ['text', 'tool_use'],
    discarded: ['create_file']
  },
  refusal: [
    started,
    ...step(0, outputStep),
    { event_type: 'error', error: { code: 'prohibited_content', message: 'The answer was blocked.' } }
  ],
  unknown: [
    { event_type: 'something.new', index: 0, data: { deep: [1, null] } },
    { event_type: 'step.delta', index: 99, delta: { type: 'text', text: 'nowhere' } },
    { event_type: 'step.stop', index: 77 }
  ],
  broken: { event_type: 'error', error: { code: 'gateway_timeout', message: 'Deadline expired before operation could complete.' } },
  errors: [
    googleError(401, 'authentication', 'The API key is invalid.', 'key'),
    googleError(400, 'invalid_request', 'API key not valid. Please pass a valid API key.', 'key'),
    googleError(403, 'permission_denied', 'The project may not use this model.', 'key'),
    googleError(402, 'payment_required', 'Your Prepay credit balance is depleted.', 'credit'),
    googleError(400, 'failed_precondition', 'Billing is disabled for this project.', 'credit'),
    googleError(429, 'rate_limit_exceeded', 'You have exceeded the limit per minute.', 'rate'),
    googleError(503, 'service_unavailable', 'The service is temporarily overloaded.', 'overloaded'),
    googleError(
      400,
      'invalid_request',
      'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).',
      'too-long'
    ),
    googleError(404, 'model_not_found', 'The model was not found.', 'request')
  ]
};

export const samples: Record<string, Samples> = { anthropic, openai, gemini, deepseek, grok };
