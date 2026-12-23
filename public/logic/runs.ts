// What this page knows about a running conversation. The task itself runs on the server and goes on without the page. The page starts
// from a snapshot and then follows the events that came after it.
import type { ActionView, AnyRunEvent, Notice, RunSnapshot } from '../../src/page-data.ts';
import type { Estimate, Progress } from '../../src/types.ts';

export interface Live {
  kind: string;
  startedAt: number;
  status: string;
  estimate: Estimate | null;
  progress: Progress | null;
  // When `progress` arrived. The server's figures are up to a second old, so the page adds the time since then.
  progressAt: number;
  draft: string;
  thinking: string;
  turnCost: number;
  cacheRead: number;
  estimated: boolean;
  notices: Notice[];
  // The actions that wait for the user, by id.
  waiting: Set<string>;
  // The request that starts the task is on its way, so the server does not list it yet.
  sending: boolean;
  // The user pressed Stop. While the task is still being sent there is nothing to stop yet, so it is stopped as soon as it has started.
  stopping: boolean;
}
export const newLive = (kind: string, startedAt = Date.now()): Live => ({
  kind,
  startedAt,
  status: '',
  estimate: null,
  progress: null,
  progressAt: 0,
  draft: '',
  thinking: '',
  turnCost: 0,
  cacheRead: 0,
  estimated: false,
  notices: [],
  waiting: new Set(),
  sending: false,
  stopping: false
});

export function fromSnapshot(snapshot: RunSnapshot, actions: ActionView[], known?: Live, now = Date.now()): Live {
  const { kind, startedAt, status, estimate, progress, draft, thinking, turnCost, cacheRead, notices } = snapshot;
  return {
    kind,
    startedAt,
    status: status || known?.status || '',
    estimate,
    progress,
    progressAt: now,
    draft,
    thinking,
    turnCost,
    cacheRead,
    estimated: known?.estimated ?? false,
    notices: notices.map(notice => ({ ...notice })),
    waiting: new Set(actions.filter(action => action.status === 'pending').map(action => action.id)),
    sending: false,
    stopping: known?.stopping ?? false
  };
}

// The changes an event makes to what is shown while the task runs. Messages and actions belong to the open conversation (see core/tasks.ts).
export function follow(live: Live, { type, data }: AnyRunEvent, now = Date.now()) {
  switch (type) {
    case 'text':
      live.draft += data.text;
      break;
    case 'thinking':
      live.thinking += data.text;
      break;
    case 'message':
      live.draft = '';
      live.thinking = '';
      break;
    case 'status':
      live.status = data.text;
      break;
    case 'estimate':
      live.estimate = data;
      break;
    case 'progress':
      live.progress = data;
      live.progressAt = now;
      break;
    case 'usage':
      live.turnCost += data.cost || 0;
      live.cacheRead += data.tokens?.cache_read_input_tokens || 0;
      live.progress = null;
      if (data.estimated) live.estimated = true;
      break;
    case 'action':
      if (data.status === 'pending') live.waiting.add(data.id);
      else live.waiting.delete(data.id);
      break;
    case 'notice':
      live.notices.push({ text: data.text, error: false });
      break;
    case 'error':
      live.notices.push({ text: data.message, error: true, ...(data.ways ? { ways: data.ways } : {}) });
  }
}

// Something worth saying while nothing seems to happen. 'lost': nothing at all has arrived for a while, not even a sign of life.
type Silence = 'thinking' | 'waiting' | 'lost' | null;
export function silence(live: Live, now = Date.now()): { why: Silence; ms: number } {
  const { progress } = live;
  if (!progress || live.waiting.size) return { why: null, ms: 0 };
  const since = now - (live.progressAt || now);
  const quiet = progress.quietMs + since;
  const silent = progress.silentMs + since;
  if (quiet > 45000) return { why: 'lost', ms: quiet };
  if (progress.phase === 'thinking' && silent > 4000) return { why: 'thinking', ms: silent };
  return { why: progress.phase === 'waiting' && silent > 8000 ? 'waiting' : null, ms: silent };
}
