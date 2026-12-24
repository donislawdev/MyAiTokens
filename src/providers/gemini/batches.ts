// Batches of Google. Its Interactions API has none, so these requests and answers have the form of the older generateContent API.
import type { ContentBlock, MessageResult, StopReason, Usage } from '../../types.ts';
import { asCount, asObject, asObjects, asText, isObject, isText, type JsonObject } from '../../values.ts';
import type { BatchAnswer, BatchClient, BatchRequest, ModelRequest, RequestAuth } from '../contract.ts';
import { fileTime, type ApiClient } from '../http.ts';
import { isBlocked } from './blocked.ts';
import { savedAtFullPrice } from './models.ts';

// What is not text would get lost here without a word.
const textOf = (block: ContentBlock) => {
  if (block.type !== 'text') throw new Error('A batch can only hold text.');
  return { text: block.text };
};
const contentBody = ({ system, messages, maxTokens, thinking = 'auto' }: ModelRequest): JsonObject => ({
  contents: messages.map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : 'user', parts: content.map(textOf) })),
  ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
  generationConfig: {
    maxOutputTokens: maxTokens,
    ...(thinking === 'auto' ? {} : { thinkingConfig: { thinkingLevel: thinking.toUpperCase() } })
  }
});

const ends: Record<string, string> = {
  SUCCEEDED: '',
  FAILED: 'the batch failed at Google',
  CANCELLED: 'the batch was cancelled at Google',
  EXPIRED: 'Google did not get to it within two days'
};
// The documentation calls the same states JOB_STATE_… and BATCH_STATE_….
const endOf = ({ state }: JsonObject): string | null => {
  const name = asText(state).replace(/^[A-Z]+_STATE_/, '');
  return Object.hasOwn(ends, name) ? ends[name] : null;
};

// Google saves what requests have in common on its own, and writing it costs nothing in a batch.
function readUsage(raw: JsonObject, model: string): Usage {
  const input = asCount(raw.promptTokenCount);
  const read = savedAtFullPrice(model) ? 0 : Math.min(input, asCount(raw.cachedContentTokenCount));
  const thought = asCount(raw.thoughtsTokenCount);
  return {
    input_tokens: input - read + asCount(raw.toolUsePromptTokenCount),
    output_tokens: asCount(raw.candidatesTokenCount) + thought,
    ...(read ? { cache_read_input_tokens: read } : {}),
    ...(thought ? { output_tokens_details: { thinking_tokens: thought } } : {})
  };
}
const endings: Record<string, StopReason> = { STOP: 'end_turn', MAX_TOKENS: 'max_tokens', CONTINUATION: 'max_tokens' };
function readContent(raw: JsonObject, model: string): MessageResult {
  const usage = readUsage(asObject(raw.usageMetadata), model);
  const [{ content, finishReason, finishMessage } = {} as JsonObject] = asObjects(raw.candidates);
  const { blockReason } = asObject(raw.promptFeedback);
  if (blockReason || isBlocked(finishReason)) {
    const explanation = asText(finishMessage) || `${asText(blockReason) || asText(finishReason)}`.toLowerCase().replaceAll('_', ' ');
    return { content: [], usage, stop_reason: 'refusal', refusal: { explanation } };
  }
  const text = asObjects(asObject(content).parts)
    .map(part => (part.thought === true ? '' : asText(part.text)))
    .join('');
  return { content: text ? [{ type: 'text', text }] : [], usage, stop_reason: endings[asText(finishReason)] ?? null };
}
// The answers lie in a list inside an object of the same name, which the guide and the reference put in different places.
function answersIn(place: unknown): JsonObject[] | null {
  const { output, inlinedResponses } = asObject(place);
  const list = inlinedResponses ?? asObject(output).inlinedResponses;
  const inner = isObject(list) ? list.inlinedResponses : list;
  return Array.isArray(inner) ? asObjects(inner) : null;
}

export class GeminiBatches implements BatchClient {
  private readonly api: ApiClient;
  constructor(api: ApiClient) {
    this.api = api;
  }

  async create(requests: BatchRequest[], auth: RequestAuth): Promise<string> {
    const { model } = requests[0].request;
    const batch = {
      model: `models/${model}`,
      displayName: 'My AI Tokens',
      inputConfig: { requests: { requests: requests.map(({ id, request }) => ({ request: contentBody(request), metadata: { key: id } })) } }
    };
    const { name } = await this.api.json(
      `/models/${encodeURIComponent(model)}:batchGenerateContent`,
      { ...auth, body: { batch } },
      fileTime
    );
    const id = asText(name).replace(/^batches\//, '');
    if (!id) throw this.api.unreadable();
    return id;
  }
  async status(id: string, auth: RequestAuth) {
    const { done, metadata, error } = await this.read(id, auth);
    const about = asObject(metadata);
    const end = endOf(about);
    const { requestCount, successfulRequestCount, failedRequestCount, pendingRequestCount } = asObject(about.batchStats);
    const reason = asText(asObject(error).message);
    const problem = reason ? `Google: ${reason}` : end;
    return {
      ended: done === true || end !== null,
      counts: {
        total: Number(requestCount) || 0,
        completed: Number(successfulRequestCount) || 0,
        failed: Number(failedRequestCount) || 0,
        pending: Number(pendingRequestCount) || 0
      },
      ...(problem ? { problem } : {})
    };
  }
  async results(id: string, auth: RequestAuth): Promise<BatchAnswer[]> {
    const { response, metadata, error: failed } = await this.read(id, auth);
    const about = asObject(metadata);
    const answers = answersIn(response) ?? answersIn(about);
    // A batch that worked has answers, and they were paid for.
    if (!answers && !endOf(about) && !isObject(failed)) throw this.api.unreadable();
    const model = asText(about.model).replace(/^models\//, '');
    return (answers ?? []).map(({ response: answer, error, metadata: label }): BatchAnswer => {
      const { key } = asObject(label);
      if (!isText(key)) throw this.api.unreadable();
      return isObject(answer)
        ? { id: key, result: readContent(answer, model) }
        : { id: key, failure: asText(asObject(error).message) || 'Google gave no answer' };
    });
  }

  // The state of a finished batch comes with all of its answers.
  private read(id: string, auth: RequestAuth) {
    return this.api.json(`/batches/${encodeURIComponent(id)}`, auth, fileTime);
  }
}
