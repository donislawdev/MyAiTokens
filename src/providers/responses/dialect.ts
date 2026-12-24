// The Responses API was defined by OpenAI, and other providers offer it too. This is what differs between them. Everything else about it is
// in the two files next to this one.
import type { ModelInfo } from '../../types.ts';
import type { JsonObject } from '../../values.ts';
import type { BatchClient, ModelRequest, WebLimits } from '../contract.ts';
import type { ApiClient, ApiDescription } from '../http.ts';

export interface Dialect {
  // The provider's id. It marks what came from this API and may go back to it unchanged.
  id: string;
  api: ApiDescription;
  // The role of the app's own instructions, which come first.
  systemRole: 'developer' | 'system';
  // Whether the result of a tool can hold images and documents. Otherwise they follow in a message of their own.
  mediaInResults: boolean;
  // What to send in the place of reasoning that is gone, for an API that refuses an answer without it.
  missingReasoning?: string;
  // Fields of the request that only this API has.
  fields(request: ModelRequest): JsonObject;
  webTools(model: string, limits: WebLimits): JsonObject[];
  // Where the API counts the tokens of a request. Without it they are estimated.
  countPath?: string;
  // The models of its list that can hold a conversation.
  models(list: JsonObject): ModelInfo[];
  // What the request cost, in USD, from an API that says so.
  cost?(usage: JsonObject): number | undefined;
  // Many requests at once at a lower price, where the provider offers that.
  batches?(api: ApiClient): BatchClient;
}
