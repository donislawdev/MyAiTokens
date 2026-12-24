// The samples of the programs that run models on this computer (see samples.ts), written after their documentation.
import type { ErrorKind } from '../../src/providers/errors.ts';
import { failure, responses, samples, says, written, type Samples } from './samples.ts';

const said = (message: object) => ({
  model: 'a-model',
  created_at: '2026-12-23T10:00:00Z',
  message: { role: 'assistant', ...message },
  done: false
});
const called = (id: string, name: string, args: object) =>
  said({ content: '', tool_calls: [{ id, function: { index: 0, name, arguments: args } }] });
export const finished = (eval_count: number, more = {}) => ({
  ...said({ content: '' }),
  done: true,
  done_reason: 'stop',
  prompt_eval_count: 5100,
  prompt_eval_cached_count: 5000,
  eval_count,
  ...more
});
const words = (status: number, error: string, kind: ErrorKind) => ({ status, payload: { error }, kind });
const ollama: Samples = {
  lines: true,
  before: { '/api/show': { capabilities: ['completion', 'tools', 'thinking'], model_info: {} } },
  answer: {
    events: [
      said({ content: '', thinking: 'Two files, ' }),
      said({ content: '', thinking: 'so two calls.' }),
      said({ content: 'Zażółć 🦊 ' }),
      said({ content: 'and more.' }),
      called('call-1', 'read_file', { path: 'żółw.md' }),
      called('call-2', 'list_files', {}),
      finished(50)
    ],
    result: {
      content: [
        { type: 'thinking', thinking: 'Two files, so two calls.' },
        { type: 'text', text: written },
        { type: 'tool_use', id: 'call-1', name: 'read_file', input: { path: 'żółw.md' } },
        { type: 'tool_use', id: 'call-2', name: 'list_files', input: {} }
      ],
      usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 5000 },
      stop_reason: 'tool_use'
    }
  },
  opaque: ['Two files, so two calls.'],
  cutOff: {
    events: [
      said({ content: 'Writing it.' }),
      called('a', 'list_files', {}),
      said({ content: '', tool_calls: [{ id: 'b', function: { name: 'create_file', arguments: '{"path":"big.txt","content":"abc' } }] }),
      finished(4096, { done_reason: 'length' })
    ],
    kept: ['text', 'tool_use'],
    discarded: ['create_file']
  },
  unknown: [
    { status: 'something new' },
    { message: null, done: false },
    { message: { content: 5, tool_calls: 'none' } },
    said({ content: '' })
  ],
  broken: { error: 'model runner has unexpectedly stopped, this may be due to resource limitations or an internal error' },
  errors: [
    words(400, 'the prompt is longer than the context length currently available to the model; shorten the prompt', 'too-long'),
    words(400, 'the input length exceeds the context length', 'too-long'),
    words(400, '"a-model" does not support tools', 'request'),
    words(401, 'unauthorized', 'request'),
    words(404, "model 'a-model' not found", 'request'),
    words(500, 'model requires more system memory (20.0 GiB) than is available (9.1 GiB)', 'overloaded'),
    words(503, 'server busy, please try again. maximum pending requests exceeded', 'overloaded')
  ]
};
const lmstudio: Samples = {
  ...responses('lmstudio', {
    reasoning: {
      id: 'rs_1',
      type: 'reasoning',
      status: 'completed',
      summary: [],
      content: [{ type: 'reasoning_text', text: 'Two files, so two calls.' }]
    },
    reasoningDelta: (delta, content_index) => ({ type: 'response.reasoning_text.delta', content_index, delta }),
    opaque: ['{"type":"reasoning_text","text":"Two files, so two calls."}'],
    usage: output_tokens => ({ input_tokens: 5100, input_tokens_details: { cached_tokens: 5000 }, output_tokens }),
    counted: output_tokens => ({ input_tokens: 100, output_tokens, cache_read_input_tokens: 5000 }),
    refusal: says,
    errors: [
      failure(401, 'invalid_api_key', 'An LM Studio API token is required to make requests to this server', 'key'),
      failure(
        400,
        null,
        'Trying to keep the first 9000 tokens when context the overflows. The model has a context length of only 4096 tokens',
        'too-long'
      ),
      failure(404, 'model_not_found', 'Model not found', 'request'),
      failure(500, null, 'Failed to load model', 'overloaded')
    ]
  }),
  before: {
    '/api/v1/models': {
      models: [
        {
          type: 'llm',
          key: 'a-model',
          loaded_instances: [{ id: 'a-model', config: { context_length: 32768 } }],
          max_context_length: 131072
        }
      ]
    }
  }
};

export const allSamples: Record<string, Samples> = { ...samples, ollama, lmstudio };
