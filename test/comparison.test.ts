// What the same work would have cost with other models: which requests count, what they would have cost, and which models are shown.
import assert from 'node:assert/strict';
import test from 'node:test';
import { comparedModels } from '../public/logic/comparison.ts';
import { compareModels, recent } from '../src/costs/comparison.ts';
import { bundledPrices, calculateCost, getPrice } from '../src/costs/pricing.ts';
import { describeModel } from '../src/providers/registry.ts';
import type { Usage, UsageRow } from '../src/types.ts';
import { appFixture } from './support/app.ts';
import { fuzz, type Random } from './support/random.ts';

const names = Object.keys(bundledPrices());
const known = names.map(describeModel);
const row = (tokens: Usage, more: Partial<UsageRow> = {}): UsageRow => ({
  id: 'x',
  session_id: 's',
  model: 'claude-sonnet-5-6',
  tokens,
  cost: 1,
  estimated: 0,
  created: new Date().toISOString(),
  note: '',
  ...more
});
const near = (a: number, b: number, what: string) =>
  assert.ok(Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)), `${what}: ${a} and ${b}`);

test('the same tokens are counted at the price of each model, and what says nothing about another model is left out', () => {
  const work = { input_tokens: 1000, cache_read_input_tokens: 10000, output_tokens: 500 };
  const found = compareModels(
    [
      row(work, { cost: 0.008 }),
      row(work, { cost: 0.008 }),
      row({}, { estimated: 1, cost: 0.5 }),
      row(work, { estimated: 1, cost: 0.4 }),
      row({}, { cost: 0.3, note: 'Manually reconciled with the billed amount' }),
      row({ input_tokens: 900000 }, { cost: 2, note: 'Batch review · half price' }),
      row({}, { cost: 0, note: 'Refused' })
    ],
    known
  );
  assert.deepEqual([found.requests, found.left, found.paid, found.used], [2, 4, 0.016, ['claude-sonnet-5-6']]);
  near(found.costs['claude-sonnet-5-6'], 0.016, 'the model that did the work');
  near(found.costs['claude-opus-5-6'], (2 * (1000 * 4 + 10000 * 0.2 + 500 * 20)) / 1e6, 'a more expensive one');
  assert.deepEqual(compareModels([row({}, { estimated: 1 })], known), { requests: 0, left: 1, paid: 0, used: [], costs: {} });
});

test('a model that could not have read the largest request is not compared, and an own price counts', () => {
  const large = [row({ input_tokens: 10, cache_read_input_tokens: 300000, output_tokens: 5 })];
  const { costs } = compareModels(large, known, { 'openai:gpt-6-luna': { input: 7, output: 7, cacheRead: 7 } });
  assert.equal(costs['claude-haiku-4-5'], undefined, 'it reads 200,000 tokens');
  near(costs['openai:gpt-6-luna'], (300015 * 7) / 1e6, 'the price that the user entered');
});

const usage = (random: Random): Usage => {
  const written = random.pick([0, random.between(1, 200000)]);
  const long = random.pick([0, random.between(0, written)]);
  return {
    input_tokens: random.between(0, 150000),
    output_tokens: random.between(0, 60000),
    cache_read_input_tokens: random.pick([0, random.between(1, 400000)]),
    cache_creation_input_tokens: written,
    ...(long ? { cache_creation: { ephemeral_1h_input_tokens: long } } : {}),
    ...(random.next() < 0.2 ? { server_tool_use: { web_search_requests: random.between(1, 9) } } : {})
  };
};
test('whatever the ledger holds, the model that did all the work costs what was paid', () =>
  fuzz(random => {
    const now = new Date();
    const models = random.next() < 0.5 ? [random.pick(names)] : [random.pick(names), random.pick(names)];
    const rows = Array.from({ length: random.between(0, 12) }, () => {
      const model = random.pick(models);
      const tokens = usage(random);
      return row(tokens, { model, cost: calculateCost(tokens, getPrice(model, {}, now)!) });
    });
    const { requests, left, paid, costs, used } = compareModels(rows, known, {}, now);
    const charged = rows.filter(({ cost }) => cost > 0);
    assert.deepEqual([requests, left], [charged.length, 0]);
    near(
      paid,
      charged.reduce((sum, { cost }) => sum + cost, 0),
      'paid'
    );
    for (const [name, cost] of Object.entries(costs)) assert.ok(Number.isFinite(cost) && cost >= 0, name);
    if (used.length === 1 && used[0] in costs) near(costs[used[0]], paid, used[0]);
  }, 400));

test('only the last 30 days count for the whole app, and all requests for a conversation', async t => {
  const now = new Date(2026, 9, 24, 12);
  const at = (month: number, day: number, hour: number) => row({}, { created: new Date(2026, month, day, hour).toISOString() });
  assert.equal(recent([at(8, 24, 23), at(8, 25, 0), at(9, 24, 11)], now).length, 2);
  const app = await appFixture(t);
  const session = await app.create();
  const other = await app.create();
  const read = async (url: string) => (await app.request(url)).json();
  app.store.spending.record(session.id, 'claude-sonnet-5-6', { input_tokens: 1000, output_tokens: 100 }, 0.003);
  app.store.spending.record(other.id, 'claude-opus-5-6', { input_tokens: 1000, output_tokens: 100 }, 0.006);
  assert.deepEqual(
    [(await read('/api/usage/comparison')).requests, (await read(`/api/sessions/${session.id}/comparison`)).requests],
    [2, 1]
  );
  assert.equal((await app.request('/api/sessions/nobody/comparison')).status, 404);
});

test('the newest model of each family is shown, the ones that did the work, and which of them need a key', () => {
  const list = ['claude-haiku-4-5-20251001', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-opus-9'];
  const app = {
    providers: [
      { id: 'anthropic', configured: true },
      { id: 'openai', configured: false }
    ],
    models: list.map(id => ({ ...describeModel(id), name: id === 'claude-opus-9' ? 'Claude Opus 9' : describeModel(id).name })),
    catalogue: known,
    prices: bundledPrices(),
    settings: { priceOverrides: {} }
  } as any;
  const costs = Object.fromEntries([...names, ...list].map((name, index) => [name, 1 + index / 100]));
  const shown = comparedModels(app, { requests: 1, left: 0, paid: 2, used: ['claude-sonnet-4-6'], costs });
  assert.deepEqual(
    shown
      .filter(({ id }) => !id.includes(':'))
      .map(({ id }) => id)
      .sort(),
    ['claude-haiku-5-5', 'claude-opus-9', 'claude-sonnet-4-6']
  );
  assert.deepEqual(
    shown.map(({ cost }) => cost),
    shown.map(({ cost }) => cost).sort((a, b) => a - b),
    'the least expensive one comes first'
  );
  assert.deepEqual(
    shown.filter(({ used }) => used).map(({ id }) => id),
    ['claude-sonnet-4-6']
  );
  assert.ok(shown.filter(({ ready }) => !ready).every(({ id }) => id.startsWith('openai:')) && shown.some(({ ready }) => !ready));
  assert.ok(shown.some(({ id }) => id === 'openai:gpt-6.3-astra') && !shown.some(({ id }) => id === 'openai:gpt-6.2-astra'));
  assert.equal(shown.find(({ id }) => id === 'claude-haiku-5-5')!.change, costs['claude-haiku-5-5'] / 2 - 1);
});
