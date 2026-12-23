// The ledger: what is recorded for each request, and how it is shown and exported.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import * as pricingModule from '../src/costs/pricing.ts';
import * as statsModule from '../src/costs/stats.ts';
import { appFixture, beforeCleanup, collectEvents, fixture, loosely, openStore, textResponse, turn } from './support/app.ts';

const { bundledPrices, calculateCost } = loosely(pricingModule);
const prices = bundledPrices();
const { usageCsv } = loosely(statsModule);

test('usage survives conversation deletion and estimated records can be reconciled', async t => {
  const root = await fixture(t);
  const store = openStore(root);
  beforeCleanup(root, () => store.close());
  const session = store.conversations.create('chat');
  store.messages.add(session.id, 'user', [{ type: 'text', text: 'hello' }]);
  store.spending.record(session.id, 'test', {}, 0.5, { estimated: true });
  const [usage] = store.spending.ledger();
  store.conversations.remove(session.id);
  assert.equal(store.spending.total(), 0.5);
  assert.equal(store.messages.of(session.id).length, 0);
  store.spending.reconcile(usage.id, 0.1);
  assert.equal(store.spending.total(), 0.1);
  assert.match(store.spending.ledger()[0].note, /Manually/);
  assert.throws(() => store.spending.reconcile(usage.id, 0), /Only estimated/);
});

test('conversation exports include usage older than the 500-row overview', async t => {
  const app = await appFixture(t);
  const first = await app.create();
  const second = await app.create();
  app.store.spending.record(first.id, 'test', {}, 0.02);
  // As one change: 501 separate ones can keep the server of this process from answering for longer than a connection stays open.
  app.store.transaction(() => {
    for (let index = 0; index < 501; index++) app.store.spending.record(second.id, 'test', {}, 0);
  });
  assert.equal(app.store.spending.ledger().length, 500);
  const exported = await (await app.request(`/api/sessions/${first.id}/export`)).json();
  assert.equal(exported.usage.length, 1);
  assert.equal(exported.usage[0].cost, 0.02);
});

test('cache reads and writes are billed at their own rates in a settled request', async t => {
  const usage = { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 1000, cache_read_input_tokens: 5000 };
  const app = await appFixture(t, { message: async () => ({ ...textResponse(), usage }) });
  const session = await app.create();
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Billing' }));
  assert.ok(Math.abs(app.store.spending.total() - calculateCost(usage, prices['claude-sonnet-5-5'])) < 1e-12);
  assert.equal(app.store.spending.lastInputTokens(session.id), 6100);
});

test('the server reports cache savings overall and per conversation', async t => {
  const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 10000 };
  const app = await appFixture(t, { message: async () => ({ ...textResponse(), usage }) });
  const session = await app.create();
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Cached read' }));
  const stats = await (await app.request('/api/usage/stats')).json();
  assert.equal(stats.total.cacheRead, 10000);
  assert.ok(stats.total.saved > 0.018);
  const detail = await (await app.request(`/api/sessions/${session.id}`)).json();
  assert.ok(Math.abs(detail.cacheSaved - stats.total.saved) < 1e-12);
});

test('the context size ignores requests that Anthropic refused', async t => {
  const root = await fixture(t);
  const store = openStore(path.join(root, 'data'));
  try {
    const session = store.conversations.create('chat');
    store.spending.record(session.id, 'claude-sonnet-5-5', { input_tokens: 500, cache_read_input_tokens: 1500 }, 0.01);
    store.spending.record(session.id, 'claude-sonnet-5-5', {}, 0); // Refused with an error response: settled at zero, no usage.
    assert.equal(store.spending.lastInputTokens(session.id), 2000);
    assert.equal(store.spending.lastInputTokens(store.conversations.create('chat').id), null);
  } finally {
    store.close();
  }
});

test('the ledger tells an estimate from a cut-off request apart from a reserved allowance', () => {
  const row = (estimated, note) => ({
    created: '2026-10-24T10:00:00.000Z',
    title: 't',
    model: 'm',
    tokens: { input_tokens: 1 },
    cost: 0.001,
    estimated,
    note
  });
  const lines = usageCsv([row(1, 'Interrupted · estimated from the tokens received'), row(1, ''), row(0, '')]).split('\r\n');
  assert.match(lines[1], /,estimate,/);
  assert.match(lines[2], /,allowance,/);
  assert.match(lines[3], /,settled,/);
});

test('the ledger exports as CSV and cannot be used to inject spreadsheet formulas', async t => {
  const csv = usageCsv([
    {
      created: '2026-10-24T10:00:00.000Z',
      title: '=HYPERLINK("http://evil")',
      model: 'claude-sonnet-5-5',
      tokens: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, output_tokens_details: { thinking_tokens: 2 } },
      cost: 0.0004,
      estimated: 0,
      note: ''
    },
    { created: '2026-10-24T11:00:00.000Z', title: 'Plain, with comma', model: 'm', tokens: {}, cost: 0.05, estimated: 1, note: '' },
    {
      created: '2026-10-24T12:00:00.000Z',
      title: null,
      model: 'm',
      tokens: {},
      cost: 1,
      estimated: 0,
      note: 'Manually reconciled against Anthropic billing'
    }
  ]);
  const lines = csv.split('\r\n');
  assert.equal(
    lines[0],
    'date,conversation,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,thinking_tokens,cost_usd,status,note'
  );
  assert.equal(lines[1], '2026-10-24T10:00:00.000Z,"\'=HYPERLINK(""http://evil"")",claude-sonnet-5-5,10,5,3,0,2,0.0004,settled,');
  assert.match(lines[2], /"Plain, with comma"/);
  assert.match(lines[2], /,allowance,/);
  assert.match(lines[3], /\(deleted conversation\)/);
  assert.match(lines[3], /,reconciled,/);
  const app = await appFixture(t);
  const session = await app.create('chat');
  await turn(app, session, { text: 'Cost something' });
  const response = await app.request('/api/usage/export.csv');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type')!, /text\/csv/);
  // text() drops a leading byte-order mark, so the raw bytes are checked.
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const body = bytes.toString('utf8').slice(1);
  assert.ok(body.startsWith('date,conversation'));
  assert.match(body, /Cost something/);
  assert.match(body, /,settled,/);
});
