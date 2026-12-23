// What the parts of one running turn share: the conversation, its settings, and the ways to reach the user, the API, and the project.
import type { Outputs } from '../project/checks.ts';
import type { FolderSet } from '../project/folders.ts';
import type { Processes } from '../project/processes.ts';
import type { Workspace } from '../project/workspace.ts';
import type { ModelAccess, ProviderDefinition } from '../providers/contract.ts';
import type { Store } from '../data/store.ts';
import type { Action, Emit, HistoryMessage, ModelInfo, Session, Settings, ToolInput, ToolResultPart, ToolUseBlock } from '../types.ts';
import type { Actions } from './actions.ts';
import type { CarefulMode } from './careful.ts';
import type { PaidRequests } from '../costs/paid-request.ts';

// How a proposal was decided: false (rejected or no answer), true (the user), 'auto' (the approval mode or an allowed command),
// or the user's words, for a question.
export type Decision = boolean | string;
export type Approve = (action: Action, signal: AbortSignal) => Promise<Decision>;
export type TakeScreenshot = (input: {
  session: Session;
  path: string;
  width: number;
  height: number;
  signal: AbortSignal;
}) => Promise<Uint8Array>;

export interface TurnContext {
  store: Store;
  session: Session;
  settings: Settings;
  signal: AbortSignal;
  emit: Emit;
  approve: Approve;
  history: HistoryMessage[];
  // `provider` says who answers (its name, what it understands); `models` is the way to ask it.
  model: ModelInfo;
  provider: ProviderDefinition;
  models: ModelAccess;
  careful: CarefulMode;
  actions: Actions;
  requests: PaidRequests;
}
// A Code conversation also has a project, the folders added to it, and programs it may start.
export interface CodeContext extends TurnContext {
  folders: FolderSet;
  workspace: Workspace;
  outputs: Outputs;
  processes: Processes | null;
  screenshot: TakeScreenshot | null;
}

export interface ToolOutcome {
  content: string | ToolResultPart[];
  failed?: boolean;
}
type ToolHandler = (
  input: ToolInput,
  call: ToolUseBlock
) => string | ToolResultPart[] | ToolOutcome | Promise<string | ToolResultPart[] | ToolOutcome>;
export type ToolHandlers = Record<string, ToolHandler>;
