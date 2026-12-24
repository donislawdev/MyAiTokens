// Showing the page when the app starts: what is started for it, what that program gets to know, and whose page it is.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { type TestContext } from 'node:test';
import manifest from '../package.json' with { type: 'json' };
import { onlineProviders } from '../src/providers/registry.ts';
import { desktopEnvironment } from '../src/project/commands.ts';
import { openerOf, runningVersion } from '../src/server/open-page.ts';
import { appFixture } from './support/app.ts';
import { fuzz } from './support/random.ts';

const address = 'http://127.0.0.1:3210';

test('each system opens the page with its own program, and only where somebody can see it', () => {
  const opener = (platform: string, environment = {}) => {
    const found = openerOf(address, platform, environment);
    return found && [found.executable, ...found.args];
  };
  assert.deepEqual(opener('win32', { SystemRoot: 'D:\\Win' }), ['D:\\Win\\System32\\rundll32.exe', 'url.dll,FileProtocolHandler', address]);
  assert.deepEqual(opener('win32')?.[0], 'C:\\Windows\\System32\\rundll32.exe');
  assert.deepEqual(opener('darwin'), ['/usr/bin/open', address]);
  assert.deepEqual(
    [opener('linux'), opener('linux', { DISPLAY: ':0' }), opener('linux', { WAYLAND_DISPLAY: 'wayland-0' })?.[0]],
    [null, ['xdg-open', address], 'xdg-open']
  );
  for (const platform of ['win32', 'darwin', 'linux']) {
    assert.equal(opener(platform, { DISPLAY: ':0', SSH_CONNECTION: '192.0.2.1 1 192.0.2.2 22' }), null, platform);
  }
});

// The names under which the app looks for a key.
const keyNames = onlineProviders.map(({ environment }) => environment.key);
test('the browser never gets a key', () =>
  fuzz(random => {
    const secret = `secret-${random.next()}`;
    const others = ['PATH', 'DISPLAY', 'XDG_RUNTIME_DIR', 'NODE_OPTIONS', 'PORT', 'GITHUB_TOKEN', 'XAUTHORITY', 'MY_XDG_KEY'];
    const environment = Object.fromEntries(
      [...keyNames, 'GITHUB_TOKEN', 'MY_XDG_KEY'].map(name => [random.pick([name, name.toLowerCase()]), secret])
    );
    for (const name of others) environment[name] ??= random.pick(['', '/somewhere', ':0']);
    const given = desktopEnvironment(environment);
    assert.ok(!Object.values(given).includes(secret), Object.keys(given).join());
    assert.deepEqual([given.PATH, given.DISPLAY, given.NODE_OPTIONS], [environment.PATH, environment.DISPLAY, undefined]);
  }));

async function serve(t: TestContext, answer: http.RequestListener) {
  const server = http.createServer(answer).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
test('a second start shows the page of this app, and never the one of another program on the same port', async t => {
  const app = await appFixture(t);
  assert.equal(await runningVersion(app.base), manifest.version);
  assert.equal(await runningVersion(await serve(t, (_, response) => response.end('<title>Something else</title>'))), null);
  assert.equal(
    await runningVersion(
      await serve(t, (_, response) => {
        response.statusCode = 500;
        response.end('<title>My AI Tokens</title>');
      })
    ),
    null
  );
  assert.equal(
    await runningVersion(
      await serve(t, (_, response) => {
        response.writeHead(302, { location: app.base });
        response.end();
      })
    ),
    null,
    'it only points to this app'
  );
  // A page with the name of this app is not enough: a version that is no version would end up in the window.
  assert.equal(
    await runningVersion(
      await serve(t, (request, response) =>
        response.end(request.url === '/' ? '<title>My AI Tokens</title>' : '{"version":"1.0.0\\u001b[2J"}')
      )
    ),
    null
  );
  assert.equal(await runningVersion(await serve(t, () => {}), 200), null, 'it never answers');
  assert.equal(
    await runningVersion(
      await serve(t, (_, response) => {
        response.write('<title>');
      }),
      200
    ),
    null,
    'it never finishes'
  );
});
