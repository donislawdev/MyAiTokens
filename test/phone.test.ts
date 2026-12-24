// The app on a phone: other apps there can reach its server, and it has no project folders and no other programs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/server/app.ts';
import { listenAnywhere } from '../src/server/port.ts';
import { beforeCleanup, dataOf, fixture } from './support/app.ts';

test('on a phone, only who has the cookie gets in, and nothing leads to files or programs', async t => {
  const root = await fixture(t);
  const app = createApp({ dataDir: dataOf(root), environment: {}, device: 'phone' });
  beforeCleanup(root, app.end);
  const base = `http://127.0.0.1:${await listenAnywhere(app.server)}`;

  // Another app asks like the page would. It gets neither the cookie nor the token.
  const stranger = await fetch(`${base}/api/bootstrap`);
  assert.equal(stranger.ok, false);
  assert.equal(stranger.headers.get('set-cookie'), null);
  assert.ok(!(await stranger.text()).includes('csrf'));

  const cookie = app.cookie().split(';')[0];
  const answer = await fetch(`${base}/api/bootstrap`, { headers: { cookie } });
  const summary = await answer.json();
  assert.equal(answer.status, 200);
  assert.equal(summary.device, 'phone');
  assert.ok(summary.providers.length > 0 && summary.providers.every((provider: { local?: object }) => !provider.local));

  const headers = { cookie, origin: base, 'x-csrf-token': summary.csrf, 'content-type': 'application/json' };
  const post = (address: string, body: object) => fetch(`${base}${address}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const code = await post('/api/sessions', { mode: 'code', repo: root });
  assert.equal(code.status, 400);
  assert.match((await code.json()).error, /needs the app on a computer/);
  assert.equal((await post('/api/sessions', { mode: 'chat' })).ok, true);
  for (const address of ['/api/browse', '/api/servers']) assert.equal((await fetch(`${base}${address}`, { headers })).status, 404);
  assert.equal((await post('/api/servers', { name: 'x', command: 'node' })).status, 404);
});

// Starts the file that the app around it starts on a phone, and gives it this first line.
function startWith(line: string) {
  const file = path.join(import.meta.dirname, '..', 'src', 'server', 'phone.ts');
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', file], { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.write(`${line}\n`);
  return child;
}
test('the start on a phone says where the page is and what opens it, and ends with the app around it', async t => {
  const child = startWith(JSON.stringify({ folder: dataOf(await fixture(t)), key: randomBytes(32).toString('base64') }));
  const ended = once(child, 'exit');
  t.after(() => child.kill());
  const [said] = await once(child.stdout, 'data');
  const { address, cookie } = JSON.parse(String(said));
  assert.equal((await fetch(`${address}/api/bootstrap`)).ok, false);
  assert.equal((await fetch(`${address}/api/bootstrap`, { headers: { cookie: cookie.split(';')[0] } })).status, 200);
  child.stdin.end();
  assert.deepEqual(await ended, [0, null]);
});

test('a first line that makes no sense ends the start with a message that does not repeat it', async () => {
  const folder = path.join(import.meta.dirname, 'never-made');
  for (const line of [
    '',
    'secret',
    '[]',
    '{"key":"secret"}',
    JSON.stringify({ folder: 'secret', key: 'x' }),
    JSON.stringify({ folder, key: 'secret' })
  ]) {
    const child = startWith(line);
    let said = '';
    child.stderr.on('data', data => {
      said += data;
    });
    const [code] = await once(child, 'close');
    assert.equal(code, 1, line);
    assert.match(said, /has to/);
    assert.ok(!said.includes('secret'), said);
  }
});
