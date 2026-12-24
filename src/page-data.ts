// What the server tells the page. Both sides use these types, so an answer and what the page reads from it cannot drift apart.
import type { McpServer, McpTool } from './mcp-types.ts';
import type {
  Action,
  Compaction,
  DataUse,
  Device,
  Estimate,
  ModelInfo,
  Mode,
  Price,
  Progress,
  RunEvents,
  RunEventType,
  SafeKind,
  SessionSummary,
  Session,
  Settings,
  StoredMessage,
  WayOut
} from './types.ts';

// 'opening': the system is still waiting, for example for somebody to unlock it. 'unreadable': something is saved, but it cannot be read.
// 'none': this computer has no such place, or it cannot be reached.
export type SafeState = 'none' | 'opening' | 'ready' | 'unreadable';
export interface SavedKeysSummary {
  kind: SafeKind | null;
  state: SafeState;
}
export type ProviderSummary = OnlineSummary | LocalSummary;
interface AnySummary {
  id: string;
  assistant: string;
  company: string;
  // The day the bundled prices were compared with the provider's own page.
  checked: string;
  configured: boolean;
  // What a request in a batch costs, compared with a normal one. Absent when the provider has no batches.
  batchRate?: number;
  // Whether an answer from its web search comes with something of the provider's own to show (/api/sessions/:id/search-notice/:message).
  searchNotice: boolean;
  noWebSearch: boolean;
  // Whether its reasoning is shown word for word, and not as a summary.
  showsAllReasoning: boolean;
}
export interface OnlineSummary extends AnySummary {
  local?: undefined;
  keyPage: string;
  pricingPage: string;
  dataUse: DataUse;
  // `inEnvironment`: there is a key in .env or in the environment, which is the one the app starts with.
  keySource: 'environment' | 'safe' | 'memory' | null;
  inEnvironment: boolean;
  hasWorkspace: boolean;
  workspaceId: string;
}
// A program on this computer: where it answers, where to get it and models for it, and whether it answered when it was asked last.
export interface LocalSummary extends AnySummary {
  local: { port: number; page: string; models: string; answers: boolean };
}
export interface ActiveRun {
  id: string;
  kind: string;
  startedAt: number;
  waiting: number;
}
// What was spent since the beginning, today, and this month. `inFlight` is set aside for requests that are running now and part of none of them.
export interface Money {
  spent: number;
  inFlight: number;
  spentToday: number;
  spentMonth: number;
}
export interface AppSummary extends Money {
  version: string;
  device: Device;
  previewToken: string;
  settings: Settings;
  sessions: SessionSummary[];
  // `models` can be used now. `catalogue` also describes the ones that need a key first.
  configured: boolean;
  providers: ProviderSummary[];
  savedKeys: SavedKeysSummary;
  models: ModelInfo[];
  catalogue: ModelInfo[];
  prices: Record<string, Price>;
  // Empty means "choose automatically". This is what that comes to for each provider that has a key.
  smallModels: Record<string, string>;
  activeSessions: ActiveRun[];
  // The tools of MCP servers that a new conversation starts with.
  serverTools: number;
  safetyPrompt: string;
}
export interface Bootstrap extends AppSummary {
  csrf: string;
}

export type ActionView = Action & { canRemember?: boolean };
export interface Notice {
  text: string;
  error: boolean;
  ways?: WayOut[];
}
export interface RunSnapshot {
  kind: string;
  startedAt: number;
  seq: number;
  draft: string;
  thinking: string;
  status: string;
  estimate: Estimate | null;
  progress: Progress | null;
  turnCost: number;
  cacheRead: number;
  outputs: Record<string, string>;
  notices: Notice[];
  waiting: number;
}
export interface ProcessView {
  id: string;
  sessionId: string;
  command: string;
  root: string;
  started: string;
  running: boolean;
  code: number | null;
  ended: string | null;
  // It is over, and something that it started may still be running. The app cannot stop that and does not read its output any more.
  left: boolean;
}
export interface ProcessOutput extends ProcessView {
  output: string;
  dropped: number;
}
export interface ConversationView {
  session: Session;
  messages: StoredMessage[];
  actions: ActionView[];
  compaction: Compaction | null;
  contextTokens: number | null;
  cacheSaved: number;
  run: RunSnapshot | null;
  lastRun: { notices: Notice[]; finished: number } | null;
  processes: ProcessView[];
}

// One event with its type and data matched, so checking the type also narrows the data. Events about money carry the new totals.
export type AnyRunEvent = { [T in RunEventType]: { type: T; data: RunEvents[T] & Partial<Money> } }[RunEventType];
export type RunEvent = AnyRunEvent & { seq: number; sessionId: string };
export interface StreamReady extends Money {
  seq: number;
  active: ActiveRun[];
}

export interface SearchHit {
  id: string;
  title: string;
  mode: Mode;
  matches: number;
  snippet: string;
}
export interface FolderEntry {
  name: string;
  path: string;
  project?: boolean;
}
export interface FolderListing {
  path: string;
  parent: string;
  home: string;
  roots: string[];
  folders: FolderEntry[];
  truncated: boolean;
  project: boolean;
}
export interface ChangedFile {
  status: string;
  path: string;
  sensitive: boolean;
  original?: string;
}
export type GitStatus =
  | { available: false; message: string }
  | { available: true; branch: string; tracking: string; files: ChangedFile[]; truncated: boolean; skippedFilters?: string[] };
export interface StorageView {
  file: string;
  databaseBytes: number;
  attachments: { count: number; bytes: number };
  sessions: { id: string; title: string; count: number; bytes: number }[];
}

export interface TurnEstimate {
  model: string;
  inputTokens: number;
  approximate: boolean;
  newTokens: number;
  contextLimit: number | null;
  cacheMode: Settings['cacheMode'];
  costCold: number;
  costWarm: number;
  outputPer1k: number;
  sessionSpent: number;
  sessionLimit: number;
}
export interface BatchPreview {
  files: number;
  characters: number;
  skipped: number;
  skippedExamples: { path: string; reason: string }[];
  likely: number;
  allowance: number;
  model: string;
}
export interface BatchView {
  id: string;
  status: string;
  created: string;
  ended?: string | null;
  note?: string;
  files: number;
  instruction: string;
}

export interface UsageTotals {
  requests: number;
  cost: number;
  saved: number;
  inputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  outputTokens: number;
  thinkingTokens: number;
  webSearches: number;
}
// The same requests with other models. `left` is how many were charged but say nothing about another model, `used` the models that did the work.
export interface Comparison {
  requests: number;
  left: number;
  paid: number;
  used: string[];
  costs: Record<string, number>;
}
export interface UsageDay {
  date: string;
  cost: number;
  estimated: number;
  requests: number;
}
// `pace` is what a day costs, and `monthEnd` what this month will have cost at that pace. Both are null when the app is too new to tell.
// What no provider has confirmed is part of every sum, and `pending` says how much of them it is.
export interface UsageStats {
  pace: number | null;
  monthEnd: number | null;
  total: UsageTotals;
  week: UsageTotals;
  month: UsageTotals;
  compaction: UsageTotals;
  byModel: Record<string, UsageTotals>;
  pending: { requests: number; cost: number };
  days: UsageDay[];
}

// --- MCP servers in Settings ---
// `offered` is the name that the model sees. `tokens` is about what the tool adds to every request of a conversation that has it.
export interface McpToolView extends Omit<McpTool, 'schema' | 'fingerprint'> {
  offered: string;
  parameters: string[];
  tokens: number;
}
export interface McpServerView extends Omit<McpServer, 'tools' | 'handshake'> {
  tools: McpToolView[];
  state: 'stopped' | 'starting' | 'running';
  // Why it stopped, or did not start.
  failure?: string;
}
export interface McpServersView {
  servers: McpServerView[];
  // How many tools are on now, and the most that can be.
  toolsOn: number;
  mostToolsOn: number;
}
