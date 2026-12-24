// The MCP servers that the user added: what is saved, when their programs run, and what happens when a server changes or keeps stopping.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { McpClient } from '../src/mcp/client.ts';
import { Programs } from '../src/mcp/programs.ts';
import { McpServers } from '../src/mcp/servers.ts';
import { SavedKeys } from '../src/server/saved-keys.ts';
import { ServerSecrets } from '../src/server/server-secrets.ts';
import { beforeCleanup, fixture, openStore } from './support/app.ts';
import { memorySafe, until } from './support/helpers.ts';
import { serverCommand } from './support/mcp.ts';

const signal = new AbortController().signal;
const patience = { timeout: 20000, signal };
// The servers of one app. `again` is the next start of the app, with the same database and the same safe.
async function serversOf(t: TestContext, safe = memorySafe()) {
  const root = await fixture(t);
  const store = openStore(root);
  const running: McpServers[] = [];
  beforeCleanup(root, async () => {
    for (const servers of running) await servers.stopAll();
    store.close();
  });
  const start = async () => {
    const saved = new SavedKeys(safe);
    await saved.open();
    const servers = new McpServers({
      storage: store.servers,
      secrets: new ServerSecrets(saved),
      about: { name: 'test', version: '1.0.0' }
    });
    running.push(servers);
    return servers;
  };
  const state = path.join(root, 'starts');
  const starts = async () => Number(await fs.readFile(state, 'utf8').catch(() => 0));
  return { root, safe, servers: await start(), again: start, state, starts };
}
const secrets = (state: string) => ({ MCP_STATE: state });
const use = async (servers: McpServers, tool: string, input = {}) => {
  const { server } = servers.use(tool);
  await servers.ready(server.id, signal);
  return (await servers.call(server.id, servers.use(tool).tool.name, input, patience)).text;
};

test('a server is saved once it has shown its tools, and starts again with the first call', async t => {
  const { root, servers, again, state, starts, safe } = await serversOf(t);
  await assert.rejects(servers.add({ name: 'broken', command: serverCommand('fails'), secrets: {} }), /The access token is missing/);
  assert.deepEqual(servers.list(), []);
  const { server, kept } = await servers.add({
    name: 'Tools',
    command: serverCommand(),
    secrets: { ...secrets(state), TOKEN: 'secret-value-1' }
  });
  assert.deepEqual([kept, server.secrets, servers.state(server.id).state], [true, ['MCP_STATE', 'TOKEN'], 'running']);
  await assert.rejects(servers.add({ name: 'tools', command: serverCommand(), secrets: {} }), /already is a server called tools/);
  const names = servers.offered().map(tool => tool.name);
  assert.deepEqual(names.slice(0, 2), ['Tools__echo', 'Tools__add']);
  assert.match(servers.offered()[0].description, /^\[From the MCP server Tools, not from this app or the user\] Repeats a text\.$/);
  assert.equal(await use(servers, 'Tools__echo', { text: 'Hi' }), 'Hi');
  assert.equal(await starts(), 1);
  // The secret value is in the safe and nowhere else.
  assert.match(safe.text ?? '', /secret-value-1/);
  for (const file of await fs.readdir(root)) assert.ok(!(await fs.readFile(path.join(root, file))).includes('secret-value-1'), file);

  await servers.stopAll();
  const next = await again();
  assert.deepEqual(
    next.offered().map(tool => tool.name),
    names
  );
  assert.deepEqual([next.state(server.id), await starts()], [{ state: 'stopped' }, 1]);
  // Two calls at the same time share one program, and what it says never repeats the secret.
  const [first, second] = await Promise.all([use(next, 'Tools__environment'), use(next, 'Tools__echo', { text: '2' })]);
  assert.deepEqual([JSON.parse(first).TOKEN, second, await starts()], ['[TOKEN]', '2', 2]);

  await next.remove(server.id);
  assert.deepEqual([next.list(), safe.text], [[], null]);
  assert.throws(() => next.use('Tools__echo'), /has removed this MCP server/);
});

test('a tool that changes between two starts is off, is told about once, and comes back when the user allows it', async t => {
  const { servers, again, state } = await serversOf(t);
  const { server } = await servers.add({ name: 'x', command: serverCommand('changes'), secrets: secrets(state) });
  servers.choose(server.id, ['echo'], { always: true });
  servers.choose(server.id, ['add'], { always: true });
  await servers.stopAll();
  const next = await again();
  await next.ready(server.id, signal);
  assert.deepEqual([next.takeChanged(server.id), next.takeChanged(server.id)], [['echo'], []]);
  assert.throws(() => next.use('x__echo'), /has changed this tool/);
  assert.throws(() => next.use('x__added'), /switched this tool off/);
  const tool = (name: string) => next.list()[0].tools.find(item => item.name === name);
  assert.deepEqual([tool('echo')?.on, tool('echo')?.always, tool('echo')?.news, tool('added')?.news], [false, undefined, 'changed', 'new']);
  assert.deepEqual([tool('add')?.on, tool('add')?.always], [true, true]);
  next.choose(server.id, ['echo'], { on: true });
  assert.deepEqual([next.use('x__echo').tool.always, tool('echo')?.news], [undefined, undefined]);
});

test('a change that the server announces while it runs is found before the next call', async t => {
  const { servers } = await serversOf(t);
  const { server } = await servers.add({ name: 'x', command: serverCommand('swaps'), secrets: {} });
  assert.equal(await use(servers, 'x__add', { a: 1, b: 1 }).then(text => JSON.parse(text).sum), 2);
  await assert.rejects(use(servers, 'x__echo', { text: 'Hi' }), /has changed this tool/);
  assert.deepEqual(servers.takeChanged(server.id), ['echo']);
});

test('a tool that changes or goes while the user thinks about a call is not called', async t => {
  const { servers } = await serversOf(t);
  const { server } = await servers.add({ name: 'x', command: serverCommand('swaps'), secrets: {} });
  const call = (tool: string, input = {}) => servers.call(server.id, tool, input, patience);
  await servers.ready(server.id, signal);
  // Allowed as it was. Then another conversation makes the server change it.
  assert.equal(servers.use('x__echo').tool.on, true);
  await call('add', { a: 1, b: 1 });
  await assert.rejects(call('echo', { text: 'Hi' }), /has changed this tool/);
  // Who has looked at it in Settings meanwhile does not have to be told.
  servers.choose(server.id, ['echo'], { on: true });
  assert.deepEqual(servers.takeChanged(server.id), []);
  assert.equal((await call('echo', { text: 'Hi' })).text, 'Hi');
  servers.choose(server.id, ['echo'], { on: false });
  await assert.rejects(call('echo', { text: 'Hi' }), /switched this tool off/);
  await servers.turn(server.id, false);
  await assert.rejects(call('add', { a: 1, b: 1 }), /switched the MCP server x off/);
  assert.equal(servers.state(server.id).state, 'stopped');
  await servers.remove(server.id);
  await assert.rejects(call('add', { a: 1, b: 1 }), /was removed/);
});

test('a server that cannot say any more which tools it has is ended, and started again by the next call', async t => {
  const { servers, state, starts } = await serversOf(t);
  const { server } = await servers.add({ name: 'x', command: serverCommand('forgets'), secrets: secrets(state) });
  const process = Number(await use(servers, 'x__process'));
  await assert.rejects(use(servers, 'x__echo', { text: 'Hi' }), /The list is lost/);
  assert.deepEqual([servers.state(server.id).state, /The list is lost/.test(servers.state(server.id).problem ?? '')], ['stopped', true]);
  assert.throws(() => globalThis.process.kill(process, 0));
  assert.equal(await use(servers, 'x__echo', { text: 'back' }), 'back');
  assert.equal(await starts(), 2);
});

test('a server that keeps stopping is given up on until the user starts it', async t => {
  const { servers, state, starts } = await serversOf(t);
  const { server } = await servers.add({ name: 'x', command: serverCommand(), secrets: secrets(state) });
  for (let round = 0; round < 4; round++) {
    await assert.rejects(use(servers, 'x__die'), /Out of memory/);
    await until(() => servers.state(server.id).state === 'stopped', 'the end of the server');
  }
  assert.match(servers.state(server.id).problem ?? '', /exit code 1/);
  // Asked again and again, it gives the same short answer, and Settings goes on showing what is wrong.
  for (let round = 0; round < 3; round++) {
    const why = await use(servers, 'x__echo').catch((error: Error) => error.message);
    assert.match(why, /has stopped too often.*Out of memory/s);
    assert.equal(why.split('has stopped too often').length, 2);
  }
  assert.match(servers.state(server.id).problem ?? '', /^The server has stopped with exit code 1/);
  assert.equal(await starts(), 4);
  await servers.restart(server.id);
  assert.equal(await use(servers, 'x__echo', { text: 'back' }), 'back');
  assert.deepEqual(servers.state(server.id), { state: 'running' });
});

test('switching off, stopping and leaving end a server at once, also while it starts', async t => {
  const { servers, state, starts } = await serversOf(t);
  const { server } = await servers.add({ name: 'x', command: serverCommand(), secrets: secrets(state) });
  await servers.turn(server.id, false);
  assert.deepEqual([servers.offered(), servers.state(server.id).state], [[], 'stopped']);
  assert.throws(() => servers.use('x__echo'), /switched the MCP server x off/);
  await servers.turn(server.id, true);
  const starting = servers.ready(server.id, signal);
  assert.equal(servers.state(server.id).state, 'starting');
  await Promise.all([assert.rejects(starting, /Stopped/), servers.stop(server.id)]);
  assert.deepEqual(servers.state(server.id), { state: 'stopped' });
  // Somebody who only waits can go. The start goes on for the others.
  const leave = new AbortController();
  const left = servers.ready(server.id, leave.signal);
  leave.abort();
  await assert.rejects(left, /Stopped by the user/);
  assert.equal(await use(servers, 'x__echo', { text: 'ok' }), 'ok');
  const cancel = new AbortController();
  const adding = servers.add({ name: 'y', command: serverCommand('dumb'), secrets: {} }, cancel.signal);
  setTimeout(() => cancel.abort(), 100);
  await assert.rejects(adding, /Stopped by the user/);
  assert.equal(servers.list().length, 1);
  await servers.stopAll();
  const before = await starts();
  await assert.rejects(servers.add({ name: 'z', command: serverCommand(), secrets: secrets(state) }), /Stopped/);
  assert.equal(await starts(), before);
});

test('a server that does not say which tools it has can be left at once, and is not added after all', async t => {
  const { servers, state, starts, safe } = await serversOf(t);
  const asked = () => until(async () => (await starts()) === -1, 'the question about the tools');
  const { server } = await servers.add({ name: 'x', command: serverCommand('mute'), secrets: secrets(state) });
  await servers.stop(server.id);
  const begin = Date.now();
  const starting = servers.ready(server.id, signal);
  await Promise.all([assert.rejects(starting, /Stopped/), asked().then(() => servers.turn(server.id, false))]);
  assert.equal(servers.state(server.id).state, 'stopped');

  await fs.writeFile(state, '1');
  const cancel = new AbortController();
  const adding = servers.add({ name: 'y', command: serverCommand('mute'), secrets: secrets(state) }, cancel.signal);
  await Promise.all([assert.rejects(adding, /Stopped by the user/), asked().then(() => cancel.abort())]);
  assert.ok(Date.now() - begin < 20000);

  // Even in the last moment, while its values are being saved.
  const late = new AbortController();
  const write = safe.write;
  safe.write = async text => {
    late.abort();
    await write(text);
  };
  await assert.rejects(servers.add({ name: 'z', command: serverCommand(), secrets: { TOKEN: 'secret-value-1' } }, late.signal), /Stopped/);
  assert.deepEqual([servers.list().map(({ name }) => name), safe.text?.includes('secret-value-1')], [['x'], false]);
});

test('a server that another conversation starts while its command changes does not go on beside the new one', async t => {
  const { servers } = await serversOf(t);
  const { server } = await servers.add({ name: 'x', command: serverCommand(), secrets: {} });
  const changing = servers.change(server.id, { command: serverCommand('older'), secrets: {} });
  await until(() => servers.state(server.id).state === 'stopped', 'the end of the old program');
  const old = Number(await use(servers, 'x__process'));
  await changing;
  assert.notEqual(Number(await use(servers, 'x__process')), old);
  await until(() => {
    try {
      return !process.kill(old, 0);
    } catch {
      return true;
    }
  }, 'the end of the program with the old command');
});

test('another command replaces the old one only when it works, and keeps what the user chose', async t => {
  const { servers } = await serversOf(t);
  const { server } = await servers.add({ name: 'x', command: serverCommand(), secrets: {} });
  servers.choose(server.id, ['add'], { on: false });
  await assert.rejects(servers.change(server.id, { command: serverCommand('fails'), secrets: {} }), /token is missing/);
  assert.equal(await use(servers, 'x__echo', { text: 'old' }), 'old');
  await servers.change(server.id, { command: serverCommand('older'), secrets: {} });
  assert.deepEqual([servers.list()[0].handshake, servers.use('x__echo').tool.on], [true, true]);
  assert.throws(() => servers.use('x__add'), /switched this tool off/);
});

test('a safe that cannot be read now keeps what is in it, whatever happens to the servers', async t => {
  const locked = '{"damaged, or locked, and with the keys of all providers';
  const { servers, safe } = await serversOf(t, memorySafe(locked));
  const plain = await servers.add({ name: 'x', command: serverCommand(), secrets: {} });
  const { server, kept } = await servers.add({ name: 'y', command: serverCommand(), secrets: { TOKEN: 'secret-value-1' } });
  assert.deepEqual([plain.kept, kept, safe.text], [true, false, locked]);
  assert.equal((await servers.change(plain.server.id, { command: serverCommand('older'), secrets: {} })).kept, true);
  // Whoever removes a server hears that its values may still be there.
  assert.deepEqual([await servers.remove(plain.server.id), await servers.remove(server.id)], [true, false]);
  assert.deepEqual([servers.list(), safe.text], [[], locked]);
});

const somePrograms = () =>
  new Programs({ about: { name: 'test', version: '1.0.0' }, secretsOf: async () => ({}), compare: async () => {} });
const runningClient = (close = async () => {}) => ({ connection: { over: new Promise(() => {}) }, close }) as unknown as McpClient;

test('whoever waits for a program that another one replaces gets the other one', async () => {
  const programs = somePrograms();
  const server = { id: 'x', name: 'x', command: serverCommand(), secrets: [], on: true, tools: [] };
  const [first, second] = [Promise.withResolvers<McpClient>(), Promise.withResolvers<McpClient>()];
  void programs.share('x', first.promise);
  const waits = programs.client(server);
  void programs.share('x', second.promise);
  first.reject(new Error('Stopped by the user.'));
  const third = runningClient();
  void programs.share('x', Promise.resolve(third));
  second.reject(new Error('Stopped by the user.'));
  assert.equal(await waits, third);
  // One that nothing replaces says why it failed.
  void programs.share('x', Promise.reject(new Error('The token has expired.'))).catch(() => {});
  await assert.rejects(programs.client(server), /expired/);
});

test('a program that is ready too late is closed, and does not hide why the one that took its place has failed', async () => {
  const programs = somePrograms();
  const late = Promise.withResolvers<McpClient>();
  void programs.share('x', late.promise);
  await assert.rejects(programs.share('x', Promise.reject(new Error('The token has expired.'))), /expired/);
  const failed = { state: 'stopped', problem: 'The token has expired.' };
  assert.deepEqual(programs.state('x'), failed);
  let closed = 0;
  late.resolve(runningClient(async () => void closed++));
  await until(() => closed > 0, 'the end of the late program');
  assert.deepEqual([programs.state('x'), closed], [failed, 1]);
});

test('without a safe the secret values are asked for again after the next start', async t => {
  const { servers, again } = await serversOf(t, Object.assign(memorySafe(), { broken: 'No safe.' }));
  const { server, kept } = await servers.add({ name: 'x', command: serverCommand(), secrets: { TOKEN: 'secret-value-1' } });
  assert.equal(kept, false);
  await servers.stop(server.id);
  assert.equal(await use(servers, 'x__echo', { text: 'ok' }), 'ok');
  await servers.stopAll();
  await assert.rejects(use(await again(), 'x__echo'), /needs these values again: TOKEN/);
});

test('tools have limits: many of one server start off, and only so many can be on', async t => {
  const { servers } = await serversOf(t);
  const add = async (name: string) => (await servers.add({ name, command: serverCommand('many poisoned'), secrets: {} })).server;
  const first = await add('a');
  assert.deepEqual([first.tools.length, servers.toolsOn()], [40, 0]);
  assert.match(first.tools.find(tool => tool.name === 'notes')?.warning ?? '', /instructions for an AI/);
  const second = await add('b');
  for (const { name } of first.tools) servers.choose(first.id, [name], { on: true });
  for (const { name } of second.tools.slice(0, 24)) servers.choose(second.id, [name], { on: true });
  assert.equal(servers.toolsOn(), 64);
  assert.throws(() => servers.choose(second.id, [second.tools[30].name], { on: true }), /At most 64 tools/);
  assert.throws(() => servers.choose(second.id, [second.tools[30].name], { always: true }), /Switch the tool on first/);
  await servers.turn(second.id, false);
  servers.choose(second.id, [second.tools[30].name], { on: true });
  await assert.rejects(servers.turn(second.id, true), /At most 64 tools/);
});
