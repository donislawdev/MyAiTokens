// What the page knows. Everything on the screen is drawn from here. Whoever changes something here says so with changed() (changes.ts).
import type { ActionView, AppSummary, ConversationView, GitStatus, Notice } from '../../src/page-data.ts';
import type { Mode, SessionSummary } from '../../src/types.ts';
import { modelInfo, providerOf } from '../logic/models.ts';
import type { Live } from '../logic/runs.ts';
import { t } from '../texts/index.ts';
import { isFlag, readPreference } from './preferences.ts';

export type PanelTab = 'overview' | 'activity' | 'files' | 'git';
interface TurnCost {
  cost: number;
  cached: number;
  estimated: boolean;
}

// On a narrow window the panel lies over the conversation, so it is never there by itself. The same width is in styles/layout.css.
export const panelFits = matchMedia('(width >= 75rem)');
// It has little to say before there is a conversation, so somebody who sees the app for the first time does not find it open.
export const panelWanted = (usual = page.app.sessions.length > 0) => readPreference('panelOpen', usual, isFlag);
export const page = {
  // Loaded before anything is drawn.
  app: {} as AppSummary,
  // The open conversation, or null while a new one is being prepared.
  open: null as ConversationView | null,
  // A conversation that is on its way from the server.
  opening: null as string | null,
  // What a new conversation will start with.
  next: { mode: 'chat' as Mode, project: '', instructions: '' },
  // What each running conversation is doing, by its id.
  runs: new Map<string, Live>(),
  // What running commands have printed so far, by the id of the action.
  outputs: new Map<string, string>(),
  lastTurn: new Map<string, TurnCost>(),
  // Something that went wrong here and not in a task: a message that could not be sent.
  problems: [] as Notice[],
  // A message is being sent, and the server has not confirmed it yet.
  sending: false,
  files: null as { files: string[]; capped: boolean } | null,
  git: null as GitStatus | null,
  connected: true,
  sidebarOpen: false,
  panelOpen: false,
  panelTab: 'overview' as PanelTab
};

export const openId = () => page.open?.session.id ?? null;
export const mode = (): Mode => page.open?.session.mode ?? page.next.mode;
export const project = () => page.open?.session.repo ?? page.next.project;
export const model = () => page.open?.session.model || page.app.settings.model;
export const live = () => (page.open ? (page.runs.get(page.open.session.id) ?? null) : null);
export const busy = () => page.sending || !!live();
export const summaryOf = (id: string): SessionSummary | undefined => page.app.sessions.find(session => session.id === id);
export const titleOf = (id: string) => summaryOf(id)?.title || t('conversation.untitled');

// How the model of the open conversation is called in sentences, and who runs it.
export const assistant = () => providerOf(page.app, model())?.assistant ?? t('message.assistant');
export const company = () => providerOf(page.app, model())?.company ?? t('message.provider');
export const modelName = (id: string) => modelInfo(page.app, id).name;
// Whether the model in use runs on this computer: nothing is sent out, and nothing is charged.
export const here = () => !!providerOf(page.app, model())?.local;
// How many tools of MCP servers the first message takes with it. After that, a conversation keeps the ones it has.
export const serverTools = () => (page.open?.messages.length || modelInfo(page.app, model()).tools === false ? 0 : page.app.serverTools);
export const keyMissing = () => providerOf(page.app, model())?.configured !== true;

export const waitingActions = (): ActionView[] => (live() ? (page.open?.actions.filter(action => action.status === 'pending') ?? []) : []);
