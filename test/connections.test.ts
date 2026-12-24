// Keys: where they come from, what happens to a wrong one, and what works without one.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderClient } from '../src/providers/contract.ts';
import { onlineProviders } from '../src/providers/registry.ts';
import { Connections } from '../src/server/connection.ts';
import { appFixture, defaultModel, listed, textResponse, turn } from './support/app.ts';

const [first] = onlineProviders;
const model = first.defaultModel;
const request = { model, maxTokens: 100, messages: [] };
const working = (more: Partial<ProviderClient> = {}): ProviderClient => ({
  models: async () => [listed(model)],
  count: async () => ({ tokens: 5 }),
  message: async () => textResponse(),
  ...more
});
const connect = (more: Partial<ProviderClient> = {}, key = 'key-from-environment') =>
  new Connections({ [first.environment.key]: key }, { clients: { [first.id]: working(more) } });

const sourceOf = (connections: Connections) => {
  const [provider] = connections.summary();
  return provider.local ? null : provider.keySource;
};

test('a key from the environment is used, and one from the page replaces it only after the provider accepted it', async () => {
  const used: string[] = [];
  const connections = connect({
    models: async ({ key }) => {
      if (key.startsWith('wrong')) throw new Error('invalid key');
      return [listed(model)];
    },
    message: async (_request, { key }) => {
      used.push(key);
      return textResponse();
    }
  });
  assert.equal(sourceOf(connections), 'environment');
  await assert.rejects(connections.check({ key: 'wrong-key-from-page' }), /invalid key/);
  await connections.message(request, {});
  const { use } = await connections.check({ key: 'right-key-from-page' });
  await connections.message(request, {});
  assert.equal(use().length, 1);
  await connections.message(request, {});
  assert.deepEqual(used, ['key-from-environment', 'key-from-environment', 'right-key-from-page']);
  assert.equal(sourceOf(connections), 'memory');
  // The page gets to know that there is a key, never the key.
  assert.ok(!JSON.stringify(connections.summary()).includes('key-from'));
});

test('without a key nothing is sent, and the message says whose key is missing', async () => {
  const connections = connect({ message: async () => assert.fail('A request was sent without a key.') }, '');
  assert.equal(connections.configured, false);
  assert.equal(connections.connected(model), false);
  for (const attempt of [() => connections.require(model), () => connections.message(request, {})]) {
    assert.throws(attempt, new RegExp(`Connect your ${first.company} API key`));
  }
  // What the app knows on its own is still there.
  assert.equal(connections.describe(model).name, first.describe(model).name);
  for (const input of [
    { key: 'short' },
    { key: 'with a space in it' },
    { key: 'long-enough-key', workspaceId: 'two\nlines' },
    { key: 'long-enough-key', provider: 'nobody' }
  ]) {
    await assert.rejects(connections.check(input));
  }
});

test('a provider that does not answer keeps its known models, and a senseless token count stops the request', async () => {
  const connections = connect({
    models: async () => {
      throw new Error('no answer');
    },
    count: async () => ({ tokens: Number.NaN })
  });
  await assert.rejects(connections.load(), /no answer/);
  assert.deepEqual(connections.models, []);
  assert.equal(connections.connected(model), true);
  await assert.rejects(connections.count(request), /invalid token estimate/);
});

test('after disconnecting, a conversation asks for the key again and nothing is spent', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  assert.equal((await app.request('/api/disconnect', {})).status, 200);
  const refused = await app.request(`/api/sessions/${session.id}/run`, { text: 'Hello' });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /Connect your .* API key/);
  assert.equal(app.requests(), 0);
  assert.equal(app.store.spending.ledger().length, 0);
  const connected = await app.request('/api/connection', { key: 'another-test-key' });
  assert.deepEqual(
    (await connected.json()).models.map(item => item.id),
    [defaultModel]
  );
  assert.ok(!(await turn(app, session, { text: 'Hello' })).some(event => event.type === 'error'));
});
