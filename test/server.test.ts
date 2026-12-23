// The local server: who may talk to it, and one complete conversation.
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { socketOwner } from '../src/server/asking-user.ts';
import { appFixture, collectEvents } from './support/app.ts';
import { fuzz } from './support/random.ts';

test('HTTP API protects origins, sessions, CSRF, and secrets', async t => {
  const app = await appFixture(t);
  assert.equal((await fetch(`${app.base}/api/state`)).status, 401);
  assert.equal((await app.request('/api/state', undefined, { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await app.request('/api/settings', { budget: 7 }, { headers: { 'x-csrf-token': 'wrong' } })).status, 403);
  // Another program on this computer has the same address with another port, and the browser calls that the same site. A link from there works.
  // (Node's own fetch would write these headers by itself.)
  const from = (site: string, mode = 'cors', method = 'GET') =>
    new Promise<number | undefined>((resolve, reject) => {
      http
        .request(`${app.base}/api/bootstrap`, { method, headers: { 'sec-fetch-site': site, 'sec-fetch-mode': mode } }, response => {
          response.resume();
          resolve(response.statusCode);
        })
        .on('error', reject)
        .end();
    });
  assert.deepEqual(
    await Promise.all([
      from('same-origin'),
      from('none', 'navigate'),
      from('same-site', 'navigate'),
      from('same-site'),
      from('cross-site', 'navigate'),
      from('same-site', 'navigate', 'POST'),
      from('')
    ]),
    [200, 200, 200, 403, 403, 403, 403]
  );
  const page = await fetch(`${app.base}/`);
  for (const header of ['cross-origin-opener-policy', 'cross-origin-resource-policy']) {
    assert.equal(page.headers.get(header), 'same-origin');
  }
  const state = await (await app.request('/api/state')).text();
  assert.ok(!state.includes('test-key-not-a-real-key'));
  assert.equal((await app.request('/api/settings', { maxTokens: 1 })).status, 400);
  assert.equal((await app.request('/api/settings', { priceOverrides: { future: { input: -1, output: 1 } } })).status, 400);
  assert.equal((await app.request('/api/sessions', { mode: 'code', repo: 'relative/path' })).status, 400);
});

test('on Linux, the owner of a connection is found among all others', () =>
  fuzz(random => {
    const hex = (value: number, length: number) => value.toString(16).toUpperCase().padStart(length, '0');
    const address = () => [127, 0, 0, random.between(1, 3)];
    const written = (parts: number[]) =>
      parts
        .toReversed()
        .map(part => hex(part, 2))
        .join('');
    const sockets = Array.from({ length: random.between(0, 8) }, () => ({
      from: address(),
      port: random.between(1, 4),
      to: random.between(1, 4),
      user: random.between(0, 70000),
      wide: random.pick([true, false])
    }));
    const line = ({ from, port, to, user, wide }: (typeof sockets)[number], index: number) => {
      const zeros = wide ? '0000000000000000FFFF0000' : '';
      return `   ${index}: ${zeros}${written(from)}:${hex(port, 4)} ${zeros}0100007F:${hex(to, 4)} 01 00000000:00000000 00:00000000 00000000 ${String(user).padStart(5)}        0 12345 1 0000000000000000 20 4 30 10 -1`;
    };
    const table = [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      ...sockets.map(line),
      random.pick(['', 'nonsense', '  9:'])
    ].join('\n');
    const asked = { from: address(), port: random.between(1, 4), to: random.between(1, 4) };
    const right = sockets.find(({ from, port, to }) => from.join() === asked.from.join() && port === asked.port && to === asked.to);
    assert.equal(socketOwner(table, asked.from.join('.'), asked.port, asked.to), right?.user ?? null);
  }));

test('two copies of the app in one browser do not sign each other out', async t => {
  const apps = await Promise.all([appFixture(t), appFixture(t)]);
  // The browser sends every cookie of 127.0.0.1 to both, whatever the port.
  const cookies = await Promise.all(
    apps.map(async app => ((await fetch(`${app.base}/api/bootstrap`)).headers.get('set-cookie') ?? '').split(';')[0])
  );
  assert.notEqual(cookies[0].split('=')[0], cookies[1].split('=')[0]);
  for (const app of apps) assert.equal((await fetch(`${app.base}/api/state`, { headers: { cookie: cookies.join('; ') } })).status, 200);
  assert.equal((await fetch(`${apps[0].base}/api/state`, { headers: { cookie: cookies[1] } })).status, 401);
});

test('chat streams, persists, exports, and accounts for tokens without paid API calls', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Say hello' }));
  assert.ok(events.some(event => event.type === 'text' && event.data.text.includes('Answer')));
  assert.equal(events.at(-1)!.type, 'done');
  assert.equal(app.requests(), 1);
  const detail = await (await app.request(`/api/sessions/${session.id}`)).json();
  assert.equal(detail.messages.length, 2);
  assert.equal(detail.session.title, 'Say hello');
  assert.equal(app.store.spending.ledger().length, 1);
  assert.equal(app.store.spending.total(), 0.0004);
  const exported = await (await app.request(`/api/sessions/${session.id}/export`)).json();
  assert.equal(exported.usage.length, 1);
  assert.equal((await app.request(`/api/sessions/${session.id}`, undefined, { method: 'DELETE' })).status, 200);
  assert.equal(app.store.spending.total(), 0.0004);
});

test('models load for a key that came from the environment, so the context window is known', async t => {
  const app = await appFixture(t);
  assert.deepEqual((await (await app.request('/api/state')).json()).models, []);
  await app.loadModels();
  const state = await (await app.request('/api/state')).json();
  assert.equal(state.models[0].maxInput, 200000);
});
