// MCP servers as running programs: both kinds of the protocol, what a call brings, and everything that such a program can do wrong.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { McpClient } from '../src/mcp/client.ts';
import { lineReader, readMessages, ServerConnection } from '../src/mcp/connection.ts';
import { readAnswer } from '../src/mcp/result.ts';
import { errorMessage } from '../src/values.ts';
import { fixture } from './support/app.ts';
import { png, until } from './support/helpers.ts';
import { serverCommand } from './support/mcp.ts';
import { fuzz, type Random } from './support/random.ts';

const about = { name: 'test', version: '1.0.0' };
const options = { timeout: 20000 };
interface Setup {
  secrets?: Record<string, string>;
  handshake?: boolean;
  timeout?: number;
  signal?: AbortSignal;
}
// A server that behaves as the words say. `started` holds every program that was needed to get to know it.
function serverOf(t: TestContext, words: string, { secrets, ...rest }: Setup = {}) {
  const started: ServerConnection[] = [];
  t.after(() => Promise.all(started.map(connection => connection.close())));
  const start = () => {
    started.push(new ServerConnection({ command: serverCommand(words), secrets }));
    return started.at(-1)!;
  };
  return { started, open: () => McpClient.open({ start, about, timeout: 20000, ...rest }) };
}
const names = async (client: McpClient) => (await client.tools(options)).tools.map(tool => tool.name);
const say = async (client: McpClient, tool: string, input = {}) => readAnswer(await client.call(tool, input, options));

test('servers of both kinds are understood, whatever they do with a question they do not know', async t => {
  // What each one needs: whether it is greeted, and how many programs it took.
  const expected: Record<string, [boolean, number]> = {
    '': [false, 1],
    chatty: [false, 1],
    pages: [false, 1],
    older: [true, 1],
    'older silent': [true, 1],
    'older strict': [true, 2],
    'older curious': [true, 1]
  };
  for (const [words, [handshake, programs]] of Object.entries(expected)) {
    const { open, started } = serverOf(t, words);
    const client = await open();
    assert.equal(client.handshake, handshake, words);
    assert.equal(started.length, programs, words);
    assert.deepEqual((await names(client)).slice(0, 4), ['echo', 'add', 'picture', 'files.read'], words);
    assert.equal((await say(client, 'echo', { text: 'Zażółć\n„gęślą” 🎉' })).text, 'Zażółć\n„gęślą” 🎉', words);
    await client.close();
  }
});

test('what was known about a server saves the question, and does not lock it out when it has changed', async t => {
  const known = serverOf(t, 'older silent', { handshake: true });
  const begin = Date.now();
  assert.equal((await known.open()).handshake, true);
  assert.ok(Date.now() - begin < 2900, 'It waited for an answer that this server never gives.');
  const updated = serverOf(t, '', { handshake: true });
  assert.equal((await updated.open()).handshake, false);
  assert.equal(updated.started.length, 2);
});

test('a result arrives as text and pictures', async t => {
  const client = await serverOf(t, '').open();
  assert.deepEqual(await say(client, 'picture'), { text: 'Here it is.', images: [{ type: 'image/png', bytes: png }], failed: false });
  assert.deepEqual(await say(client, 'fail'), { text: 'The database is locked.', images: [], failed: true });
  assert.match((await say(client, 'add', { a: 2, b: 3 })).text, /"sum": 5/);
  assert.equal((await say(client, 'files.read', { path: 'a.txt' })).text, '[file:///a.txt]\nWhat is in the file.');
  await assert.rejects(say(client, 'missing'), /Unknown tool: missing/);
  // The question of a server is not answered, and the call says why.
  await assert.rejects(say(await serverOf(t, 'asks').open(), 'echo'), /wants to ask the user something/);
});

test('a server that cannot be used is stopped, and the reason is told', async t => {
  const refused: Record<string, RegExp> = {
    fails: /exit code 3\. Its last output:\nThe access token is missing\./,
    future: /version of the protocol that this app does not know: 2031-01-01/,
    'older ancient': /does not know: 2023-01-01/,
    off: /^Error: Switch it on in its settings first\.$/,
    rubbish: /lines that are not messages/,
    flood: /a line of more than 32 MB/
  };
  for (const [words, reason] of Object.entries(refused)) {
    const { open, started } = serverOf(t, words);
    // Some get as far as being known.
    const end = open().then(({ connection }) => connection.over.then(why => Promise.reject(why)));
    await assert.rejects(end, reason, words);
    assert.ok(started.length && started.every(connection => !connection.running), words);
  }
  const missing = () => new ServerConnection({ command: { executable: 'no-such-program-anywhere', args: [] } });
  await assert.rejects(
    async () => errorMessage(await missing().over).includes('no-such-program') && assert.fail('no-such-program'),
    /no-such-program/
  );
});

test('waiting ends in time, when the user stops it, and when the program does', async t => {
  await assert.rejects(serverOf(t, 'dumb', { timeout: 900 }).open(), /did not answer within 1 second\./);
  const client = await serverOf(t, '').open();
  await assert.rejects(client.call('wait', {}, { timeout: 200 }), /did not answer within 1 second\./);
  const stop = new AbortController();
  const stopped = client.call('wait', {}, { timeout: 20000, signal: stop.signal });
  stop.abort();
  await assert.rejects(stopped, /Stopped by the user/);
  await assert.rejects(client.call('echo', {}, { timeout: 20000, signal: stop.signal }), /Stopped by the user/);
  // It still answers others, and heard twice that nobody waits any more.
  assert.equal((await say(client, 'echo', { text: 'ok' })).text, 'ok');
  const waiting = client.call('wait', {}, options);
  await Promise.all([
    assert.rejects(waiting, /exit code 1\. Its last output:\nCancelled: 1\nCancelled: 2\nOut of memory\./),
    assert.rejects(say(client, 'die'), /Out of memory/)
  ]);
  await assert.rejects(say(client, 'echo'), /has stopped with exit code 1/);
});

test('a server gets its own secret values and none of the keys of this app, and they stay out of what it says', async t => {
  process.env.ANTHROPIC_API_KEY ??= 'test-key-of-the-app';
  const secrets = { SHORT: 'secret-value', SERVICE_TOKEN: 'secret-value-1', PORT: '3000' };
  const client = await serverOf(t, '', { secrets }).open();
  const { text } = await say(client, 'environment');
  assert.equal(JSON.parse(text).SERVICE_TOKEN, 'secret-value-1');
  assert.ok(!text.includes('ANTHROPIC_API_KEY'));
  assert.equal(client.connection.hide('Bearer secret-value-1 at 3000, secret-value'), 'Bearer [SERVICE_TOKEN] at 3000, [SHORT]');
});

test('a program that goes on after it should have ended is stopped', async t => {
  const { open, started } = serverOf(t, 'stubborn');
  const client = await open();
  const begin = Date.now();
  await client.close();
  assert.ok(!started[0].running && Date.now() - begin < 10000);
});

test('a server with too many tools or pages without end is read up to a limit', async t => {
  const { tools, more } = await (await serverOf(t, 'endless').open()).tools(options);
  assert.deepEqual([tools.length, more], [200, true]);
});

test('a program is started anew by its count, which the tests of changes rely on', async t => {
  const root = await fixture(t);
  const state = path.join(root, 'starts');
  for (const expected of [9, 10]) {
    const client = await serverOf(t, 'changes', { secrets: { MCP_STATE: state } }).open();
    assert.equal((await names(client)).length, expected);
    await client.close();
  }
  await until(async () => (await fs.readFile(state, 'utf8')) === '2');
});

// A message, now and then with something that no server should write.
const strange = (random: Random): unknown =>
  random.pick<unknown>([
    null,
    true,
    -1,
    1e999,
    '',
    '\u0000',
    '\ud800',
    [],
    {},
    [[]],
    { id: 1 },
    { id: '1', result: 5 },
    { method: 7 },
    { error: 'x' }
  ]);
test('fuzz: lines arrive whole however they are cut, and no line breaks the reader', async () => {
  await fuzz(random => {
    const lines = Array.from({ length: random.between(1, 8) }, () => {
      const text = JSON.stringify({
        id: random.between(0, 3),
        result: { text: 'ż\r🎉'.repeat(random.between(0, 5)), odd: strange(random) }
      });
      return random.between(0, 3) ? text : text.slice(0, random.between(0, text.length));
    });
    const whole = `${lines.join('\n')}\n`;
    const seen: string[] = [];
    let long = 0;
    const read = lineReader(
      line => seen.push(line),
      1000,
      () => long++
    );
    for (let at = 0; at < whole.length;) {
      const size = random.between(1, 40);
      read(whole.slice(at, at + size));
      at += size;
    }
    assert.deepEqual([seen, long], [lines, 0]);
    for (const line of [...seen, JSON.stringify(strange(random)), JSON.stringify([strange(random), strange(random)])]) {
      const messages = readMessages(line);
      assert.ok(messages === null || messages.every(message => typeof message === 'object' && message !== null));
    }
  });
});
test('fuzz: any result becomes something to read or to look at', async () => {
  const value = (random: Random, depth = 0): unknown =>
    depth > 2 || random.between(0, 2)
      ? strange(random)
      : { [random.pick(['text', 'data', 'uri', 'resource', 'blob'])]: value(random, depth + 1) };
  await fuzz(random => {
    const types = ['text', 'image', 'audio', 'resource_link', 'resource', 'new', 7, undefined];
    const part = () =>
      random.between(0, 5)
        ? { ...Object(value(random)), type: random.pick(types), text: value(random), data: value(random), resource: value(random) }
        : value(random);
    const content = random.between(0, 5) ? Array.from({ length: random.between(0, 9) }, part) : value(random);
    const { text, images, failed } = readAnswer({ content, structuredContent: value(random), isError: value(random) });
    assert.ok(typeof text === 'string' && (text.length > 0 || images.length > 0) && typeof failed === 'boolean');
  });
});
