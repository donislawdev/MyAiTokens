// Page preview and screenshots.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { appFixture, textResponse, turn, usage } from './support/app.ts';

test('a project page is previewed in a sandbox, with the project file rules and no cookie', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  await fs.writeFile(path.join(app.root, 'index.html'), '<h1>Hi</h1><link rel="stylesheet" href="style.css">');
  await fs.writeFile(path.join(app.root, 'style.css'), 'h1{color:red}');
  await fs.writeFile(path.join(app.root, '.env'), 'SECRET=1');
  await fs.mkdir(path.join(app.root, 'site'));
  await fs.writeFile(path.join(app.root, 'site', 'index.html'), '<p>Folder index</p>');
  const get = (token, name) => fetch(`${app.base}/preview/${token}/${session.id}/${name}`);
  const token = app.state.previewToken;
  assert.match(token, /^[a-f0-9]{64}$/);
  const page = await get(token, 'index.html');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type')!, /^text\/html/);
  assert.match(page.headers.get('content-security-policy')!, /^sandbox allow-scripts;.*connect-src 'self'/);
  assert.match(await page.text(), /<h1>Hi<\/h1>/);
  const style = await get(token, 'style.css');
  assert.match(style.headers.get('content-type')!, /^text\/css/);
  assert.equal(await style.text(), 'h1{color:red}');
  assert.match(await (await get(token, 'site/')).text(), /Folder index/);
  assert.match(await (await get(token, 'site')).text(), /Folder index/);
  // In a tab of its own, the page is in a frame. Without one, it could send the whole tab to another address, with a project file in it.
  const tab = await fetch(`${app.base}/preview/${token}/${session.id}/index.html?a=1&b="><script>`, {
    headers: { 'sec-fetch-dest': 'document' }
  });
  const shell = await tab.text();
  assert.match(shell, /<iframe title="Preview" sandbox="allow-scripts" src="\/preview\/[^"<>]+index\.html\?a=1&amp;b=[^"<>]*"><\/iframe>$/);
  assert.ok(!shell.includes('Hi'));
  assert.match(tab.headers.get('content-security-policy')!, /^default-src 'none'; frame-src 'self';/);
  // The address is the only credential, and the usual file rules apply.
  assert.equal((await get('0'.repeat(64), 'index.html')).status, 403);
  const refused = [
    ['.env', '.ENV', '.env%20', '.env.', '.env::$DATA', 'site/%2E%2E%2F.env', '.git%2Fconfig'],
    ['..%2F..%2Fsecret.txt', '..%5C..%5Csecret.txt', 'site%2F..%2F..%2Fsecret.txt', 'site%5C..%5C..%5Csecret.txt'],
    ['%2Fetc%2Fpasswd', 'C:%5CWindows%5Cwin.ini', 'C:index.html', '%5C%5Cserver%5Cshare%5Cfile.txt', 'index.html%00.png']
  ];
  for (const name of refused.flat()) assert.equal((await get(token, name)).status, 403, name);
  // Decoded once and not twice, so this is only a file with a strange name.
  assert.equal((await get(token, '..%252Fsecret.txt')).status, 404);
  assert.equal((await get(token, '%E0%A4%A')).status, 400);
  assert.equal((await get(token, 'missing.html')).status, 404);
  const chat = await app.create('chat');
  assert.equal((await fetch(`${app.base}/preview/${token}/${chat.id}/index.html`)).status, 404);
  assert.equal((await fetch(`${app.base}/preview/${token}/${session.id}/index.html`, { method: 'POST' })).status, 401);
});

test('the screenshot tool shows a project page to the model, and refuses anything that is not a page', async t => {
  const shots: any[] = [];
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
  const app = await appFixture(t, {
    screenshot: async options => {
      shots.push({ path: options.path, width: options.width, height: options.height });
      return png;
    }
  });
  const session = await app.create('code');
  await fs.writeFile(path.join(app.root, 'index.html'), '<h1>Hi</h1>');
  await fs.writeFile(path.join(app.root, 'notes.txt'), 'text');
  const call = (id, input) => ({ type: 'tool_use', id, name: 'screenshot', input });
  app.queue.push(
    () => ({
      content: [
        call('s-1', { path: 'index.html', width: 390, height: 844 }),
        call('s-2', { path: 'notes.txt' }),
        call('s-3', { path: 'index.html', width: 99999 })
      ],
      usage,
      stop_reason: 'tool_use'
    }),
    body => {
      const [first, second, third] = body.messages.at(-1).content;
      assert.equal(first.content.find(block => block.type === 'image').source.data, png.toString('base64'));
      assert.equal(second.is_error, true);
      assert.match(second.content, /HTML, SVG, or image/);
      assert.ok(third.content.some(block => block.type === 'image'));
      return textResponse('Looks fine.');
    }
  );
  const events = await turn(app, session, { text: 'Check the page' });
  assert.ok(!events.some(event => event.type === 'error'));
  assert.deepEqual(shots[0], { path: 'index.html', width: 390, height: 844 });
  assert.equal(shots[1].width, 2400);
  assert.equal(shots.length, 2);
  assert.ok(
    app.store.messages.of(session.id).some(message => JSON.stringify(message.content).includes('screenshot of index.html (390x844)'))
  );
});

test('the screenshot browser is found from known places, and its size is kept within limits', async () => {
  const { browserCandidates, screenshotSize, findBrowser } = await import('../src/project/screenshot.ts');
  assert.deepEqual(browserCandidates('linux', { SCREENSHOT_BROWSER: '/opt/b' }), ['/opt/b']);
  assert.ok(browserCandidates('win32', { PROGRAMFILES: 'C:\\Program Files' }).some(item => /msedge\.exe$/.test(item)));
  assert.deepEqual(screenshotSize(), { width: 1280, height: 800 });
  assert.deepEqual(screenshotSize(5, 99999), { width: 200, height: 4000 });
  assert.equal(await findBrowser(['/definitely/not/here']), null);
  // Everything but the app itself goes to a proxy that is not there. That the browser keeps to it is checked with a real one (npm run check:page).
  const { onlyFrom } = await import('../src/project/screenshot.ts');
  assert.deepEqual(onlyFrom('http://127.0.0.1:3210/preview/x/y/index.html?picture').slice(0, 2), [
    '--proxy-server=http://127.0.0.1:9',
    '--proxy-bypass-list=<-loopback>;127.0.0.1:3210'
  ]);
});
