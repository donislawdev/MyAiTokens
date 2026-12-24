// Models on this computer, asked over a real connection: a small server plays Ollama or LM Studio. The answers themselves are checked with
// those of the other providers (providers.test.ts).
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { RequestProgress } from '../src/agent/progress.ts';
import { askHere } from '../src/providers/local/request.ts';
import { lmstudio } from '../src/providers/lmstudio/index.ts';
import { ollama } from '../src/providers/ollama/index.ts';
import { createApp } from '../src/server/app.ts';
import { listenAnywhere } from '../src/server/port.ts';
import type { Progress } from '../src/types.ts';
import { beforeCleanup, dataOf, fixture } from './support/app.ts';
import { fuzz } from './support/random.ts';
import { allSamples, finished } from './support/local-samples.ts';

type Reply = (path: string, body: any, response: ServerResponse) => object | void;
// A program on this computer that remembers what it was asked. `reply` returns what it answers with, or writes it itself.
async function program(t: TestContext, reply: Reply) {
  const asked: { path: string; body: any; headers: IncomingMessage['headers'] }[] = [];
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', chunk => (text += chunk));
    request.on('end', () => {
      const path = request.url ?? '';
      const body = text ? JSON.parse(text) : undefined;
      asked.push({ path, body, headers: request.headers });
      const answer = reply(path, body, response);
      if (answer) response.end(JSON.stringify(answer));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { asked, port: (server.address() as AddressInfo).port };
}
const access = (port: number, room = 32768) => ({ key: '', workspace: '', local: { port, room } });
const hello = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Hello' }] }];
const about = (more = {}) => ({ capabilities: ['completion', 'tools'], model_info: {}, ...more });
const sayHi = (response: ServerResponse) => {
  for (const piece of [{ message: { role: 'assistant', content: 'Hi.' }, done: false }, finished(3)])
    response.write(`${JSON.stringify(piece)}\n`);
  response.end();
};

test('Ollama lists the models that can answer on this computer, with what they can do and how much they read', async t => {
  const models: Record<string, object> = {
    'big:latest': about({
      capabilities: ['completion', 'tools', 'vision', 'thinking'],
      thinking: { values: ['low', 'medium', 'high'], default: 'medium' },
      model_info: { 'general.architecture': 'gptoss', 'gptoss.context_length': 131072 }
    }),
    'small:1b': about({ capabilities: ['completion'], model_info: { 'general.architecture': 'llama', 'llama.context_length': 8192 } }),
    'switch:4b': about({ capabilities: ['completion', 'tools', 'thinking'], thinking: { values: [false, true], default: true } }),
    'embed:v1': about({ capabilities: ['embedding'] }),
    'hidden:cloud': about({ remote_host: 'https://ollama.example' })
  };
  const { port } = await program(t, (path, body, response) => {
    if (path === '/api/version') return { version: '0.40.25' };
    if (path === '/api/tags') {
      return {
        models: [...Object.keys(models), 'damaged:1b'].map(name => ({ name })).concat([{ name: 'far:cloud', remote_model: 'far' } as any])
      };
    }
    if (models[body.model]) return models[body.model];
    response.writeHead(500);
    return { error: 'the file of the model is damaged' };
  });
  const found = await ollama.connect().models(access(port));
  assert.deepEqual(
    found.map(({ id, name, tools, images, maxInput, maxOutput, thinking }) => [
      id,
      name,
      tools,
      images,
      maxInput,
      maxOutput,
      thinking.levels
    ]),
    [
      ['big:latest', 'big', undefined, true, 24576, 8192, ['auto', 'low', 'medium', 'high']],
      ['small:1b', 'small:1b', false, false, 6144, 2048, ['auto']],
      ['switch:4b', 'switch:4b', undefined, false, 24576, 8192, ['auto', 'off']],
      ['damaged:1b', 'damaged:1b', undefined, undefined, 24576, 8192, ['auto']]
    ]
  );
});

test('Ollama gets the whole conversation, the room for it, and the order not to cut anything off', async t => {
  const { port, asked } = await program(t, (path, _body, response) => (path === '/api/show' ? about() : sayHi(response)));
  const handlers: string[] = [];
  const result = await ollama.connect().message(
    {
      model: 'qwen3:8b',
      maxTokens: 4000,
      system: 'Be brief.',
      thinking: 'off',
      tools: [{ name: 'read_file', description: 'Reads a file', input_schema: { type: 'object', properties: {} } }],
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'What is in it?' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'cGljdHVyZQ==' } }
          ]
        },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'I have to look.' },
            { type: 'tool_use', id: 'call-1', name: 'read_file', input: { path: 'a.txt' } }
          ]
        },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Go on.' },
            { type: 'tool_result', tool_use_id: 'call-1', content: 'No such file', is_error: true }
          ]
        }
      ]
    },
    access(port, 16384),
    { text: part => handlers.push(part) }
  );
  assert.deepEqual([result.content, result.stop_reason, handlers], [[{ type: 'text', text: 'Hi.' }], 'end_turn', ['Hi.']]);
  const { path, body, headers } = asked.at(-1)!;
  assert.equal(path, '/api/chat');
  assert.deepEqual(
    [body.truncate, body.shift, body.options, body.think, body.stream],
    [false, false, { num_ctx: 16384, num_predict: 4000 }, false, true]
  );
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'What is in it?', images: ['cGljdHVyZQ=='] },
    {
      role: 'assistant',
      content: '',
      thinking: 'I have to look.',
      tool_calls: [{ id: 'call-1', function: { name: 'read_file', arguments: { path: 'a.txt' } } }]
    },
    { role: 'tool', tool_call_id: 'call-1', tool_name: 'read_file', content: '[The tool reported an error]\nNo such file' },
    { role: 'user', content: 'Go on.' }
  ]);
  assert.equal(body.tools[0].function.name, 'read_file');
  assert.ok(!('authorization' in headers));
});

test('a model that Ollama would run on its own servers gets nothing, also when its name was a local one before', async t => {
  const { port, asked } = await program(t, () => about({ remote_host: 'https://ollama.example' }));
  await assert.rejects(
    ollama.connect().message({ model: 'qwen3:8b', maxTokens: 100, messages: hello }, access(port), {}),
    /nothing was sent/
  );
  assert.deepEqual(
    asked.map(({ path }) => path),
    ['/api/show']
  );
});

test('an answer of Ollama that ran out of room is not taken for one that reached its limit', async t => {
  const reasons: (string | null)[] = [];
  for (const end of [
    finished(4096, { done_reason: 'length' }),
    finished(700, { done_reason: 'length' }),
    finished(700, { done_reason: 'something new' })
  ]) {
    const { port } = await program(t, (path, _body, response) => {
      if (path === '/api/show') return about();
      response.end(`${JSON.stringify(end)}\n`);
    });
    reasons.push((await ollama.connect().message({ model: 'a', maxTokens: 4096, messages: hello }, access(port), {})).stop_reason);
  }
  assert.deepEqual(reasons, ['max_tokens', 'context_full', null]);
});

test('an Ollama that is too old says so, and any other version is accepted', async t => {
  let version: unknown;
  const { port } = await program(t, path => (path === '/api/version' ? { version } : { models: [] }));
  const list = () => ollama.connect().models(access(port));
  for (version of ['0.12.6', '0.9', '0.12.11-rc1']) await assert.rejects(list(), /too old for this app/, String(version));
  for (version of ['0.13.0', '0.40.25', '1.0', '0.0.0', '', 5, null, 'nightly']) assert.deepEqual(await list(), [], String(version));
});

test('LM Studio loads a model with the room from Settings, and is not sent more than fits', async t => {
  let loaded: object[] = [];
  const events = allSamples.lmstudio.answer.events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
  const { port, asked } = await program(t, (path, _body, response) => {
    if (path === '/api/v1/models/load') return { status: 'loaded' };
    if (path === '/v1/responses') return void response.end(events);
    return {
      models: [
        {
          type: 'llm',
          key: 'google/gemma-4',
          display_name: 'Gemma 4',
          max_context_length: 131072,
          loaded_instances: loaded,
          capabilities: { vision: true, reasoning: { allowed_options: ['off', 'low', 'high'], default: 'low' } }
        },
        { type: 'embedding', key: 'embed' }
      ]
    };
  });
  const client = lmstudio.connect();
  const [model, ...others] = await client.models(access(port));
  assert.deepEqual([model.id, model.name, model.images, model.maxInput, others.length], ['google/gemma-4', 'Gemma 4', true, 24576, 0]);
  const send = (text = 'Hello') =>
    client.message(
      { model: 'google/gemma-4', maxTokens: 4096, messages: [{ role: 'user', content: [{ type: 'text', text }] }] },
      access(port),
      {}
    );
  const since = async (work: () => Promise<unknown>) => {
    const before = asked.length;
    await work();
    return asked.slice(before).map(({ path, body }) => (path.endsWith('/load') ? [path, body] : path));
  };
  assert.deepEqual(await since(send), [
    '/api/v1/models',
    ['/api/v1/models/load', { model: 'google/gemma-4', context_length: 32768 }],
    '/v1/responses'
  ]);
  loaded = [{ id: 'google/gemma-4', config: { context_length: 65536 } }];
  assert.deepEqual(await since(send), ['/api/v1/models', '/v1/responses']);
  assert.deepEqual(await since(() => assert.rejects(send('x'.repeat(100000)), { kind: 'too-long' })), ['/api/v1/models']);
  loaded = [{ id: 'google/gemma-4', config: { context_length: 4096 } }];
  assert.deepEqual(await since(() => assert.rejects(send(), /room for 4,096 tokens.+Eject the model/)), ['/api/v1/models']);
  await assert.rejects(client.message({ model: 'gone', maxTokens: 10, messages: hello }, access(port), {}), /no model called gone/);
});

test('a program that does not run, or another one on its port, is told apart from a missing internet connection', async t => {
  const page = await program(t, (_path, _body, response) => void response.end('<html>'));
  let status = 404;
  const other = await program(t, (_path, _body, response) => {
    response.writeHead(status);
    return { error: 'no such page' };
  });
  // Nothing listens on a port that was just given back.
  const closed = createServer().listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const { port } = closed.address() as AddressInfo;
  closed.close();
  await once(closed, 'close');
  for (const provider of [ollama, lmstudio]) {
    const { company } = provider;
    const list = (at: number) => provider.connect().models(access(at));
    await assert.rejects(list(port), {
      kind: 'network',
      message: new RegExp(`Could not reach ${company}.+Start ${company} on this computer`)
    });
    await assert.rejects(list(page.port), { kind: 'network', message: /could not be read.+another port/ });
    for (status of [400, 403, 404, 405]) {
      await assert.rejects(list(other.port), ({ message }: Error) => {
        // What it said is not passed off as the words of the program that was asked for.
        assert.match(message, new RegExp(`on port ${other.port} is not ${company}`));
        assert.doesNotMatch(message, /no such page/);
        return true;
      });
    }
  }
  status = 401;
  await assert.rejects(ollama.connect().models(access(other.port)), /is not Ollama/);
  await assert.rejects(lmstudio.connect().models(access(other.port)), /set to ask for an API token/);
  status = 200;
  await assert.rejects(ollama.connect().models(access(other.port)), /is not Ollama/);
});

test('nothing outside this computer is asked, and a redirect is not followed', async t => {
  await assert.rejects(askHere('http://192.0.2.1:11434/api/tags', {}), /Only a program on this computer/);
  await assert.rejects(askHere('http://localhost.example/api/tags', {}), /Only a program on this computer/);
  const { port, asked } = await program(t, (_path, _body, response) => {
    response.writeHead(302, { location: 'http://192.0.2.1/' });
    return {};
  });
  await assert.rejects(askHere(`http://127.0.0.1:${port}/api/tags`, {}), /status 302/);
  assert.equal(asked.length, 1);
});

test('whatever a program on this computer answers, the list of models is a list or an error', async t => {
  let answer: unknown;
  const { port } = await program(
    t,
    (_path, _body, response) => void response.end(typeof answer === 'string' ? answer : JSON.stringify(answer))
  );
  await fuzz(async random => {
    const odd = () => random.pick([null, 5, '', 'text', [], {}, [null, 5], true, { context_length: 'much' }, ['completion', 7], -1]) as any;
    answer = random.pick([
      '<html>',
      '',
      {
        version: odd(),
        models: random.pick([
          odd(),
          [
            odd(),
            { name: odd(), key: odd(), type: 'llm', capabilities: odd(), max_context_length: odd() },
            { name: 'a', key: 'a', type: 'llm', capabilities: odd() }
          ]
        ]),
        capabilities: odd(),
        thinking: random.pick([odd(), { values: odd(), default: odd() }]),
        model_info: odd()
      }
    ]);
    for (const provider of [ollama, lmstudio]) {
      const found = await provider
        .connect()
        .models(access(port))
        .catch((error: Error) => error);
      if (!Array.isArray(found)) {
        assert.equal(found.name, 'ProviderError', `${found.stack}`);
        continue;
      }
      for (const { id, maxInput, thinking } of found)
        assert.ok(id && maxInput! > 0 && thinking.levels.includes('auto'), JSON.stringify(answer));
    }
  }, 60);
});

// The app itself, with an Ollama that is a real server.
async function appWith(t: TestContext, reply: Reply) {
  const root = await fixture(t);
  const there = await program(t, reply);
  const open = async () => {
    const app = createApp({ dataDir: dataOf(root), environment: {} });
    const base = `http://127.0.0.1:${await listenAnywhere(app.server)}`;
    const bootstrap = await fetch(`${base}/api/bootstrap`);
    const cookie = (bootstrap.headers.get('set-cookie') ?? '').split(';')[0];
    const { csrf } = (await bootstrap.json()) as any;
    const call = async (path: string, body?: object, method = body ? 'POST' : 'GET'): Promise<any> => {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
        body: body && JSON.stringify(body)
      });
      const text = await response.text();
      return text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text;
    };
    let open = true;
    const close = async () => {
      if (!open) return;
      open = false;
      await app.stop();
      app.server.closeAllConnections();
      await new Promise(resolve => app.server.close(resolve));
      app.store.close();
    };
    // Also when the test ends early.
    beforeCleanup(root, close);
    return { app, call, close };
  };
  return { root, there, open };
}
const summaryOf = (state: any) => state.providers.find(({ id }: any) => id === 'ollama');

test('a connected program is there after the next start, its messages cost nothing, and the budget does not stop them', async t => {
  const {
    root,
    there: { port, asked },
    open
  } = await appWith(t, (path, body, response) => {
    if (path === '/api/version') return { version: '0.40.25' };
    if (path === '/api/tags') return { models: [{ name: 'chat:1b' }, { name: 'tools:8b' }] };
    if (path === '/api/show') return about({ capabilities: body.model === 'chat:1b' ? ['completion'] : ['completion', 'tools'] });
    sayHi(response);
  });
  const first = await open();
  // Nobody asked for it, so nothing is looked for on this computer.
  assert.deepEqual([asked.length, summaryOf(await first.call('/api/state')).configured], [0, false]);
  assert.match((await first.call('/api/connection', { provider: 'ollama', port: 0 })).error, /port from 1 to 65535/);
  const { models } = await first.call('/api/connection', { provider: 'ollama', port });
  assert.equal(models.length, 2);
  const state = await first.call('/api/state');
  // The model that can also work on a project is the one to start with.
  assert.deepEqual(
    [state.settings.model, state.settings.localPorts, summaryOf(state).local.answers],
    ['ollama:tools:8b', { ollama: port }, true]
  );
  await first.call('/api/settings', { budget: 0.01, externalSpend: 5 });
  const chat = await first.call('/api/sessions', { mode: 'chat' });
  const events: string = await first.call(`/api/sessions/${chat.id}/run`, { text: 'Hello' });
  assert.match(events, /event: message[^]+Hi\./);
  const [row] = await first.call('/api/usage');
  assert.deepEqual([row.model, row.cost, row.tokens.output_tokens], ['ollama:tools:8b', 0, 3]);
  await first.close();

  const second = await open();
  await second.app.loadModels();
  const again = await second.call('/api/state');
  assert.deepEqual([summaryOf(again).configured, again.models.length], [true, 2]);
  // Less room is known to the models at once.
  await second.call('/api/settings', { localRoom: 8192 });
  assert.equal((await second.call('/api/state')).models[0].maxInput, 6144);
  // A model without tools can chat, but not work on a project.
  const code = await second.call('/api/sessions', { mode: 'code', repo: root });
  await second.call(`/api/sessions/${code.id}`, { model: 'ollama:chat:1b' }, 'PATCH');
  assert.match((await second.call(`/api/sessions/${code.id}/run`, { text: 'Hello' })).error, /cannot use tools/);
  await second.call('/api/disconnect', { provider: 'ollama' });
  const after = await second.call('/api/state');
  assert.deepEqual([after.settings.localPorts, summaryOf(after).configured, after.models], [{}, false, []]);
  assert.match((await second.call(`/api/sessions/${chat.id}/run`, { text: 'Hello' })).error, /Connect Ollama in Settings first/);
});

test('an answer that breaks off is told without a word about a bill, and leaves no amount to compare with one', async t => {
  const { there, open } = await appWith(t, (path, _body, response) => {
    if (path === '/api/version') return { version: '0.40.25' };
    if (path === '/api/tags') return { models: [{ name: 'a:1b' }] };
    if (path === '/api/show') return about();
    response.write(`${JSON.stringify({ message: { role: 'assistant', content: 'The first words' }, done: false })}\n`);
    setTimeout(() => response.destroy(), 50);
  });
  const { call } = await open();
  await call('/api/connection', { provider: 'ollama', port: there.port });
  const chat = await call('/api/sessions', { mode: 'chat' });
  const events: string = await call(`/api/sessions/${chat.id}/run`, { text: 'Hello' });
  assert.match(events, /The first words[^]+A model on this computer costs nothing/);
  assert.doesNotMatch(events, /billed/);
  const [row] = await call('/api/usage');
  assert.deepEqual([row.cost, row.estimated], [0, 0]);
});

test('a program that says nothing but the words of the answer is not taken for a lost connection', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const quiet: number[] = [];
  const progress = new RequestProgress(
    (type, data) => {
      if (type === 'progress') quiet.push((data as Progress).quietMs);
    },
    { round: 1, inputTokens: 10, price: { input: 0, output: 0 }, assistant: 'Ollama' }
  );
  const { text } = progress.handlers();
  t.mock.timers.tick(40000);
  text?.('Still writing.');
  t.mock.timers.tick(10000);
  progress.stop();
  assert.deepEqual([Math.max(...quiet), quiet.at(-1)], [40000, 10000]);
});

test('a saved port that no program can have is left out, and the app starts', async t => {
  const { root, there, open } = await appWith(t, () => ({ version: '0.40.25', models: [] }));
  const first = await open();
  await first.call('/api/connection', { provider: 'ollama', port: there.port });
  await first.close();
  const file = path.join(dataOf(root), 'my-ai-tokens.sqlite');
  for (const saved of [
    'null',
    '5',
    '"text"',
    '[]',
    '{"ollama":0}',
    '{"ollama":"80"}',
    '{"ollama":70000}',
    '{"ollama":{"port":1}}',
    '{"__proto__":1}'
  ]) {
    const db = new DatabaseSync(file);
    db.exec(`UPDATE settings SET data=json_set(data, '$.localPorts', json('${saved}'))`);
    db.close();
    const next = await open();
    await next.app.loadModels();
    assert.equal(summaryOf(await next.call('/api/state')).configured, false, saved);
    await next.close();
  }
});

test('a program that was closed is noticed before the message is taken, and at the start it is no error', async t => {
  let running = true;
  const { there, open } = await appWith(t, (path, _body, response) => {
    if (!running) return void response.destroy();
    if (path === '/api/version') return { version: '0.40.25' };
    if (path === '/api/tags') return { models: [{ name: 'a:1b' }] };
    return about();
  });
  const { app, call } = await open();
  await call('/api/connection', { provider: 'ollama', port: there.port });
  const chat = await call('/api/sessions', { mode: 'chat' });
  running = false;
  assert.match((await call(`/api/sessions/${chat.id}/run`, { text: 'Hello' })).error, /Could not reach Ollama.+Start Ollama/);
  assert.deepEqual((await call(`/api/sessions/${chat.id}`)).messages, []);
  await app.loadModels();
  assert.equal(summaryOf(await call('/api/state')).local.answers, false);
});
