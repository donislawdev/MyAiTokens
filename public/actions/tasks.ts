// Following the running conversations. A task runs on the server, several at a time, and goes on when this page sleeps, reloads, or loses
// its connection. One stream carries the events of all of them, and whatever happened while the page was away is loaded again.
import type { ActionView, ActiveRun, AppSummary, Bootstrap, ConversationView, Money, RunEvent, StreamReady } from '../../src/page-data.ts';
import { follow, fromSnapshot, newLive } from '../logic/runs.ts';
import { toast } from '../parts/toast.ts';
import { money, t } from '../texts/index.ts';
import { get, messageOf, post, useToken } from '../core/api.ts';
import { attention } from '../core/attention.ts';
import { changed } from '../core/changes.ts';
import { switchComposer } from '../core/composer.ts';
import { openId, page, summaryOf, titleOf } from '../core/page.ts';

// Events of a conversation that is being loaded wait here. Its snapshot says which of them it already contains.
const queued = new Map<string, RunEvent[]>();
const included = new Map<string, number>();
let source: EventSource | null = null;
let lastSeq = 0;
let wasConnected = false;
let catchingUp = false;
let retry: ReturnType<typeof setTimeout> | undefined;
let ticker: ReturnType<typeof setInterval> | undefined;

const applyMoney = (totals: Partial<Money>) => {
  for (const name of ['spent', 'inFlight', 'spentToday', 'spentMonth'] as const) {
    const amount = totals[name];
    if (typeof amount === 'number') page.app[name] = amount;
  }
};
export async function refreshApp() {
  page.app = await get<AppSummary>('/api/state');
  changed('app');
}

// Once a second, so that the time and the estimated cost move even when nothing arrives.
export function startTicker() {
  if (ticker) return;
  ticker = setInterval(() => {
    if (page.runs.size) changed('run');
    else {
      clearInterval(ticker);
      ticker = undefined;
    }
  }, 1000);
}

// --- Opening a conversation ---
function takeOver(id: string, loaded: ConversationView) {
  const known = page.runs.get(id);
  if (!loaded.run) return;
  included.set(id, loaded.run.seq);
  page.runs.set(id, fromSnapshot(loaded.run, loaded.actions, known));
  for (const [action, text] of Object.entries(loaded.run.outputs)) page.outputs.set(action, text);
  if (loaded.run.estimate) loaded.contextTokens = loaded.run.estimate.inputTokens;
  startTicker();
}
function replay(id: string) {
  const events = queued.get(id) ?? [];
  queued.delete(id);
  for (const event of events) applyNew(event);
}
let latest = 0;
// `again`: the same conversation is loaded once more to catch up, so what the user is doing in it stays as it is.
export async function loadConversation(id: string, { again = false } = {}) {
  const turn = ++latest;
  if (!again) {
    page.opening = id;
    changed('open');
  }
  if (!queued.has(id)) queued.set(id, []);
  let loaded: ConversationView;
  try {
    loaded = await get<ConversationView>(`/api/sessions/${encodeURIComponent(id)}`);
  } catch (error) {
    replay(id);
    if (turn === latest) {
      page.opening = null;
      changed('open');
    }
    throw error;
  }
  takeOver(id, loaded);
  if (turn !== latest) {
    replay(id);
    return;
  } // Another conversation was opened meanwhile.
  const other = openId() !== id;
  page.open = loaded;
  page.opening = null;
  if (other) {
    page.problems = [];
    page.files = null;
    page.git = null;
    switchComposer(id);
    changed('files', 'git');
  }
  replay(id);
  // It ended while this page was away, so the event that says so never came.
  if (!loaded.run && page.runs.get(id)?.sending === false) {
    page.runs.delete(id);
    void refreshApp().catch(() => {});
  }
  changed('open', 'app', 'run');
}

// --- Events ---
const applyNew = (event: RunEvent) => {
  if (event.seq > (included.get(event.sessionId) ?? 0)) apply(event);
};
function receive(event: RunEvent) {
  const waiting = queued.get(event.sessionId);
  if (waiting) waiting.push(event);
  else applyNew(event);
}
// The server has the task now, so a Stop that came too early can take effect.
export function started(id: string) {
  const live = page.runs.get(id);
  if (!live) return;
  live.sending = false;
  if (live.stopping) post(`/api/sessions/${id}/stop`).catch(error => toast(messageOf(error), { kind: 'bad' }));
}
function apply(event: RunEvent) {
  const { sessionId: id, type, data } = event;
  if (type === 'start') {
    begun(id, data);
    return;
  }
  if (type === 'done') {
    void finish(id, data);
    return;
  }
  const live = page.runs.get(id);
  if (!live) return; // Its start was missed. The next time the page catches up, it is there.
  follow(live, event);
  changed('run');
  const here = id === openId() ? page.open : null;
  switch (type) {
    case 'message':
      if (here && !here.messages.some(message => message.id === data.id)) {
        here.messages.push(data);
        changed('open');
      }
      break;
    case 'estimate':
      applyMoney(data);
      if (here) here.contextTokens = data.inputTokens;
      changed('app');
      break;
    case 'usage': {
      const summary = summaryOf(id);
      applyMoney(data);
      if (summary) summary.cost += data.cost || 0;
      changed('app');
      break;
    }
    case 'output':
      page.outputs.set(data.id, `${page.outputs.get(data.id) ?? ''}${data.text}`.slice(-64000));
      break;
    case 'action':
      actionChanged(id, data, here);
      break;
  }
}
function begun(id: string, { kind, startedAt }: Extract<RunEvent, { type: 'start' }>['data']) {
  if (page.runs.has(id)) started(id);
  else page.runs.set(id, newLive(kind, startedAt));
  startTicker();
  changed('run', 'app', 'open');
  // It was started in another window. The list needs it, and what is said about it later needs its name.
  if (!summaryOf(id)) void refreshApp().catch(() => {});
}
// The address names the open conversation, so changing it opens another one (see app.ts).
const show = (id: string) => {
  location.hash = `#/${id}`;
};
function actionChanged(id: string, action: ActionView, here: ConversationView | null) {
  if (action.status === 'pending') {
    attention(t('notify.decision'), t('notify.decisionIn', { title: titleOf(id) }));
    if (!here) {
      toast(t('notify.decisionIn', { title: titleOf(id) }), { icon: 'question', action: { label: t('notify.open'), run: () => show(id) } });
    }
  }
  changed('app');
  if (!here) return;
  const index = here.actions.findIndex(item => item.id === action.id);
  if (index < 0) here.actions.push(action);
  else here.actions[index] = action;
  changed('open');
  if (action.status !== 'completed') return;
  if (action.kind === 'file') {
    page.files = null;
    page.git = null;
    changed('files', 'git');
  }
  if (action.kind === 'command') {
    page.git = null;
    changed('git');
  }
}

// The server says that the task ended, or this page finds out that it ended while it was away. Calling it twice does no harm.
async function finish(id: string, totals: Partial<Money> = {}) {
  const live = page.runs.get(id);
  if (!live) return;
  page.runs.delete(id);
  applyMoney(totals);
  if (live.kind === 'run') {
    page.lastTurn.set(id, { cost: live.turnCost, cached: live.cacheRead, estimated: live.estimated });
    attention(t('notify.finished'), t('notify.finishedIn', { title: titleOf(id), cost: money(live.turnCost) }));
    if (id !== openId()) {
      toast(t('notify.finishedIn', { title: titleOf(id), cost: money(live.turnCost) }), {
        kind: 'good',
        action: { label: t('notify.open'), run: () => show(id) }
      });
    }
  }
  changed('run', 'app', 'open');
  try {
    await Promise.all([refreshApp(), id === openId() ? loadConversation(id, { again: true }) : null]);
  } catch (error) {
    toast(messageOf(error), { kind: 'bad' });
  }
}

function matchRuns(active: ActiveRun[]) {
  for (const { id, kind, startedAt } of active) if (!page.runs.has(id)) page.runs.set(id, newLive(kind, startedAt));
  for (const [id, live] of page.runs) if (!live.sending && !active.some(run => run.id === id)) void finish(id);
  startTicker();
  changed('run', 'app');
}
async function catchUp() {
  if (catchingUp) return;
  catchingUp = true;
  try {
    await refreshApp();
    matchRuns(page.app.activeSessions);
    const id = openId();
    if (id && !page.opening) await loadConversation(id, { again: true });
  } catch {
    /* The stream keeps trying, and the bar at the top says so. */
  } finally {
    catchingUp = false;
  }
}

// --- The connection ---
function setConnected(on: boolean) {
  if (page.connected !== on) {
    page.connected = on;
    changed('layout');
  }
}
// The browser reconnects by itself and says which event it saw last, so a short break loses nothing.
export function connect() {
  clearTimeout(retry);
  source?.close();
  const stream = (source = new EventSource('/api/events'));
  stream.addEventListener('ready', event => {
    const ready: StreamReady = JSON.parse(event.data);
    if (ready.seq < lastSeq) included.clear(); // The server was started again and counts from the beginning.
    lastSeq = ready.seq;
    applyMoney(ready);
    setConnected(true);
    const again = wasConnected;
    wasConnected = true;
    matchRuns(ready.active);
    if (again) void catchUp();
  });
  stream.addEventListener('run', event => {
    const run: RunEvent = JSON.parse(event.data);
    lastSeq = run.seq;
    receive(run);
  });
  stream.onerror = () => {
    setConnected(false);
    // A restarted server does not know this page any more, and the browser stops trying.
    if (stream.readyState === EventSource.CLOSED) retry = setTimeout(startAgain, 2000);
  };
}
export async function begin() {
  const { csrf, ...app } = await get<Bootstrap>('/api/bootstrap');
  useToken(csrf);
  page.app = app;
}
async function startAgain() {
  try {
    await begin();
    included.clear();
    lastSeq = 0;
    changed('app');
    connect();
  } catch {
    retry = setTimeout(startAgain, 3000);
  }
}
// The browser can also say that it is online, or that the page is visible, before the page has started. The server does not know it yet then.
const wake = (missed: boolean) => {
  if (!source) return;
  if (source.readyState === EventSource.CLOSED) connect();
  if (missed) void catchUp();
};

// A page in the background can be frozen or lose its connection.
let hiddenAt = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    return;
  }
  wake(Date.now() - hiddenAt > 3000);
});
globalThis.addEventListener('online', () => wake(true));
globalThis.addEventListener('pageshow', event => {
  if (event.persisted) {
    connect();
    void catchUp();
  }
});
