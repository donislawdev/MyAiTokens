// Running the model: sending a message, following the running tasks, stopping them, and answering what they ask.
import { runAgent } from '../../agent/turn.ts';
import { checkThinking, sessionSettings } from '../../conversation/thinking.ts';
import { LimitError } from '../../costs/budget.ts';
import { getPrice } from '../../costs/pricing.ts';
import { errorMessage, isInteger } from '../../values.ts';
import { fail, openStream, route, type Call, type Route } from '../http.ts';
import { readMessage, saveMessage } from '../message.ts';
import type { AppState } from '../state.ts';

async function sendMessage(state: AppState, { params: [id], body, send, response }: Call) {
  const { store, connections, runs, approvals, processes, servers, screenshot } = state;
  state.conversation(id);
  state.requireIdle(id);
  // Images and PDFs arrive as base64, which makes this the only route that needs a large body.
  const input = await body(22e6);
  state.requireIdle(id);
  await connections.prepare(store.settingsFor(state.conversation(id)).model);
  state.requireIdle(id);
  const session = state.conversation(id);
  const settings = sessionSettings(store, session, connections);
  const model = connections.describe(settings.model);
  connections.require(settings.model);
  if (!getPrice(settings.model, settings.priceOverrides)) throw fail('Configure pricing for this model in Settings.');
  if (session.mode === 'code' && model.tools === false) {
    throw fail(
      `${model.name} cannot use tools, and a Code conversation needs them to read files. Choose another model, or ask in a Chat conversation.`
    );
  }
  const { maxTokens } = input;
  if (maxTokens !== undefined && !(isInteger(maxTokens) && maxTokens >= 128 && maxTokens <= settings.maxTokens)) {
    throw fail('An answer can be shorter than the length in Settings, but not longer.');
  }
  checkThinking({ ...settings, maxTokens: maxTokens ?? settings.maxTokens }, model); // Says now, not in the middle of the task, when the settings do not fit together.
  const next = readMessage(store, session, input, model);
  const run = runs.start(id, 'run');
  const emit = state.emitFor(run);
  // The run belongs to the server and keeps going when the browser goes away (a sleeping tab, a reload, a lost connection).
  // A browser that sends `detach` follows it through /api/events and can leave and come back. Without it, the response
  // is an event stream for this one run. Closing that stream ends the stream only, never the work.
  if (input.detach === true) send({ started: true, seq: runs.seq }, 202);
  else {
    const stream = openStream(response, () => unsubscribe());
    const unsubscribe = runs.subscribe(event => {
      if (event.sessionId !== id) return;
      stream.event(event.type, event.data);
      if (event.type === 'done') response.end();
    });
  }
  const work = async () => {
    try {
      saveMessage(store, session, next);
      await runAgent({
        store,
        session,
        models: connections,
        emit,
        signal: run.controller.signal,
        approve: approvals.forRun(emit),
        screenshot,
        processes,
        servers,
        maxTokens
      });
    } catch (error) {
      emit('error', {
        message: errorMessage(error) || 'The request was interrupted.',
        ways: error instanceof LimitError && error.ways.length ? error.ways : undefined
      });
    } finally {
      state.finish(run);
    }
  };
  void work(); // The work does not wait for this request to end.
}

// One stream carries the events of every running conversation. A browser that reconnects sends the number of the last event
// it saw (the standard Last-Event-ID header) and receives what it missed. If that is no longer possible it is told to reload.
function followTasks(state: AppState, streams: Set<Call['response']>, { request, response, url }: Call) {
  const { runs } = state;
  const last = String(request.headers['last-event-id'] ?? url.searchParams.get('after') ?? '');
  const stream = openStream(response, () => {
    unsubscribe();
    streams.delete(response);
  });
  const missed = last && Number.isFinite(Number(last)) ? runs.since(Number(last)) : [];
  stream.raw('retry: 2000\n\n');
  if (missed === null) stream.event('resync', { seq: runs.seq });
  stream.event('ready', { seq: runs.seq, active: runs.brief(), ...state.money() });
  for (const event of missed || []) stream.event('run', event, event.seq);
  const unsubscribe = runs.subscribe(event => stream.event('run', event, event.seq));
  streams.add(response);
}

// `streams` are the open event streams, closed when the app stops.
export const taskRoutes = (state: AppState, streams: Set<Call['response']>): Route[] => [
  route('GET', '/api/events', call => followTasks(state, streams, call)),
  route('POST', '/api/sessions/:id/run', call => sendMessage(state, call)),
  route('POST', '/api/sessions/:id/stop', ({ params: [id] }) => {
    state.conversation(id);
    state.runs.get(id)?.controller.abort(new Error('Stopped by the user.'));
    return { ok: true };
  }),
  route('POST', '/api/actions/:id', async ({ params: [id], body }) => {
    state.approvals.answer(id, await body());
    return { ok: true };
  }),
  // The person can look at a background process and stop it at any time. No run needs to be active.
  route('GET', '/api/processes/:id', ({ params: [id] }) => processFor(state, id)),
  route('POST', '/api/processes/:id/stop', async ({ params: [id] }) => {
    await state.processes.stop(processFor(state, id).id);
    return { ok: true };
  })
];

function processFor(state: AppState, id: string) {
  const item = state.processes.output(id);
  if (!item) throw fail('This process is no longer known.', 404);
  return item;
}
