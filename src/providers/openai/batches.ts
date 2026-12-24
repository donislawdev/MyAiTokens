// The answers of OpenAI's batches: a file with the ones that worked, and another one with the rest.
import { asCount, asObject, asObjects, asText, isObject, isText, type JsonObject } from '../../values.ts';
import type { BatchAnswer, RequestAuth } from '../contract.ts';
import { ProviderError } from '../errors.ts';
import { FileBatches } from '../responses/batches.ts';
import { readResponse } from '../responses/client.ts';

// The states in which nothing more happens. The text says why some requests have no answer.
const ends: Record<string, string> = {
  completed: '',
  failed: 'OpenAI did not accept the batch',
  expired: 'OpenAI did not get to it within a day',
  cancelled: 'the batch was cancelled at OpenAI'
};

export class OpenAiBatches extends FileBatches {
  protected order(file: string) {
    return { name: 'id', body: { input_file_id: file, endpoint: '/v1/responses', completion_window: '24h' } };
  }
  async status(id: string, auth: RequestAuth) {
    const { status, request_counts, errors } = await this.read(id, auth);
    const end = Object.hasOwn(ends, asText(status)) ? ends[asText(status)] : null;
    const reasons = asObjects(asObject(errors).data).flatMap(({ message }) => (isText(message) && message ? [message] : []));
    const problem = reasons.length ? `OpenAI: ${[...new Set(reasons)].slice(0, 3).join(' ')}` : end;
    return {
      ended: end !== null,
      ...(isObject(request_counts) ? { counts: request_counts as Record<string, number> } : {}),
      ...(end !== null && problem ? { problem } : {})
    };
  }
  async results(id: string, auth: RequestAuth): Promise<BatchAnswer[]> {
    const { output_file_id, error_file_id, request_counts } = await this.read(id, auth);
    // Answers that were paid for and cannot be found are no reason to say that the batch was free.
    if (!output_file_id && asCount(asObject(request_counts).completed)) throw this.api.unreadable();
    const answers: BatchAnswer[] = [];
    for (const file of [output_file_id, error_file_id]) {
      if (!isText(file) || !file) continue;
      const lines = await this.api.lines(`/files/${encodeURIComponent(file)}/content`, auth);
      answers.push(...lines.map(line => this.answer(line)));
    }
    return answers;
  }

  private read(id: string, auth: RequestAuth) {
    return this.api.json(`/batches/${encodeURIComponent(id)}`, auth);
  }
  private answer({ custom_id: id, response, error }: JsonObject): BatchAnswer {
    if (!isText(id)) throw this.api.unreadable();
    const { body, status_code } = asObject(response);
    const refusal = isObject(error) ? error : asObject(body).error;
    if (isObject(refusal) || Number(status_code) >= 400 || !isObject(body)) {
      const { message, code } = asObject(refusal);
      return { id, failure: asText(message) || asText(code) || `OpenAI answered with error ${Number(status_code) || 'unknown'}` };
    }
    try {
      return { id, result: readResponse(body, this.dialect) };
    } catch (problem) {
      if (problem instanceof ProviderError) return { id, failure: problem.message };
      throw problem;
    }
  }
}
