// What a provider offers to the rest of the app, in the app's own words. Each provider module translates these shapes to its
// API and back, so nothing outside this folder knows an API's field names or addresses.
import type {
  ApiMessage,
  Auth,
  CacheMode,
  ClientTool,
  ContentBlock,
  DataUse,
  MessageResult,
  ModelInfo,
  Price,
  ThinkingLevel,
  Usage
} from '../types.ts';

// What one request may read from the web: how many searches, how many pages, and how long a page may be.
export interface WebLimits {
  searches: number;
  pages: number;
  pageTokens: number;
}
export interface ModelRequest {
  model: string;
  system?: string;
  tools?: ClientTool[];
  messages: ApiMessage[];
  maxTokens: number;
  // Offers web search. The provider runs it, not this computer.
  web?: WebLimits;
  thinking?: ThinkingLevel;
  // Asks for a readable summary of the reasoning, for the screen.
  showReasoning?: boolean;
  // How long the beginning of the request is kept for reuse. Absent or 'off' for a request that is never repeated.
  cache?: CacheMode;
  // The same for all requests that begin alike. Some providers use it to find what they kept.
  conversation?: string;
  // From this many input tokens on, the API may leave out the oldest tool results, except those of the tools named in `keep`.
  trimToolResults?: { from: number; keep: string[] };
  // Lets the API drop reasoning that no longer fits the conversation, instead of refusing the request.
  dropStaleReasoning?: boolean;
}
// An optional part of a request that an API may turn down on its own. The request can be sent again without it.
export type RequestOption = 'trimToolResults' | 'dropStaleReasoning' | 'showReasoning';

// Called while an answer arrives. Everything is optional, because a summary needs none of it and a conversation needs all of it.
export interface StreamHandlers {
  text?(text: string): void;
  // An empty text means that the model has started to reason and shows nothing yet.
  thinking?(text: string): void;
  // About how many tokens of reasoning were added since the last call, from an API that reports them while the model reasons.
  thinkingTokens?(tokens: number): void;
  webTool?(kind: 'search' | 'page'): void;
  toolCall?(name: string, characters: number): void;
  // The usage known so far, each time it is reported.
  usage?(usage: Usage): void;
}

export type RequestAuth = Auth & { signal?: AbortSignal };
// `estimated`: the provider cannot count before a request is sent, so this comes from the length of the text (see estimate.ts).
export interface TokenCount {
  tokens: number;
  estimated?: boolean;
}
// Many requests answered within a day at a lower price.
export interface BatchRequest {
  id: string;
  request: ModelRequest;
}
interface BatchState {
  ended: boolean;
  counts?: Record<string, number>;
  // Why requests of an ended batch may be without an answer of their own: it was refused as a whole, stopped, or ran out of time.
  problem?: string;
}
export type BatchAnswer = { id: string; result: MessageResult } | { id: string; failure: string };
// All requests of a batch are for the same model. They hold a system text and texts of the user: no tools, no pictures, no earlier answers.
export interface BatchClient {
  create(requests: BatchRequest[], auth: RequestAuth): Promise<string>;
  // `size` is the number of requests that were sent, for an API that reads them only after it has said yes.
  status(id: string, auth: RequestAuth, size: number): Promise<BatchState>;
  results(id: string, auth: RequestAuth): Promise<BatchAnswer[]>;
}
// The part that talks to the API. Tests and the demo replace it with a simulated one.
export interface ProviderClient {
  models(auth: RequestAuth): Promise<ModelInfo[]>;
  count(request: ModelRequest, auth: RequestAuth): Promise<TokenCount>;
  message(request: ModelRequest, auth: RequestAuth, handlers: StreamHandlers): Promise<MessageResult>;
  batches?: BatchClient;
}
// What saved reasoning depends on, and so when it has to be left out of a request.
// 'conversation': on everything in front of it. A summary, a shortened tool result, or another tool list makes the API refuse it.
// 'model': on nothing but the model that wrote it. 'provider': every model of the provider can read it.
export type ReasoningScope = 'conversation' | 'model' | 'provider';
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

// Everything known about a provider without asking it. Adding a provider means writing one of these and listing it in registry.ts.
export type ProviderDefinition = OnlineProvider | LocalProvider;
// A company that is asked over the internet, with a key of the user's account there.
export interface OnlineProvider extends AnyProvider {
  local?: undefined;
  // The environment variables that hold the key and, where the provider has them, the workspace.
  environment: { key: string; workspace?: string };
  keyPage: string;
  pricingPage: string;
  dataUse: DataUse;
}
// A program of the user that runs models on this computer. It needs no key and charges nothing. `port` is where it answers unless the user
// changed that, `page` is where to get it, and `models` where to find models for it.
export interface LocalProvider extends AnyProvider {
  local: { port: number; page: string; models: string };
}
interface AnyProvider {
  // Part of saved model names, so it never changes.
  id: string;
  // How the model is called on the screen, and the company that bills for it.
  assistant: string;
  company: string;
  // What the name of one of its models looks like, for a provider that uses more than letters, digits, dots, and hyphens.
  names?: RegExp;
  // The day the bundled models and prices were compared with the provider's own pages.
  checked: string;
  // Options this API understands. The app does not ask for the others.
  options: readonly RequestOption[];
  reasoningScope: ReasoningScope;
  // The reasoning arrives word for word. The other providers send a summary of it.
  showsAllReasoning?: true;
  // Nobody searches the web for this model, so the app does not offer it.
  noWebSearch?: true;
  // Whether the web search also opens the pages it finds. Otherwise the model has a second tool for that.
  searchOpensPages?: boolean;
  // Ready-made HTML that the terms of the search ask every app to show with an answer. The page puts it in a frame that can do nothing.
  searchNotice?(content: ContentBlock[]): string;
  // The output limit of this API counts only the answer, so nothing limits the reasoning in front of it. The app then sets more money aside.
  reasoningUnlimited?: boolean;
  // What a request in a batch costs, compared with a normal one, and how large a batch may be where that is less than the app would send.
  // Absent when the provider has no batches.
  batch?: { rate: number; maxBytes?: number };
  // The price of one web search, on top of the tokens.
  webSearchPrice: number;
  // The bundled models, the newest first. Empty for a program on this computer, which has the ones that the user got for it.
  modelIds: readonly string[];
  // The model of a new installation (empty when nothing is bundled), and the ones for simple work such as exploring a project, the preferred
  // one first.
  defaultModel: string;
  smallModels: readonly string[];
  describe(id: string): ModelInfo;
  // Prices can depend on the day or the hour. When the hour of a request decides, `threshold` 0 makes the higher price the reserved one.
  price(id: string, at: Date): Price | null;
  connect(options?: { fetchImpl?: FetchLike }): ProviderClient;
}

// How a conversation reaches any model, whichever provider it belongs to. The keys stay behind this, so callers never see them.
export interface ModelAccess {
  // Throws, with what the user has to do, when the provider of this model has no key yet.
  require(model: string): void;
  connected(model: string): boolean;
  // Never throws: a model that nobody knows is described by its name alone.
  describe(model: string): ModelInfo;
  // The models that the provider of `model` offers with the current key, empty until they have been loaded.
  siblings(model: string): ModelInfo[];
  count(request: ModelRequest, signal?: AbortSignal): Promise<TokenCount>;
  message(request: ModelRequest, handlers: StreamHandlers, signal?: AbortSignal): Promise<MessageResult>;
  createBatch(model: string, requests: BatchRequest[]): Promise<string>;
  batchState(model: string, id: string, size: number): Promise<BatchState>;
  batchResults(model: string, id: string): Promise<BatchAnswer[]>;
}
