// A batch as OpenAI defined it and xAI took it over: the requests go up as a file with one request per line, and then a batch is made of the
// file. What comes back differs, so each provider reads that on its own.
import type { MessageResult } from '../../types.ts';
import { isText, type JsonObject } from '../../values.ts';
import type { BatchAnswer, BatchClient, BatchRequest, RequestAuth } from '../contract.ts';
import { ProviderError } from '../errors.ts';
import { fileTime, type ApiClient } from '../http.ts';
import type { Dialect } from './dialect.ts';
import { batchBody } from './request.ts';

// The file holds the texts that are reviewed, and a batch takes a day at most. After two, the provider deletes it.
const keptSeconds = 2 * 24 * 3600;

export abstract class FileBatches implements BatchClient {
  protected readonly api: ApiClient;
  protected readonly dialect: Dialect;
  constructor(api: ApiClient, dialect: Dialect) {
    this.api = api;
    this.dialect = dialect;
  }

  // The body that makes a batch of an uploaded file, and the field of the answer with its name.
  protected abstract order(file: string): { body: JsonObject; name: string };
  abstract status(id: string, auth: RequestAuth, size: number): ReturnType<BatchClient['status']>;
  abstract results(id: string, auth: RequestAuth): Promise<BatchAnswer[]>;

  // An answer that tells of a failure is about this request alone, not about the batch.
  protected answered(id: string, read: () => MessageResult): BatchAnswer {
    try {
      return { id, result: read() };
    } catch (error) {
      if (error instanceof ProviderError) return { id, failure: error.message };
      throw error;
    }
  }
  async create(requests: BatchRequest[], auth: RequestAuth): Promise<string> {
    const { body, name } = this.order(await this.upload(requests, auth));
    const { [name]: id } = await this.api.json('/batches', { ...auth, body });
    if (!isText(id) || !id) throw this.api.unreadable();
    return id;
  }
  private async upload(requests: BatchRequest[], auth: RequestAuth): Promise<string> {
    const form = new FormData();
    form.append('purpose', 'batch');
    // Has to stand in front of the file.
    form.append('expires_after[anchor]', 'created_at');
    form.append('expires_after[seconds]', String(keptSeconds));
    const lines = requests.map(({ id, request }) => {
      const line = { custom_id: id, method: 'POST', url: '/v1/responses', body: batchBody(request, this.dialect) };
      return `${JSON.stringify(line)}\n`;
    });
    form.append('file', new Blob(lines, { type: 'application/jsonl' }), 'requests.jsonl');
    try {
      const { id } = await this.api.json('/files', { ...auth, body: form }, fileTime);
      if (isText(id) && id) return id;
      throw this.api.unreadable();
    } catch (error) {
      // An upload alone is not billed, also when nobody knows whether it arrived.
      if (!(error instanceof ProviderError)) throw error;
      throw new ProviderError(error.message, { kind: error.kind, status: error.status, unbilled: true, cause: error });
    }
  }
}
