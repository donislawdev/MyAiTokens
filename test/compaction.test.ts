// Summaries of older messages.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as contextModule from '../src/conversation/context.ts';
import * as pricingModule from '../src/costs/pricing.ts';
import { defaults } from '../src/data/default-settings.ts';
import { describeModel } from '../src/providers/registry.ts';
import { appFixture, collectEvents, defaultModel, loosely, textResponse } from './support/app.ts';

const { planCompaction, transcript, turnStarts } = loosely(contextModule);
const { bundledPrices, calculateCost } = loosely(pricingModule);
const prices = bundledPrices();

const summaryProvider =
  (bodies, { input = 100, fail = false } = {}) =>
  async (body, auth, { text: onText, usage: onUsage }) => {
    bodies.push(structuredClone(body));
    const summarizing = typeof body.system === 'string' && body.system.includes('You compress conversations');
    if (summarizing && fail) throw new Error('summary service down');
    const result = summarizing
      ? textResponse('The summary of earlier work.')
      : { ...textResponse(), usage: { input_tokens: input, output_tokens: 20 } };
    onText(result.content[0].text);
    onUsage(result.usage);
    return result;
  };

test('older messages are summarized before a conversation outgrows a model or its lower price', () => {
  for (const [name, price] of Object.entries(pricingModule.bundledPrices())) {
    assert.ok(defaults.compactAt < (describeModel(name).maxInput ?? Infinity), `${name} accepts less`);
    // A model with a very early threshold is left out: its higher price is still low, and summaries would come too often.
    if (price.threshold && price.threshold > 100000) assert.ok(defaults.compactAt < price.threshold, `${name} costs more by then`);
  }
});

test('compaction only cuts at turn boundaries and always keeps recent turns', () => {
  const user = (id, text) => ({ id, role: 'user', content: [{ type: 'text', text }] });
  const toolCall = id => ({ id, role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'list_files', input: {} }] });
  const toolResult = id => ({ id, role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: '[]' }] });
  const assistant = id => ({ id, role: 'assistant', content: [{ type: 'text', text: 'ok' }] });
  const messages = [user('1', 'a'), toolCall('2'), toolResult('3'), assistant('4'), user('5', 'b'), assistant('6'), user('7', 'c')];
  assert.deepEqual(turnStarts(messages), [0, 4, 6]);
  const plan = planCompaction(messages, null, 2);
  assert.deepEqual([plan.from, plan.to, plan.previousSummary], [0, 4, null]);
  assert.equal(planCompaction(messages, null, 3), null);
  assert.equal(planCompaction(messages, { from_id: '5', summary: 'old' }, 2), null);
  const later = planCompaction([...messages, assistant('8'), user('9', 'd')], { from_id: '5', summary: 'old' }, 2);
  assert.deepEqual([later.from, later.to, later.previousSummary], [4, 6, 'old']);
  assert.match(transcript(messages.slice(0, 4), 'old'), /PREVIOUS SUMMARY[\s\S]*old[\s\S]*Tool call list_files[\s\S]*Tool result/);
});

test('manual compaction replaces older messages in requests but keeps the stored history', async t => {
  const bodies: any[] = [];
  const app = await appFixture(t, { message: summaryProvider(bodies) });
  const session = await app.create();
  const run = text => app.request(`/api/sessions/${session.id}/run`, { text }).then(collectEvents);
  for (const text of ['Turn A', 'Turn B', 'Turn C']) await run(text);
  const response = await app.request(`/api/sessions/${session.id}/compact`, {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).summarized, 2);
  const transcriptText = bodies.at(-1).messages[0].content[0].text;
  assert.match(transcriptText, /Turn A/);
  assert.doesNotMatch(transcriptText, /Turn C/);
  assert.equal(app.store.spending.ledger()[0].note, 'Context compaction');
  assert.equal(app.store.spending.ledger()[0].estimated, 0);
  await run('Turn D');
  const final = bodies.at(-1);
  assert.equal(final.messages.length, 5);
  assert.match(final.messages[0].content[0].text, /The summary of earlier work/);
  assert.equal(final.messages[0].content[1].text, 'Turn B');
  assert.equal(app.store.messages.of(session.id).length, 8);
  const detail = await (await app.request(`/api/sessions/${session.id}`)).json();
  assert.equal(detail.compaction.from_id, detail.messages[2].id);
  assert.equal(detail.messages.length, 8);
  await app.request(`/api/sessions/${session.id}`, undefined, { method: 'DELETE' });
  assert.equal(app.store.messages.compaction(session.id), null);
});

test('compaction refuses to run when there is nothing to summarize', async t => {
  const bodies: any[] = [];
  const app = await appFixture(t, { message: summaryProvider(bodies) });
  const session = await app.create();
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Only turn' }));
  assert.equal((await app.request(`/api/sessions/${session.id}/compact`, {})).status, 409);
  assert.equal(bodies.length, 1);
  for (const body of [{ compactAt: -1 }, { compactKeep: 0 }, { compactKeep: 11 }]) {
    assert.equal((await app.request('/api/settings', body)).status, 400);
  }
});

test('automatic compaction starts when the last request was large', async t => {
  const bodies: any[] = [];
  const app = await appFixture(t, { message: summaryProvider(bodies, { input: 5000 }) });
  await app.request('/api/settings', { compactAt: 1000 });
  const session = await app.create();
  const summarized: any[] = [];
  for (const text of ['Turn A', 'Turn B', 'Turn C']) {
    const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text }));
    summarized.push(events.some(event => event.type === 'notice' && /Summarized/.test(event.data.text)));
  }
  assert.deepEqual(summarized, [false, false, true]);
  assert.equal(bodies.length, 4);
  assert.match(bodies[2].messages[0].content[0].text, /Turn A/);
  assert.match(bodies[3].messages[0].content[0].text, /The summary of earlier work/);
  assert.equal(app.store.spending.ledger().filter(entry => entry.note === 'Context compaction').length, 1);
});

test('a failed summary never blocks the conversation and is recorded as an estimate', async t => {
  const bodies: any[] = [];
  const app = await appFixture(t, { message: summaryProvider(bodies, { input: 5000, fail: true }) });
  await app.request('/api/settings', { compactAt: 1000 });
  const session = await app.create();
  let events;
  for (const text of ['Turn A', 'Turn B', 'Turn C']) {
    events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text }));
  }
  assert.ok(events.some(event => event.type === 'notice' && /Summarizing failed/.test(event.data.text)));
  assert.ok(!events.some(event => event.type === 'error'));
  assert.equal(app.store.messages.of(session.id).length, 6);
  const allowance = app.store.spending.ledger().find(entry => entry.note.startsWith('Context compaction'));
  assert.equal(allowance.estimated, 1);
  assert.ok(allowance.cost > 0);
  assert.match(allowance.note, /estimated from the tokens received/);
  assert.equal(app.store.messages.compaction(session.id), null);
});

test('summaries can use a cheaper model that is billed at its own price', async t => {
  const bodies: any[] = [];
  const app = await appFixture(t, { message: summaryProvider(bodies) });
  assert.equal((await app.request('/api/settings', { summaryModel: 'bad model!' })).status, 400);
  assert.equal((await app.request('/api/settings', { summaryModel: 'claude-haiku-5-5' })).status, 200);
  const session = await app.create();
  for (const text of ['Turn A', 'Turn B', 'Turn C']) await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text }));
  assert.equal((await app.request(`/api/sessions/${session.id}/compact`, {})).status, 200);
  assert.equal(bodies[0].model, defaultModel);
  assert.equal(bodies.at(-1).model, 'claude-haiku-5-5');
  const row = app.store.spending.ledger()[0];
  assert.equal(row.model, 'claude-haiku-5-5');
  assert.ok(Math.abs(row.cost - calculateCost({ input_tokens: 100, output_tokens: 20 }, prices['claude-haiku-5-5'])) < 1e-12);
  await app.request('/api/settings', { summaryModel: 'unpriced-model' });
  const failed = await app.request(`/api/sessions/${session.id}/compact`, {});
  assert.equal(failed.status, 400);
  assert.match((await failed.json()).error, /No token prices/);
});

test('compaction needs the price of the summary model, not of the conversation model', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  app.store.messages.add(session.id, 'user', [{ type: 'text', text: 'Only turn' }]);
  app.store.messages.add(session.id, 'assistant', [{ type: 'text', text: 'Reply' }]);
  await app.request(`/api/sessions/${session.id}`, { model: 'future-model' }, { method: 'PATCH' });
  assert.equal((await app.request('/api/settings', { summaryModel: 'claude-haiku-5-5' })).status, 200);
  // Pricing was accepted. The only thing left to say is that there is nothing to summarize yet.
  assert.equal((await app.request(`/api/sessions/${session.id}/compact`, {})).status, 409);
  assert.equal((await app.request('/api/settings', { summaryModel: '' })).status, 200);
  const refused = await app.request(`/api/sessions/${session.id}/compact`, {});
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /No token prices are known for the summary model "future-model"/);
});
