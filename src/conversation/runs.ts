// Background runs. A model task belongs to the server, not to the browser tab that started it: it keeps going when the tab
// sleeps, reloads, or loses its connection. Any tab can pick it up again from a snapshot plus the events that came after it.
//
// Every event gets a number that grows across all conversations. A client remembers the last number it saw; after a dropped
// connection it asks for everything after it, or, when that is no longer available, loads the conversation again.

import type { ActiveRun, AnyRunEvent, Notice, RunEvent, RunSnapshot } from '../page-data.ts';
import type { Estimate, Progress, RunEvents, RunEventType } from '../types.ts';

interface Live {
  draft: string;
  thinking: string;
  status: string;
  estimate: Estimate | null;
  progress: Progress | null;
  turnCost: number;
  cacheRead: number;
  outputs: Record<string, string>;
  notices: Notice[];
  waiting: Set<string>;
}
export interface Run {
  sessionId: string;
  kind: string;
  controller: AbortController;
  startedAt: number;
  reserved: Map<string, number>;
  live: Live;
}
type Listener = (event: RunEvent) => void;

const blank = (): Live => ({
  draft: '',
  thinking: '',
  status: '',
  estimate: null,
  progress: null,
  turnCost: 0,
  cacheRead: 0,
  outputs: {},
  notices: [],
  waiting: new Set()
});

// Keeps the part of a run that the screen shows but the database does not: the answer being written, reasoning, live command output.
function reduce(run: Run, { type, data }: AnyRunEvent) {
  const live = run.live;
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
      break;
    case 'usage':
      live.turnCost += data.cost || 0;
      live.cacheRead += data.tokens?.cache_read_input_tokens || 0;
      live.progress = null;
      break;
    case 'output':
      live.outputs[data.id] = ((live.outputs[data.id] || '') + data.text).slice(-64000);
      break;
    case 'notice':
      live.notices = [...live.notices, { text: data.text, error: false }].slice(-50);
      break;
    case 'error':
      live.notices = [...live.notices, { text: data.message, error: true, ...(data.ways ? { ways: data.ways } : {}) }].slice(-50);
      break;
    case 'action':
      if (data.status === 'pending') live.waiting.add(data.id);
      else live.waiting.delete(data.id);
      break;
    case 'reserve':
      run.reserved.set(data.id, data.amount);
      break;
    case 'settle':
      run.reserved.delete(data.id);
  }
}

export class Runs {
  active = new Map<string, Run>(); // conversation id -> run
  readonly recent = new Map<string, { notices: Notice[]; finished: number }>(); // conversation id -> what the last finished run left to read (notices and errors)
  readonly log: (RunEvent & { bytes: number })[] = [];
  bytes = 0;
  seq = 0;
  readonly maxBytes: number;
  readonly listeners = new Set<Listener>();
  constructor({ maxBytes = 4e6 } = {}) {
    this.maxBytes = maxBytes;
  }
  get size() {
    return this.active.size;
  }
  has(id: string) {
    return this.active.has(id);
  }
  get(id: string) {
    return this.active.get(id) || null;
  }
  ids() {
    return [...this.active.keys()];
  }
  brief(): ActiveRun[] {
    return [...this.active.values()].map(run => ({
      id: run.sessionId,
      kind: run.kind,
      startedAt: run.startedAt,
      waiting: run.live.waiting.size
    }));
  }
  // Money that is only reserved for requests in flight. It is counted by the spending guard but is not spent yet.
  reservedTotal() {
    let total = 0;
    for (const run of this.active.values()) for (const amount of run.reserved.values()) total += amount;
    return total;
  }
  isReserved(usageId: string) {
    for (const run of this.active.values()) if (run.reserved.has(usageId)) return true;
    return false;
  }
  start(sessionId: string, kind: string): Run {
    const run: Run = { sessionId, kind, controller: new AbortController(), startedAt: Date.now(), reserved: new Map(), live: blank() };
    this.active.set(sessionId, run);
    this.recent.delete(sessionId);
    this.emit(run, 'start', { kind, startedAt: run.startedAt });
    return run;
  }
  emit<T extends RunEventType>(run: Run, type: T, data: RunEvents[T]): number {
    const event = { seq: ++this.seq, sessionId: run.sessionId, type, data } as RunEvent;
    reduce(run, event);
    const bytes = JSON.stringify(data).length + 80;
    this.log.push({ ...event, bytes });
    this.bytes += bytes;
    while (this.bytes > this.maxBytes && this.log.length > 1) this.bytes -= this.log.shift()?.bytes ?? 0;
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        /* One broken viewer must not stop the run. */
      }
    }
    return event.seq;
  }
  // `data` is evaluated after the run has been removed, so totals no longer include its reservations.
  finish(run: Run, data: () => RunEvents['done'] = () => ({})): number {
    if (this.active.get(run.sessionId) === run) this.active.delete(run.sessionId);
    run.reserved.clear();
    this.recent.set(run.sessionId, { notices: run.live.notices, finished: Date.now() });
    if (this.recent.size > 50) this.recent.delete([...this.recent.keys()][0]);
    return this.emit(run, 'done', data());
  }
  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  // Events after `seq`, or null when they are no longer kept (or the server has restarted since) and the client must reload.
  since(seq: number): RunEvent[] | null {
    const first = this.log[0]?.seq ?? this.seq + 1;
    if (!Number.isFinite(seq) || seq > this.seq || seq < first - 1) return null;
    return this.log.filter(event => event.seq > seq).map(({ bytes, ...event }) => event as RunEvent);
  }
  // What a client needs to continue watching a run: everything up to `seq` is already included.
  snapshot(id: string): RunSnapshot | null {
    const run = this.active.get(id);
    if (!run) return null;
    const { draft, thinking, status, estimate, progress, turnCost, cacheRead, outputs, notices, waiting } = run.live;
    return {
      kind: run.kind,
      startedAt: run.startedAt,
      seq: this.seq,
      draft,
      thinking,
      status,
      estimate,
      progress,
      turnCost,
      cacheRead,
      outputs,
      notices,
      waiting: waiting.size
    };
  }
  stopAll(reason: string) {
    for (const run of this.active.values()) run.controller.abort(new Error(reason));
  }
}
