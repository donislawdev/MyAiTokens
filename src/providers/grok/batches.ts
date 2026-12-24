// The answers of xAI's batches. They come page by page, and in the form of its older API, whatever the requests looked like.
import type { MessageResult, StopReason } from '../../types.ts';
import { asCount, asObject, asObjects, asText, isObject, isText, type JsonObject } from '../../values.ts';
import type { BatchAnswer, RequestAuth } from '../contract.ts';
import { ProviderError } from '../errors.ts';
import { FileBatches } from '../responses/batches.ts';
import { readResponse } from '../responses/client.ts';
import type { Dialect } from '../responses/dialect.ts';

const pageSize = 100;
// Far more than the app ever sends in one batch.
const mostPages = 100;

const endings: Record<string, StopReason> = { length: 'max_tokens', content_filter: 'refusal' };
function readCompletion(raw: JsonObject, dialect: Dialect): MessageResult {
  const [choice = {}] = asObjects(raw.choices);
  const { content, refusal } = asObject(choice.message);
  const usage = asObject(raw.usage);
  const input = asCount(usage.prompt_tokens);
  const read = Math.min(input, asCount(asObject(usage.prompt_tokens_details).cached_tokens));
  const thought = asCount(asObject(usage.completion_tokens_details).reasoning_tokens);
  // The reasoning is not part of the completion here, only of the total.
  const written = Math.max(asCount(usage.completion_tokens) + thought, asCount(usage.total_tokens) - input);
  const cost = dialect.cost?.(usage);
  const declined = asText(refusal);
  const text = asText(content);
  return {
    content: text && !declined ? [{ type: 'text', text }] : [],
    usage: {
      input_tokens: input - read,
      output_tokens: written,
      ...(read ? { cache_read_input_tokens: read } : {}),
      ...(thought ? { output_tokens_details: { thinking_tokens: thought } } : {})
    },
    stop_reason: declined ? 'refusal' : (endings[asText(choice.finish_reason)] ?? 'end_turn'),
    ...(declined ? { refusal: { explanation: declined } } : {}),
    ...(cost === undefined ? {} : { cost })
  };
}

export class GrokBatches extends FileBatches {
  protected order(file: string) {
    return { name: 'batch_id', body: { name: 'My AI Tokens', input_file_id: file } };
  }
  async status(id: string, auth: RequestAuth, size: number) {
    const batch = await this.api.json(`/batches/${encodeURIComponent(id)}`, auth);
    const { num_requests: all, num_pending: pending, num_success, num_error } = asObject(batch.state);
    const reason = asText(batch.cancel_by_xai_message);
    const cancelled = !!reason || !!batch.cancel_time;
    const late = Date.parse(asText(batch.expire_time)) < Date.now();
    const problems = [
      reason ? `xAI: ${reason}` : null,
      cancelled && 'the batch was cancelled at xAI',
      late && 'xAI did not get to it in time'
    ];
    // The file is read after the batch was made. Until then the batch has fewer requests than were sent, and none that waits.
    const answered = pending === 0 && (cancelled || asCount(all) >= size);
    const problem = problems.find(isText);
    return {
      ended: answered || late,
      counts: { pending: asCount(pending), completed: asCount(num_success), failed: asCount(num_error) },
      ...(problem ? { problem } : {})
    };
  }
  async results(id: string, auth: RequestAuth): Promise<BatchAnswer[]> {
    const answers: BatchAnswer[] = [];
    const address = `/batches/${encodeURIComponent(id)}/results?limit=${pageSize}`;
    let next = '';
    for (let page = 0; page < mostPages; page++) {
      const from = next && `&pagination_token=${encodeURIComponent(next)}`;
      const { results, pagination_token } = await this.api.json(address + from, auth);
      if (!Array.isArray(results)) throw this.api.unreadable();
      answers.push(...asObjects(results).map(entry => this.answer(entry)));
      next = asText(pagination_token);
      if (!next) return answers;
    }
    throw this.api.unreadable();
  }

  private answer({ batch_request_id: id, batch_result, error_message }: JsonObject): BatchAnswer {
    if (!isText(id)) throw this.api.unreadable();
    const { response, error } = asObject(batch_result);
    // The answer lies one level deeper, under the name of the API that wrote it.
    const [found] = [response, ...Object.values(asObject(response))].filter(isObject).filter(item => item.choices || item.output);
    // An answer in a form that nobody here knows was paid for all the same.
    if (!found && isObject(response)) throw this.api.unreadable();
    if (!found) return { id, failure: asText(error) || asText(error_message) || 'xAI gave no answer' };
    try {
      return { id, result: found.choices ? readCompletion(found, this.dialect) : readResponse(found, this.dialect) };
    } catch (problem) {
      if (problem instanceof ProviderError) return { id, failure: problem.message };
      throw problem;
    }
  }
}
