// What requests cost: rates, tiers, caching, and statistics.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as pricingModule from '../src/costs/pricing.ts';
import { reserveFor } from '../src/costs/pricing.ts';
import * as statsModule from '../src/costs/stats.ts';
import { deepseek, isBusy } from '../src/providers/deepseek/index.ts';
import { loosely } from './support/app.ts';
import { fuzz } from './support/random.ts';

const { bundledPrices, calculateCost, getPrice, reserveCost } = loosely(pricingModule);
const prices = bundledPrices();
const { usageStats } = loosely(statsModule);

test('standard and cached usage is priced separately', () => {
  assert.equal(calculateCost({ input_tokens: 1000000, output_tokens: 1000000 }, prices['claude-sonnet-5-5']), 12);
  assert.equal(
    calculateCost({ input_tokens: 0, cache_creation_input_tokens: 1000000, cache_read_input_tokens: 1000000 }, prices['claude-sonnet-5-5']),
    2.6
  );
  assert.equal(
    calculateCost(
      { cache_creation_input_tokens: 1000000, cache_creation: { ephemeral_1h_input_tokens: 1000000 } },
      prices['claude-sonnet-5-5']
    ),
    4
  );
});

test('tiered pricing counts cached input toward the threshold', () => {
  const usage = { input_tokens: 100, cache_read_input_tokens: 100000, output_tokens: 1000000 };
  assert.equal(calculateCost(usage, prices['claude-haiku-5-5']), 2.50505);
  assert.ok(reserveCost(100, 4096, prices['claude-haiku-5-5']) > (4096 * 2.5) / 1e6);
});

test('only recognized IDs get a bundled price; custom rates take priority', () => {
  assert.equal(getPrice('claude-sonnet-5-5-20261001').input, 2);
  assert.equal(getPrice('some-future-model'), null);
  assert.equal(getPrice('claude-sonnet-5-5-unknown'), null);
  assert.equal(getPrice('custom', { custom: { input: 7, output: 9 } }).input, 7);
  for (const name of ['constructor', 'toString', '__proto__']) assert.equal(getPrice(name), null);
});

test('usage statistics estimate what prompt caching saved, and every sum is the one that the budget counts', () => {
  const now = new Date().toISOString();
  const rows = [
    {
      model: 'claude-sonnet-5-5',
      cost: 0.0014,
      estimated: 0,
      created: now,
      note: '',
      tokens: { input_tokens: 100, cache_read_input_tokens: 10000, output_tokens: 20 }
    },
    { model: 'claude-sonnet-5-5', cost: 0.5, estimated: 1, created: now, note: '', tokens: {} },
    {
      model: 'claude-sonnet-5-5',
      cost: 0.3,
      estimated: 0,
      created: now,
      note: 'Manually reconciled against Anthropic billing',
      tokens: {}
    },
    {
      model: 'claude-sonnet-5-5',
      cost: 0.003,
      estimated: 0,
      created: new Date(Date.now() - 30 * 864e5).toISOString(),
      note: 'Context compaction',
      tokens: { input_tokens: 1000, output_tokens: 100 }
    }
  ];
  const stats = usageStats(rows, {});
  assert.deepEqual([stats.total.requests, stats.week.requests, stats.compaction.requests, stats.pending.requests], [4, 3, 1, 1]);
  // The budget counts what is not confirmed as well. Two amounts for the same month would make somebody look for a mistake.
  const spent = (list: { cost: number }[]) => list.reduce((sum, { cost }) => sum + cost, 0);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, `${a} and ${b}`);
  near(stats.total.cost, spent(rows));
  near(stats.week.cost, spent(rows.slice(0, 3)));
  near(stats.byModel['claude-sonnet-5-5'].cost, spent(rows));
  assert.ok(Math.abs(stats.total.saved - 0.019) < 1e-9);
  assert.equal(stats.total.cacheRead, 10000);
  assert.equal(stats.total.inputTokens, 11100);
  assert.equal(stats.pending.cost, 0.5);
  assert.ok(Math.abs(stats.compaction.cost - 0.003) < 1e-12);
});

test('web search costs are priced per search', () => {
  const cost = calculateCost(
    { input_tokens: 100, output_tokens: 20, server_tool_use: { web_search_requests: 2 } },
    prices['claude-sonnet-5-5']
  );
  assert.ok(Math.abs(cost - 0.0204) < 1e-9);
  assert.ok(reserveCost(100, 4096, prices['claude-sonnet-5-5'], 0.5) > reserveCost(100, 4096, prices['claude-sonnet-5-5']) + 0.4);
});

test('usage statistics add a 30-day chart that keeps allowances apart from settled cost', () => {
  const now = new Date(2026, 9, 24, 12).getTime();
  const row = (when, cost, estimated = 0) => ({
    created: when.toISOString(),
    cost,
    estimated,
    model: 'claude-sonnet-5-5',
    tokens: { input_tokens: 10, output_tokens: 5 },
    note: ''
  });
  const stats = usageStats(
    [
      row(new Date(2026, 9, 24, 9), 0.5),
      row(new Date(2026, 9, 24, 10), 0.1, 1),
      row(new Date(2026, 9, 23, 23, 30), 0.25),
      row(new Date(2026, 7, 1, 12), 9)
    ],
    {},
    now
  );
  assert.equal(stats.days.length, 30);
  assert.equal(stats.days[0].date, '2026-09-25');
  assert.equal(stats.days.at(-1).date, '2026-10-24');
  assert.deepEqual(stats.days.at(-1), { date: '2026-10-24', cost: 0.5, estimated: 0.1, requests: 2 });
  assert.equal(stats.days.at(-2).cost, 0.25);
  assert.equal(
    stats.days.reduce((sum, day) => sum + day.cost + day.estimated, 0),
    0.85
  );
});

test('the pace of the last two weeks says what the month will have cost, but not in the first three days', () => {
  const now = new Date(2026, 1, 18, 12).getTime();
  const row = (daysAgo: number, cost: number, more = {}) => ({
    created: new Date(now - daysAgo * 864e5).toISOString(),
    cost,
    estimated: 0,
    model: 'claude-sonnet-5-5',
    tokens: { input_tokens: 10 },
    note: '',
    ...more
  });
  const read = (...rows: object[]) => {
    const { pace, monthEnd, month } = usageStats(rows, {}, now);
    return [pace, monthEnd, month.cost];
  };
  assert.deepEqual(read(), [null, null, 0]);
  assert.deepEqual(read(row(2.9, 5)), [null, null, 5], 'one busy afternoon is not a habit yet');
  // 14 in 14 days is 1 a day. The month ends in 10.5 days, and the 7 of January are not part of it.
  assert.deepEqual(read(row(30, 7), row(13, 6), row(1, 8)), [1, 24.5, 14]);
  assert.deepEqual(read(row(4, 8)), [2, 29, 8], 'four days of use are divided by four');
  assert.deepEqual(read(row(40, 9)), [0, 0, 0]);
  // A cut-off answer has a real cost, a request that was lost in a crash only the most it could have cost.
  assert.equal(
    read(
      row(20, 0),
      row(1, 14, { estimated: 1, note: 'Interrupted: estimated from the tokens received' }),
      row(1, 99, { estimated: 1, note: 'Reserved allowance' })
    )[0],
    1
  );
});

test('a forecast is never less than what the month has cost already', () =>
  fuzz(random => {
    const now = new Date(
      random.between(2025, 2030),
      random.between(0, 11),
      random.between(1, 31),
      random.between(0, 23),
      random.between(0, 59)
    ).getTime();
    const rows = Array.from({ length: random.between(0, 30) }, () => ({
      created: new Date(now - random.next() * random.pick([1, 10, 60]) * 864e5).toISOString(),
      cost: random.next() * 5,
      estimated: 0,
      model: 'claude-sonnet-5-5',
      tokens: { input_tokens: 1 },
      note: ''
    }));
    const { pace, monthEnd, month, days } = usageStats(rows, {}, now);
    const thisMonth = days.filter(({ date }: { date: string }) => Number(date.slice(5, 7)) === new Date(now).getMonth() + 1);
    assert.equal(pace === null, monthEnd === null);
    if (pace !== null) assert.ok(pace >= 0 && monthEnd >= month.cost && monthEnd <= month.cost + pace * 31.1);
    // The chart covers 30 days, so on the 31st it does not have the whole month.
    if (new Date(now).getDate() <= 30) {
      assert.ok(Math.abs(thisMonth.reduce((sum: number, day: { cost: number }) => sum + day.cost, 0) - month.cost) < 1e-9);
    }
  }, 300));

test('more money is set aside when something about the request is not known', () => {
  const rate = { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 2, cacheWriteLong: 4 };
  const about = (model: string) => ({ model, maxTokens: 1000, cache: '5m' as const });
  const exact = reserveFor(about('openai:gpt-6.2-sol'), { tokens: 1000 }, rate);
  assert.ok(reserveFor(about('openai:gpt-6.2-sol'), { tokens: 1000, estimated: true }, rate) > exact);
  // Nothing limits how long this one reasons.
  assert.ok(reserveFor(about('grok:grok-4.7'), { tokens: 1000 }, rate) >= exact + (1000 * 6) / 1e6);
  assert.ok(reserveFor({ ...about('openai:gpt-6.2-sol'), cache: '1h' }, { tokens: 1000 }, rate) > exact);
});

test('DeepSeek costs twice as much in its busy hours, and the higher price is the one set aside', () => {
  const at = (time: string) => new Date(`2026-12-${time}:00Z`);
  const input = (time: string) => deepseek.price('deepseek-flash', at(time))!.input;
  // 21 December 2026 is a Monday.
  for (const [time, busy] of [
    ['21T00:59', false],
    ['21T01:00', true],
    ['21T03:59', true],
    ['21T04:00', false],
    ['21T06:00', true],
    ['21T09:59', true],
    ['21T10:00', false],
    ['25T02:00', true],
    ['26T02:00', false],
    ['27T07:00', false]
  ] as const) {
    assert.equal(isBusy(at(time)), busy, time);
    assert.equal(input(time), busy ? 0.3 : 0.15, time);
  }
  const quiet = deepseek.price('deepseek-v4-pro', at('21T12:00'))!;
  assert.deepEqual([quiet.threshold, quiet.high?.input, quiet.high?.output], [0, 1.32, 3.96]);
});
