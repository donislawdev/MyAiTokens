// Turns that keep running without a browser, and several at once.
import assert from 'node:assert/strict';
import test from 'node:test';
import { RequestProgress } from '../src/agent/progress.ts';
import { Runs } from '../src/conversation/runs.ts';
import type { Progress } from '../src/types.ts';
import { appFixture, readEvents, textResponse } from './support/app.ts';
import { finished, gate, until, wait } from './support/helpers.ts';

test('a run keeps going and settles when the browser connection closes', async t => {
  const hold = gate();
  const started = gate();
  const app = await appFixture(t, {
    message: async (body, auth, { text: onText, usage: onUsage }) => {
      started.release();
      await hold.promise;
      const result = textResponse('Finished while nobody was watching.');
      onText(result.content[0].text);
      onUsage(result.usage);
      return result;
    }
  });
  const session = await app.create();
  const response = await app.request(`/api/sessions/${session.id}/run`, { text: 'Hello' });
  const reader = response.body!.getReader();
  await reader.read();
  await started.promise;
  await reader.cancel();
  await wait(60);
  assert.equal(app.runs.has(session.id), true);
  hold.release();
  await until(() => !app.runs.has(session.id), 'the run to finish');
  const messages = app.store.messages.of(session.id);
  assert.equal(messages.length, 2);
  assert.match(messages[1].content[0].text, /nobody was watching/);
  assert.equal(app.store.spending.ledger()[0].estimated, 0);
  assert.equal(app.store.spending.total(), 0.0004);
});

test('a detached run is followed through one event stream with numbered events, live progress, and a final done', async t => {
  const app = await appFixture(t, {
    message: async (body, auth, { text: onText, usage: onUsage, thinking: onThinking }) => {
      onThinking('');
      await wait(1150);
      const result = textResponse('Slow answer.');
      onText(result.content[0].text);
      onUsage(result.usage);
      return result;
    }
  });
  const session = await app.create();
  const events: any[] = [];
  const stream = readEvents(await app.request('/api/events'), list => {
    events.push(...list.splice(0));
    return finished(events, session.id);
  });
  await until(() => events.some(event => event.type === 'ready'), 'the stream to open');
  const started = await app.run(session, 'Hello');
  assert.equal(started.status, 202);
  await stream;
  const mine = events.filter(event => event.type === 'run' && event.data.sessionId === session.id);
  const types = mine.map(event => event.data.type);
  for (const type of ['start', 'estimate', 'reserve', 'progress', 'text', 'message', 'settle', 'usage', 'done']) {
    assert.ok(types.includes(type), type);
  }
  assert.ok(mine.every((event, index) => index === 0 || event.data.seq > mine[index - 1].data.seq));
  assert.ok(mine.every(event => String(event.data.seq) === event.id));
  const progress = mine.filter(event => event.data.type === 'progress').map(event => event.data.data);
  assert.ok(progress.length >= 2, 'progress is reported while the model is quiet');
  assert.ok(progress.some(item => item.phase === 'thinking') && progress.every(item => item.inputTokens > 0 && item.cost > 0));
  const usage = mine.find(event => event.data.type === 'usage').data.data;
  assert.equal(usage.inFlight, 0);
  assert.equal(usage.spent, 0.0004);
});

test('a client that reconnects receives what it missed, and is told to reload when that is no longer possible', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  await (await app.run(session, 'Hello')).arrayBuffer();
  await until(() => !app.runs.has(session.id), 'the run to finish');
  const seqs = [...app.runs.log.map(event => event.seq)];
  const resumed = await readEvents(await app.request('/api/events', undefined, { headers: { 'last-event-id': String(seqs[1]) } }), events =>
    finished(events, session.id)
  );
  const replayed = resumed.filter(event => event.type === 'run').map(event => event.data.seq);
  assert.deepEqual(
    replayed,
    seqs.filter(seq => seq > seqs[1])
  );
  assert.ok(!resumed.some(event => event.type === 'resync'));
  const lost = await readEvents(await app.request('/api/events', undefined, { headers: { 'last-event-id': '999999' } }), events =>
    events.some(event => event.type === 'ready')
  );
  assert.deepEqual(
    lost.map(event => event.type),
    ['resync', 'ready']
  );
});

test('conversations run at the same time; only settings that a running request would not see are locked', async t => {
  const hold = gate();
  let started = 0;
  const app = await appFixture(t, {
    message: async (body, auth, { text: onText, usage: onUsage }) => {
      started++;
      await hold.promise;
      const result = textResponse();
      onText(result.content[0].text);
      onUsage(result.usage);
      return result;
    }
  });
  const [first, second, idle] = [await app.create(), await app.create(), await app.create()];
  assert.equal((await app.run(first, 'One')).status, 202);
  assert.equal((await app.run(second, 'Two')).status, 202);
  await until(() => started === 2, 'both requests to start');
  const state = await (await app.request('/api/state')).json();
  assert.deepEqual(state.activeSessions.map(item => item.id).sort(), [first.id, second.id].sort());
  assert.ok(state.inFlight > 0.08, 'both reservations are counted as in flight');
  assert.ok(state.spent < 1e-9, 'reserved money is not shown as spent');
  assert.equal((await app.run(first, 'Again')).status, 409);
  assert.equal((await app.request('/api/settings', { budget: 10 })).status, 409);
  assert.equal((await app.request('/api/settings', { thinkingLevel: 'high' })).status, 200);
  assert.equal((await app.request('/api/settings', { thinkingLevel: 'low', sessionId: first.id })).status, 409);
  assert.equal((await app.request(`/api/sessions/${idle.id}`, { model: 'claude-sonnet-5-5' }, { method: 'PATCH' })).status, 200);
  assert.equal((await app.request(`/api/sessions/${first.id}`, { model: 'claude-sonnet-5-5' }, { method: 'PATCH' })).status, 409);
  assert.equal((await app.request(`/api/sessions/${first.id}`, undefined, { method: 'DELETE' })).status, 409);
  assert.equal((await app.run(idle, 'Three')).status, 202);
  hold.release();
  await until(() => app.runs.size === 0, 'all runs to finish');
  for (const session of [first, second, idle]) assert.equal(app.store.messages.of(session.id).length, 2);
  assert.equal(app.store.spending.ledger().length, 3);
  assert.ok(app.store.spending.ledger().every(entry => entry.estimated === 0));
  assert.equal((await app.request('/api/settings', { budget: 10 })).status, 200);
});

test('stopping one conversation leaves the others running, and a snapshot of a running one includes what is on screen', async t => {
  const hold = gate();
  let started = 0;
  const app = await appFixture(t, {
    message: async (body, auth, { text: onText, usage: onUsage, thinking: onThinking }) => {
      started++;
      onThinking('');
      onThinking('Considering.');
      onText('Partial words');
      await Promise.race([
        hold.promise,
        new Promise((resolve, reject) => auth.signal!.addEventListener('abort', () => reject(auth.signal!.reason)))
      ]);
      const result = textResponse();
      onUsage(result.usage);
      return result;
    }
  });
  const [first, second] = [await app.create(), await app.create()];
  await app.run(first, 'One');
  await app.run(second, 'Two');
  await until(() => started === 2, 'both requests to start');
  const detail = await (await app.request(`/api/sessions/${first.id}`)).json();
  assert.equal(detail.run.kind, 'run');
  assert.equal(detail.run.draft, 'Partial words');
  assert.equal(detail.run.thinking, 'Considering.');
  assert.ok(detail.run.estimate.inputTokens > 0);
  assert.ok(detail.run.seq > 0);
  await app.request(`/api/sessions/${first.id}/stop`, {});
  await until(() => !app.runs.has(first.id), 'the stopped run to end');
  assert.equal(app.runs.has(second.id), true);
  const after = await (await app.request(`/api/sessions/${first.id}`)).json();
  assert.equal(after.run, null);
  assert.ok(after.lastRun.notices.some(item => item.error && /Stopped/.test(item.text)));
  hold.release();
  await until(() => app.runs.size === 0, 'the other run to finish');
  assert.equal(app.store.messages.of(second.id).length, 2);
});

test('the run registry numbers events, trims old ones, and builds snapshots', () => {
  const runs = new Runs({ maxBytes: 600 });
  const run = runs.start('s1', 'run');
  runs.emit(run, 'text', { text: 'Hel' });
  runs.emit(run, 'text', { text: 'lo' });
  runs.emit(run, 'thinking', { text: 'hm' });
  runs.emit(run, 'reserve', { id: 'u1', amount: 0.5 });
  assert.equal(runs.reservedTotal(), 0.5);
  assert.equal(runs.isReserved('u1'), true);
  runs.emit(run, 'action', { id: 'a1', status: 'pending' } as any);
  const snapshot = runs.snapshot('s1');
  assert.deepEqual([snapshot!.draft, snapshot!.thinking, snapshot!.waiting, snapshot!.seq], ['Hello', 'hm', 1, 6]);
  runs.emit(run, 'message', {} as any);
  runs.emit(run, 'settle', { id: 'u1' });
  assert.equal(runs.snapshot('s1')!.draft, '');
  assert.equal(runs.reservedTotal(), 0);
  assert.deepEqual(
    runs.since(5)!.map(event => event.seq),
    [6, 7, 8]
  );
  assert.equal(runs.since(99), null);
  assert.equal(runs.since(Number.NaN), null);
  for (let index = 0; index < 40; index++) runs.emit(run, 'text', { text: 'x'.repeat(40) });
  assert.equal(runs.since(2), null, 'events that were trimmed cannot be replayed');
  assert.ok(runs.since(runs.seq - 1)!.length === 1);
  runs.emit(run, 'error', { message: 'Broke' });
  runs.finish(run, () => ({ ok: true }));
  assert.equal(runs.has('s1'), false);
  assert.equal(runs.snapshot('s1'), null);
  assert.deepEqual(runs.recent.get('s1')!.notices, [{ text: 'Broke', error: true }]);
  assert.equal(runs.since(runs.seq - 1)![0].type, 'done');
});

test('the words of an answer are a sign of life, and the page hears at once that the answer has begun', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const reports: Progress[] = [];
  const progress = new RequestProgress(
    (type, data) => {
      if (type === 'progress') reports.push(data as Progress);
    },
    { round: 1, inputTokens: 10, price: { input: 0, output: 0 }, assistant: 'Ollama' }
  );
  const { text } = progress.handlers();
  t.mock.timers.tick(40000);
  assert.equal(reports.at(-1)!.quietMs, 40000);
  const before = reports.length;
  text?.('Still ');
  text?.('writing.');
  assert.equal(reports.length, before + 1, 'one report for the new phase, none for every word');
  assert.notEqual(reports.at(-1)!.phase, reports.at(-2)!.phase);
  t.mock.timers.tick(10000);
  progress.stop();
  assert.equal(reports.at(-1)!.quietMs, 10000);
});
