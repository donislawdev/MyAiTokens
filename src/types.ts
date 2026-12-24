// The data shapes that several modules share: a conversation, what the database stores, and the events of a running task.
// What the server tells the page is in page-data.ts. A shape used by one module only lives in that module.

// --- A conversation ---
// Every provider's answers are kept in this one form (it is the form of the first provider, and of all saved conversations),
// so a conversation can go on with another model. Each provider translates it: see src/providers/contract.ts.
// `native`: the same block in the words of the API that wrote it. It goes back to that provider unchanged, because an API can refuse an
// answer that was put together again. The app never reads it, and an imported file cannot bring one along.
export interface Native {
  provider: string;
  item: Record<string, unknown>;
}
interface Citation {
  type: string;
  url?: string;
  title?: string | null;
  cited_text?: string;
  [key: string]: unknown;
}
export interface TextBlock {
  type: 'text';
  text: string;
  citations?: Citation[] | null;
  native?: Native;
}
// `signature` belongs to the provider that wrote the block and is never read by the app.
export interface ThinkingBlock {
  type: 'thinking';
  thinking: string;
  signature?: string;
  native?: Native;
}
export interface RedactedThinkingBlock {
  type: 'redacted_thinking';
  data?: string;
}
export type ToolInput = Record<string, unknown>;
export interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: ToolInput;
  native?: Native;
}
export interface MediaSource {
  type: 'base64';
  media_type: string;
  data: string;
}
export interface ImageBlock {
  type: 'image';
  source: MediaSource;
}
export interface DocumentBlock {
  type: 'document';
  source: MediaSource;
  title?: string;
}
// Stored instead of the file itself. `blob` is the id of the bytes in the database, or empty when they are gone.
export interface AttachmentBlock {
  type: 'attachment';
  kind: 'image' | 'pdf';
  name: string;
  media_type: string;
  blob: string;
}
export type ToolResultPart = TextBlock | ImageBlock | DocumentBlock | AttachmentBlock;
export interface ToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string | ToolResultPart[];
  is_error?: boolean;
}
// Tools that run at the provider. Their blocks are sent back exactly as they came.
interface ServerToolUseBlock {
  type: 'server_tool_use';
  id: string;
  name: string;
  input?: ToolInput;
  native?: Native;
}
export interface WebSearchResult {
  type: string;
  url?: string;
  title?: string;
  page_age?: string | null;
  encrypted_content?: string;
}
interface WebSearchResultBlock {
  type: 'web_search_tool_result';
  tool_use_id: string;
  content: WebSearchResult[] | { type: string; error_code?: string };
  native?: Native;
}
interface WebFetchResultBlock {
  type: 'web_fetch_tool_result';
  tool_use_id: string;
  content: { type: string; url?: string; error_code?: string; content?: { title?: string | null } };
}
export type ContentBlock =
  | TextBlock
  | ThinkingBlock
  | RedactedThinkingBlock
  | ToolUseBlock
  | ToolResultBlock
  | ImageBlock
  | DocumentBlock
  | AttachmentBlock
  | ServerToolUseBlock
  | WebSearchResultBlock
  | WebFetchResultBlock;

export type Role = 'user' | 'assistant';
export interface ApiMessage {
  role: Role;
  content: ContentBlock[];
}
export interface JsonSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}
// A tool that this app runs. Web tools are not among them: a request only says that it wants the web.
export interface ClientTool {
  name: string;
  description: string;
  input_schema: JsonSchema;
}

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type ThinkingLevel = 'auto' | Effort | 'off' | 'minimal' | 'between_tools';

// What a request used. Input that was read from the cache or written to it is not part of `input_tokens`. Reasoning is part of `output_tokens`.
export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
  server_tool_use?: { web_search_requests?: number; web_fetch_requests?: number };
  output_tokens_details?: { thinking_tokens?: number };
}
// Why an answer ended. 'context_full': the conversation filled the model's window. 'invalid': the answer broke the promised form and must
// not be used.
export type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'pause_turn' | 'refusal' | 'context_full' | 'invalid';
// Why a model turned a request down, in the provider's own words. `rephrase`: another model would do the same, only other words help.
export interface Refusal {
  explanation?: string;
  rephrase?: boolean;
}
// `discarded` names the tool calls that were cut off, so they could not be kept. `cost`: in USD, where the provider says what it charged,
// or is known not to charge. An answer is read through conversation/outcome.ts, which says what of it may be used.
export interface MessageResult {
  content: ContentBlock[];
  usage: Usage;
  stop_reason: StopReason | null;
  discarded?: string[];
  refusal?: Refusal;
  cost?: number;
}

// --- Models ---
// `known`: false when nobody has said yet how this model can think. `default`: what 'auto' means for it. `minimumOutput`: its older
// way of thinking takes a share of the output limit, so the limit has to be larger than this.
export interface ThinkingSupport {
  known: boolean;
  levels: ThinkingLevel[];
  default?: Exclude<ThinkingLevel, 'auto'>;
  minimumOutput?: number;
}
// `afterRefusal`: the models that its provider names to answer what this one declined, the best one first. Absent when it names none.
// `imageTypes`: the only kinds of images the model accepts, when it does not take all that this app can attach.
// `tools`: false for a model that cannot call tools, so it can hold a conversation but not work on a project.
export interface ModelInfo {
  id: string;
  name: string;
  tools?: false;
  maxInput?: number;
  maxOutput?: number;
  images?: boolean;
  imageTypes?: readonly string[];
  pdf?: boolean;
  thinking: ThinkingSupport;
  afterRefusal?: readonly string[];
}
export interface Auth {
  key: string;
  workspace: string;
  local?: LocalAccess;
}
// How to reach a program that runs models on this computer: the port where it answers, and how many tokens its models keep in view at once.
interface LocalAccess {
  port: number;
  room: number;
}
// The place of the system where saved keys are: the account protection of Windows, the Keychain, the keyring of a Linux desktop, or the
// Keystore of Android.
export type SafeKind = 'windows' | 'macos' | 'linux' | 'android';
// What the app runs on. A phone does not let it open project folders or start other programs, so all of that is missing there.
export type Device = 'computer' | 'phone';
// What a provider does with what the app sends, by its own published terms. The page shows it next to the key.
// `training`: whether it may use the content to train or improve its models. 'free-tier': only without a paid plan.
// `keptDays`: how long it keeps requests and answers to look into abuse. `keptModels`: when that goes for these models only.
export interface DataUse {
  training: 'never' | 'free-tier' | 'allowed';
  keptDays?: number;
  keptModels?: string[];
  country?: string;
  page: string;
  checked: string;
}

// --- Prices ---
// In USD per million tokens. `cacheWriteLong` is for the longer of the two lifetimes.
export interface Rate {
  input: number;
  output: number;
  cacheWrite?: number;
  cacheWriteLong?: number;
  cacheRead?: number;
}
// Above `threshold` input tokens the whole request is billed at the `high` rates. `webSearch` is the price of one search.
export interface Price extends Rate {
  threshold?: number;
  high?: Rate;
  webSearch?: number;
}

// --- Settings ---
export interface Command {
  executable: string;
  args: string[];
}
interface Template {
  name: string;
  text: string;
}
export type ApprovalMode = 'manual' | 'edits' | 'all';
export type WebAccess = 'off' | 'ask' | 'on';
export type CacheMode = 'off' | '5m' | '1h';
export interface Settings {
  budget: number;
  externalSpend: number;
  turnLimit: number;
  maxTokens: number;
  maxRounds: number;
  model: string;
  thinkingLevel: ThinkingLevel;
  priceOverrides: Record<string, Rate>;
  autoApprove: ApprovalMode;
  webAccess: WebAccess;
  webMaxUses: number;
  budgetAlert: number;
  dailyLimit: number;
  monthlyLimit: number;
  sessionLimit: number;
  approvalTimeout: number;
  cacheMode: CacheMode;
  compactAt: number;
  compactKeep: number;
  summaryModel: string;
  commandTimeout: number;
  projectInstructions: boolean;
  pruneResults: boolean;
  commandRules: Record<string, Command[]>;
  templates: Template[];
  projectNotes: Record<string, string>;
  checkCommands: Record<string, Command>;
  exploreModel: string;
  trimTurnAt: number;
  projectMap: boolean;
  blockInstallScripts: boolean;
  offlineAuto: boolean;
  openAtStart: boolean;
  webCareful: 'commands' | 'all' | 'off';
  localPorts: Record<string, number>;
  localRoom: number;
  systemPrompt: string;
}

// --- Stored conversations ---
export type Mode = 'chat' | 'code';
export interface ExtraFolder {
  name: string;
  path: string;
  write: boolean;
}
export interface Session {
  id: string;
  title: string;
  mode: Mode;
  repo: string;
  created: string;
  pinned: number;
  tags: string[];
  model: string;
  instructions: string;
  folders: ExtraFolder[];
}
export interface SessionSummary extends Session {
  cost: number;
  updated: string | null;
}
// `ctx` names the model and tool list an assistant message was written with (see reasoningContext).
export interface StoredMessage extends ApiMessage {
  id: string;
  session_id: string;
  created: string;
  ctx: string;
}
// A message on its way into a request: the id and ctx are for bookkeeping and are removed before it is sent.
export interface HistoryMessage extends ApiMessage {
  id?: string;
  ctx?: string;
}
// The instructions and tools a conversation started with. They stay the same, so the prompt cache and saved reasoning stay valid.
export interface RequestContext {
  system: string;
  tools?: ClientTool[];
}
export interface Compaction {
  session_id: string;
  summary: string;
  from_id: string;
  created: string;
}
export interface UsageRow {
  id: string;
  session_id: string;
  model: string;
  tokens: Usage;
  cost: number;
  estimated: number;
  created: string;
  note: string;
  title?: string | null;
}

export type ActionStatus = 'pending' | 'running' | 'completed' | 'failed' | 'rejected' | 'interrupted' | 'reverted';
export interface PackageFinding {
  name: string;
  status: 'used' | 'popular' | 'new' | 'suspicious' | 'source';
  similarTo?: string;
  reason?: string;
}
interface Reviewed {
  repo: string;
  review?: string;
  careful?: string;
}
export interface FilePayload extends Reviewed {
  path: string;
  before: string | null;
  after: string | null;
  renameTo?: string;
  copyOf?: string;
  directory?: 'create' | 'remove';
  folder?: string;
  // The change that this one undoes.
  revertOf?: string;
  // One of many changes that replace the same text, by the id they share. The page asks about all of them at once.
  together?: { id: string; from: string; to: string };
  // Only in what the page gets, for a large file: `before` and `after` start and end this many lines from its beginning and end.
  left?: { start: number; end: number };
}
export interface CommandPayload extends Reviewed, Command {
  reason?: string;
  cwd?: string;
  background?: boolean;
  roots?: string[];
  note?: string;
  scriptEnv?: Record<string, string>;
  packages?: PackageFinding[];
  check?: boolean;
}
export interface ActionPayloads {
  file: FilePayload;
  command: CommandPayload;
  web: { reason?: string; careful?: string };
  folder: { source: 'model'; path: string; write: boolean; reason: string } | { source: 'user'; folders: ExtraFolder[] };
  question: { question: string; options: string[] };
  memory: { add: string[]; remove: string[]; careful?: string };
  // A tool of an MCP server. `server` is its id, and `name` what it was called at the time.
  // `allowed`: the user lets this tool run without a question.
  mcp: { server: string; name: string; tool: string; input: ToolInput; allowed?: boolean; review?: string; careful?: string };
}
export type ActionKind = keyof ActionPayloads;
interface ActionRow<K extends ActionKind> {
  id: string;
  session_id: string;
  kind: K;
  payload: ActionPayloads[K];
  status: ActionStatus;
  result?: string | null;
  created: string;
}
export type Action = { [K in ActionKind]: ActionRow<K> }[ActionKind];
export type ActionOf<K extends ActionKind> = ActionRow<K>;

export interface BatchFile {
  id: string;
  path: string;
  kind: 'file' | 'new file' | 'diff';
}
export interface Batch {
  id: string;
  session_id: string;
  remote_id: string;
  model: string;
  status: string;
  instruction: string;
  files: BatchFile[];
  usage_id: string;
  created: string;
  checked?: string;
  ended?: string | null;
  note?: string;
  has_report?: number;
}
export interface BatchEntry {
  path: string;
  ok?: boolean;
  severity: string;
  summary: string;
  text: string;
}

// --- Events of a running task, from the server to every open page ---
export interface Progress {
  round: number;
  phase: string;
  startedAt: number;
  silentMs: number;
  quietMs: number;
  outputTokens: number;
  inputTokens: number;
  cost: number;
}
// `approximate`: the provider cannot count tokens before a request is sent.
export interface Estimate {
  inputTokens: number;
  reserve: number;
  round: number;
  approximate?: boolean;
}
// What would let a request through that a limit stopped, and the most it could then cost. Without a model or a length, it is the same
// request in a new turn.
export interface WayOut {
  model?: string;
  maxTokens?: number;
  cost: number;
}
export interface RunEvents {
  start: { kind: string; startedAt: number };
  text: { text: string };
  thinking: { text: string };
  message: StoredMessage;
  status: { text: string };
  notice: { text: string };
  error: { message: string; ways?: WayOut[] };
  estimate: Estimate;
  progress: Progress;
  usage: { cost: number; tokens?: Usage; estimated: boolean };
  output: { id: string; text: string };
  action: Action & { canRemember?: boolean };
  tool: { name: string; input: unknown };
  reserve: { id: string; amount: number };
  settle: { id: string };
  done: Record<string, unknown>;
}
export type RunEventType = keyof RunEvents;
export type Emit = <T extends RunEventType>(type: T, data: RunEvents[T]) => void;
