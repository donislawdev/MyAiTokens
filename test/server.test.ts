// The local server: who may talk to it, and one complete conversation.
import assert from 'node:assert/strict';
import test from 'node:test';
import { appFixture, collectEvents } from './support/app.ts';

test('HTTP API protects origins, sessions, CSRF, and secrets', async t => {
  const app = await appFixture(t);
  assert.equal((await fetch(`${app.base}/api/state`)).status, 401);
  assert.equal((await app.request('/api/state', undefined, { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await app.request('/api/settings', { budget: 7 }, { headers: { 'x-csrf-token': 'wrong' } })).status, 403);
  const state = await (await app.request('/api/state')).text(); assert.ok(!state.includes('test-key-not-a-real-key'));
  assert.equal((await app.request('/api/settings', { maxTokens: 1 })).status, 400);
  assert.equal((await app.request('/api/settings', { priceOverrides: { future: { input: -1, output: 1 } } })).status, 400);
  assert.equal((await app.request('/api/sessions', { mode: 'code', repo: 'relative/path' })).status, 400);
});

test('two copies of the app in one browser do not sign each other out', async t => {
  const apps = await Promise.all([appFixture(t), appFixture(t)]);
  // The browser sends every cookie of 127.0.0.1 to both, whatever the port.
  const cookies = await Promise.all(apps.map(async app => ((await fetch(`${app.base}/api/bootstrap`)).headers.get('set-cookie') ?? '').split(';')[0]));
  assert.notEqual(cookies[0].split('=')[0], cookies[1].split('=')[0]);
  for (const app of apps) assert.equal((await fetch(`${app.base}/api/state`, { headers: { cookie: cookies.join('; ') } })).status, 200);
  assert.equal((await fetch(`${apps[0].base}/api/state`, { headers: { cookie: cookies[1] } })).status, 401);
});

test('chat streams, persists, exports, and accounts for tokens without paid API calls', async t => {
  const app = await appFixture(t); const session = await app.create();
  const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Say hello' }));
  assert.ok(events.some(event => event.type === 'text' && event.data.text.includes('Answer')));
  assert.equal(events.at(-1)!.type, 'done'); assert.equal(app.requests(), 1);
  const detail = await (await app.request(`/api/sessions/${session.id}`)).json();
  assert.equal(detail.messages.length, 2); assert.equal(detail.session.title, 'Say hello'); assert.equal(app.store.ledger().length, 1);
  assert.equal(app.store.spent(), 0.0004);
  const exported = await (await app.request(`/api/sessions/${session.id}/export`)).json(); assert.equal(exported.usage.length, 1);
  assert.equal((await app.request(`/api/sessions/${session.id}`, undefined, { method: 'DELETE' })).status, 200);
  assert.equal(app.store.spent(), 0.0004);
});

test('models load for a key that came from the environment, so the context window is known', async t => {
  const app = await appFixture(t);
  assert.deepEqual((await (await app.request('/api/state')).json()).models, []);
  await app.loadModels();
  const state = await (await app.request('/api/state')).json();
  assert.equal(state.models[0].maxInput, 200000);
});
