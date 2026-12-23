// Limits and reservations: nothing is requested without an allowance, and every request is settled once.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { en } from '../public/texts/en.ts';
import { guardMessage } from '../src/costs/budget.ts';
import { bundledPrices, getPrice, outputLimit, reserveFor } from '../src/costs/pricing.ts';
import { waysOut } from '../src/costs/ways-out.ts';
import { defaults } from '../src/data/default-settings.ts';
import { ProviderError } from '../src/providers/errors.ts';
import { describeModel, modelName, providerOf, providers } from '../src/providers/registry.ts';
import { appFixture, collectEvents, defaultModel, listed, readEvents, textResponse, toolResponse, turn } from './support/app.ts';
import { gate, until } from './support/helpers.ts';
import { fuzz } from './support/random.ts';

test('budget and unknown-price guards prevent model generation', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  await app.request('/api/settings', { budget: 0.01 });
  const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'An expensive task' }));
  assert.match(events.find(event => event.type === 'error')!.data.message, /Not sent: /);
  assert.equal(app.requests(), 0);
  await app.request('/api/settings', { model: 'future-model' });
  assert.equal((await app.request(`/api/sessions/${session.id}/run`, { text: 'hello' })).status, 400);
});

test('reasoning that was only reported counts toward the cost of an interrupted request', async t => {
  // The newest models show nothing while they reason, and all of it is billed.
  const app = await appFixture(t, {
    message: async (_body, _auth, { thinking, thinkingTokens, usage: onUsage }) => {
      onUsage({ input_tokens: 100 });
      thinking('');
      thinkingTokens(5000);
      thinking('A short summary.');
      throw new Error('Connection interrupted');
    }
  });
  const session = await app.create();
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Hard question' }));
  const [row] = app.store.spending.ledger();
  assert.equal(row.tokens.output_tokens, 5000);
  assert.equal(row.estimated, 1);
});

test('interrupted generation preserves partial text and records an estimate from what was received', async t => {
  const app = await appFixture(t, {
    message: async (body, auth, { text: onText, usage: onUsage }) => {
      onText('Partial answer');
      onUsage({ input_tokens: 100 });
      throw new Error('Connection interrupted');
    }
  });
  const session = await app.create();
  const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'hello' }));
  assert.ok(events.some(event => event.type === 'error'));
  assert.ok(events.some(event => event.type === 'notice' && /interrupted/.test(event.data.text)));
  const usage = app.store.spending.ledger()[0];
  // 100 input tokens plus about 4 output tokens (14 characters), far below the worst-case allowance.
  assert.equal(usage.estimated, 1);
  assert.ok(Math.abs(usage.cost - (100 * 2 + 4 * 10) / 1e6) < 1e-9);
  assert.ok(app.store.spending.total() > 0 && app.store.spending.total() < 0.001);
  assert.match(app.store.messages.of(session.id)[1].content[0].text, /Partial answer/);
  assert.equal((await app.request(`/api/usage/${usage.id}`, { cost: 0 })).status, 200);
  assert.equal(app.store.spending.total(), 0);
});

test('generation reserves spending durably before the provider starts and settles one entry', async t => {
  let app;
  app = await appFixture(t, {
    message: async (body, auth, { text: onText, usage: onUsage }) => {
      const [entry] = app.store.spending.ledger();
      assert.equal(entry.estimated, 1);
      assert.ok(entry.cost > 0.04);
      assert.equal(app.store.spending.total(), entry.cost);
      const result = textResponse();
      onText(result.content[0].text);
      onUsage(result.usage);
      return result;
    }
  });
  const session = await app.create();
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'hello' }));
  assert.equal(app.store.spending.ledger().length, 1);
  assert.equal(app.store.spending.ledger()[0].estimated, 0);
  assert.equal(app.store.spending.total(), 0.0004);
});

test('the limits for a day and a month block requests before they start, and new settings are validated', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  assert.equal((await app.request('/api/settings', { dailyLimit: 0.01 })).status, 200);
  const blocked = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Too costly' }));
  assert.match(blocked.find(event => event.type === 'error')!.data.message, /limit for today/);
  assert.equal(app.requests(), 0);
  await app.request('/api/settings', { dailyLimit: 0, monthlyLimit: 0.01 });
  const stopped = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Still too costly' }));
  assert.match(stopped.find(event => event.type === 'error')!.data.message, /limit for this month/);
  assert.equal(app.requests(), 0);
  await app.request('/api/settings', { monthlyLimit: 0 });
  assert.ok(
    !(await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Fine' }))).some(event => event.type === 'error')
  );
  const state = await (await app.request('/api/state')).json();
  assert.ok(state.spent > 0);
  assert.deepEqual([state.spentToday, state.spentMonth], [state.spent, state.spent]);
  for (const body of [
    { budgetAlert: 101 },
    { dailyLimit: -1 },
    { monthlyLimit: -1 },
    { monthlyLimit: '5' },
    { approvalTimeout: 0 },
    { approvalTimeout: 1441 }
  ]) {
    assert.equal((await app.request('/api/settings', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await app.request('/api/settings', { approvalTimeout: 1440, budgetAlert: 0 })).status, 200);
});

test('the cost of the next message can be estimated without recording or sending anything', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  await turn(app, session, { text: 'First' });
  const requests = app.bodies.length;
  const ledger = app.store.spending.ledger().length;
  const response = await app.request(`/api/sessions/${session.id}/estimate`, { text: 'How much will this cost?' });
  assert.equal(response.status, 200);
  const estimate = await response.json();
  assert.equal(estimate.inputTokens, 100);
  assert.ok(estimate.costCold > 0);
  assert.ok(estimate.costWarm <= estimate.costCold);
  assert.ok(estimate.outputPer1k > 0);
  assert.equal(app.bodies.length, requests);
  assert.equal(app.store.spending.ledger().length, ledger);
  assert.equal((await app.request(`/api/sessions/${session.id}/estimate`, { text: 5 })).status, 400);
});

test('a limit per conversation stops a request that could pass it, and leaves other conversations alone', async t => {
  const app = await appFixture(t);
  const first = await app.create();
  const second = await app.create();
  assert.equal((await app.request('/api/settings', { sessionLimit: 0.0005 })).status, 200);
  const events = await turn(app, first, { text: 'Hello' });
  assert.match(events.find(event => event.type === 'error')!.data.message, /limit for this conversation/);
  assert.equal(app.bodies.length, 0);
  assert.equal((await app.request('/api/settings', { sessionLimit: 0 })).status, 200);
  assert.ok(!(await turn(app, second, { text: 'Hello' })).some(event => event.type === 'error'));
  assert.equal((await app.request('/api/settings', { sessionLimit: -1 })).status, 400);
});

test('an error response before any output settles at zero, and a cut-off request is settled from what was received', async t => {
  let behavior = 'refuse';
  let failure: Error = new ProviderError('Anthropic: invalid request [400]', { kind: 'request', status: 400 });
  const app = await appFixture(t, {
    message: async (body, auth, { text: onText, usage: onUsage }) => {
      if (behavior === 'cut') {
        onText('x'.repeat(350));
        onUsage({ input_tokens: 1000, output_tokens: 1 });
        throw new Error('socket hang up');
      }
      throw failure;
    }
  });
  const session = await app.create();
  const run = () =>
    app
      .request(`/api/sessions/${session.id}/run`, { text: 'Try' })
      .then(response => readEvents(response, events => events.some(event => event.type === 'done')));
  assert.ok((await run()).some(event => event.type === 'error'));
  assert.equal(app.store.spending.ledger()[0].estimated, 0);
  assert.equal(app.store.spending.total(), 0);
  // An overloaded server answers before generating anything, so that costs nothing either.
  failure = new ProviderError('Anthropic: overloaded [529]', { kind: 'overloaded', status: 529 });
  await run();
  assert.equal(app.store.spending.ledger()[0].estimated, 0);
  assert.equal(app.store.spending.total(), 0);
  // A stream that broke after output began: the reported input plus the output received (350 characters is about 100 tokens).
  behavior = 'cut';
  const events = await run();
  const cut = app.store.spending.ledger()[0];
  assert.equal(cut.estimated, 1);
  assert.ok(Math.abs(cut.cost - (1000 * 2 + 100 * 10) / 1e6) < 1e-9);
  assert.match(cut.note, /estimated from the tokens received/);
  assert.equal(cut.tokens.output_tokens, 100);
  assert.ok(app.store.spending.total() < 0.01);
  assert.ok(
    events.some(event => event.type === 'notice' && /Recorded ≈ \$0\.0030 \(1,000 tokens in, ≈ 100 out received\)/.test(event.data.text))
  );
  // Nothing arrived at all: only the counted input is known (100 tokens), so only that is recorded.
  behavior = 'silent';
  failure = new Error('fetch failed');
  await run();
  const silent = app.store.spending.ledger()[0];
  assert.equal(silent.estimated, 1);
  assert.ok(Math.abs(silent.cost - (100 * 2) / 1e6) < 1e-9);
  // The estimate can still be replaced by the figure from the provider's billing page.
  assert.equal((await app.request(`/api/usage/${silent.id}`, { cost: 0 })).status, 200);
});

test('a spending reservation of one conversation counts against the budget of another', async t => {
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
  await app.request('/api/settings', { maxTokens: 4096, budget: 0.06 });
  const [first, second] = [await app.create(), await app.create()];
  await app.run(first, 'One');
  await until(() => started === 1, 'the first request');
  const events = await readEvents(await app.request(`/api/sessions/${second.id}/run`, { text: 'Two' }), list =>
    list.some(event => event.type === 'done')
  );
  assert.match(events.find(event => event.type === 'error')!.data.message, /Not sent: /);
  hold.release();
  await until(() => app.runs.size === 0, 'the first run to finish');
});

test('a refused request says which limit stopped it, how much is missing, and what to change by its name in Settings', () => {
  const spent = { total: () => 12, by: () => 3, since: () => 4 };
  const reason = (settings: object, turnCost = 0) =>
    guardMessage(
      spent,
      { budget: 100, externalSpend: 0, turnLimit: 50, sessionLimit: 0, dailyLimit: 0, monthlyLimit: 0, ...settings },
      2.501,
      { turnCost, sessionId: 'conversation' }
    ) ?? '';
  assert.equal(reason({}), '');
  for (const [settings, turnCost, expected] of [
    [{ budget: 15, externalSpend: 1 }, 0, /up to \$2\.51, and only \$2\.00 is left of your total budget\. Raise "Total budget"/],
    // More was spent than the budget allows, for example after it was lowered: nothing is left, not less than nothing.
    [{ budget: 5 }, 0, /only \$0\.0000 is left of your total budget/],
    [{ turnLimit: 2 }, 0, /only \$2\.00 is left of the money for one turn\. Raise "Money for a turn"/],
    [{ turnLimit: 5 }, 2.5, /only \$2\.50 is left of the money for one turn\. Send another message to go on/],
    [{ sessionLimit: 5 }, 0, /only \$2\.00 is left of the limit for this conversation.*"Limit for a conversation"/],
    [{ dailyLimit: 4.0625 }, 0, /only \$0\.0625 is left of the limit for today.*"Limit for a day"/],
    [{ monthlyLimit: 6 }, 0, /only \$2\.00 is left of the limit for this month\. Go on next month, raise "Limit for a month"/]
  ] as const) {
    const text = reason(settings, turnCost);
    assert.match(text, expected);
    for (const [, name] of text.matchAll(/"([^"]+)"/g)) {
      assert.ok((Object.values(en) as unknown[]).includes(name), `Settings have nothing called ${name}`);
    }
  }
});

test('what is refused never looks as if it would fit', () =>
  fuzz(random => {
    const left = random.next() * random.pick([0.001, 0.2, 20]);
    const reserve = left + random.next() * random.pick([1e-6, 0.01, 5]) + 1e-9;
    const text =
      guardMessage(
        { total: () => 0, by: () => 0, since: () => 0 },
        { budget: left, externalSpend: 0, turnLimit: 1000, sessionLimit: 0, dailyLimit: 0, monthlyLimit: 0 },
        reserve
      ) ?? '';
    const [cost, rest] = [...text.matchAll(/\$([\d.]+\d)/g)].map(([, amount]) => Number(amount));
    assert.ok(cost > rest, text);
  }));

test('a new installation can use every known model, also when the conversation is no longer short', () => {
  const tokens = 100_000;
  const { maxTokens } = defaults;
  for (const [model, price] of Object.entries(bundledPrices())) {
    assert.equal(
      guardMessage(
        { total: () => 0, by: () => 0, since: () => 0 },
        defaults,
        reserveFor({ model, maxTokens, cache: '5m' }, { tokens }, price)
      ),
      null,
      model
    );
  }
});

test('after a limit stopped a request, what is offered fits, and it is sent without losing anything', async t => {
  const app = await appFixture(t, {
    modelList: [defaultModel, 'claude-haiku-5-5'].map(id => listed(id, { maxInput: 200000, maxOutput: 64000 }))
  });
  const session = await app.create();
  await app.request('/api/settings', { maxTokens: 32000, turnLimit: 0.1 });
  const stopped = await turn(app, session, { text: 'Hello' });
  const { message, ways } = stopped.find(event => event.type === 'error')!.data;
  assert.match(message, /the money for one turn/);
  assert.equal(app.bodies.length, 0);
  const [shorter, cheaper] = ways;
  assert.ok(shorter.maxTokens >= 4000 && shorter.maxTokens < 32000 && shorter.cost <= 0.1, JSON.stringify(shorter));
  assert.equal(cheaper.model, 'claude-haiku-5-5');
  assert.ok(cheaper.cost <= 0.1);
  // The page shows the same offers after a reload.
  assert.deepEqual((await (await app.request(`/api/sessions/${session.id}`)).json()).lastRun.notices.at(-1).ways, ways);
  // More than the settings allow is refused, so this is no way around a limit.
  for (const maxTokens of [32001, 0, 1.5, '5000']) {
    assert.equal((await app.request(`/api/sessions/${session.id}/run`, { resume: true, maxTokens })).status, 400, String(maxTokens));
  }
  const events = await turn(app, session, { resume: true, maxTokens: shorter.maxTokens });
  assert.ok(!events.some(event => event.type === 'error'));
  assert.equal(app.bodies[0].maxTokens, shorter.maxTokens);
  assert.deepEqual(
    app.store.messages.of(session.id).map((item: any) => item.role),
    ['user', 'assistant']
  );
  // There is nothing left to send again.
  assert.equal((await app.request(`/api/sessions/${session.id}/run`, { resume: true })).status, 409);
  assert.equal((await app.request(`/api/sessions/${session.id}/run`, { resume: true, retry: true })).status, 400);
});

test('a turn that used up its money goes on from where it stopped', async t => {
  let calls = 0;
  const app = await appFixture(t, {
    message: async (body, auth, { usage: onUsage }) => {
      const result = ++calls === 1 ? toolResponse('request_web_access', { reason: 'To look it up' }) : textResponse('Done.');
      result.usage = { input_tokens: 100, output_tokens: 30000 };
      onUsage(result.usage);
      return result;
    }
  });
  await app.request('/api/settings', { maxTokens: 32000, turnLimit: 0.4, webAccess: 'ask' });
  const session = await app.create();
  const first = await turn(app, session, { text: 'Hello' }, () => false);
  const { ways } = first.find(event => event.type === 'error')!.data;
  assert.equal(calls, 1);
  assert.deepEqual(Object.keys(ways[0]), ['cost']);
  assert.equal(ways.length, 1);
  const before = app.store.messages.of(session.id).length;
  assert.ok(!(await turn(app, session, { resume: true })).some(event => event.type === 'error'));
  assert.equal(calls, 2);
  assert.equal(app.store.messages.of(session.id).length, before + 1);
});

test('whatever is left, every offer costs no more than that and asks for less than before', () =>
  fuzz(random => {
    const models = providers.flatMap(provider => provider.modelIds.map(id => modelName(provider, id)));
    const model = random.pick(models);
    const settings = {
      maxTokens: random.between(128, 200000),
      priceOverrides: random.pick([
        {},
        { [model]: { input: random.next() * 20, output: random.next() * 90 } },
        { [model]: { input: 0, output: 0 } }
      ])
    };
    const maxTokens = outputLimit(settings, describeModel(model));
    const counted = { tokens: random.between(0, 900000), estimated: random.pick([true, false]) };
    const cache = random.pick(['off', '5m', '1h'] as const);
    const extra = random.pick([0, random.next()]);
    const room = random.next() * random.pick([0, 0.01, 1, 20]);
    const cost = (name: string, tokens: number) =>
      reserveFor({ model: name, maxTokens: tokens, cache }, counted, getPrice(name, settings.priceOverrides)!, extra);
    for (const way of waysOut(
      {
        request: { model, maxTokens, cache },
        counted,
        settings,
        models: { describe: describeModel, siblings: () => [] },
        allowance: () => extra
      },
      room
    )) {
      assert.ok(way.cost <= room, `${JSON.stringify(way)} does not fit into ${room}`);
      assert.equal(
        way.cost,
        cost(way.model ?? model, way.maxTokens ?? (way.model ? outputLimit(settings, describeModel(way.model)) : maxTokens))
      );
      if (way.maxTokens) assert.ok(way.maxTokens >= 4000 && way.maxTokens < maxTokens);
      if (way.model) assert.ok(way.model !== model && providerOf(way.model).provider === providerOf(model).provider);
    }
  }));

test('an estimate counts exactly what would be sent, also for a conversation that does not exist yet, and leaves nothing behind', async t => {
  const counted: any[] = [];
  const app = await appFixture(t, {
    count: async request => {
      counted.push(structuredClone(request));
      return 1000;
    }
  });
  await fs.writeFile(path.join(app.root, 'AGENTS.md'), 'Always use tabs.');
  const message = { text: ' Explain this ', attachments: [{ name: 'notes.txt', text: 'Some notes' }] };
  const sent = ({ model, system, tools, messages, maxTokens, thinking }: any) => ({ model, system, tools, messages, maxTokens, thinking });
  for (const mode of ['chat', 'code']) {
    const plan = { mode, repo: app.root, instructions: 'Be brief.' };
    const kept = app.store.conversations.list().length;
    const answer = await app.request('/api/estimate', { ...message, ...plan });
    const { inputTokens, newTokens, costWarm } = await answer.json();
    assert.deepEqual(
      [answer.status, inputTokens, newTokens, costWarm > 0, app.store.conversations.list().length, app.store.spending.ledger().length],
      [200, 1000, 1000, true, kept, kept],
      mode
    );
    const session = await app.create(mode, plan);
    await collectEvents(await app.request(`/api/sessions/${session.id}/run`, message));
    const [planned, first] = counted.splice(0);
    assert.deepEqual(sent(planned), sent(first), mode);
    assert.match(JSON.stringify(first), mode === 'code' ? /Be brief\..*Always use tabs\..*Some notes/ : /Be brief\..*Some notes/);
    // The next one counts what was said before as well.
    assert.equal((await app.request(`/api/sessions/${session.id}/estimate`, { text: 'And now?' })).status, 200);
    assert.deepEqual(counted.splice(0)[0].messages.length, 3);
  }
  for (const wrong of [
    { mode: 'chat' },
    { mode: 'chat', text: '  ' },
    { text: 'No mode' },
    { mode: 'code', repo: path.join(app.root, 'missing'), text: 'Hi' },
    { mode: 'chat', text: 'Hi', attachments: [{ name: '.env', text: 'KEY=1' }] },
    { mode: 'chat', text: 'x'.repeat(400001) }
  ]) {
    assert.equal((await app.request('/api/estimate', wrong)).status, 400, JSON.stringify(wrong).slice(0, 80));
  }
  assert.equal(app.store.conversations.list().length, 2);
});
