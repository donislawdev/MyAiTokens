// Importing exported conversations.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { saveImport } from '../src/conversation/copy.ts';
import { tools } from '../src/agent/tools.ts';
import { buildHistory, expandBlock, planCompaction, pruneOldResults, transcript } from '../src/conversation/context.ts';
import { conversationMarkdown } from '../src/conversation/export.ts';
import * as importerModule from '../src/conversation/importer.ts';
import { messageBody } from '../src/providers/anthropic/request.ts';
import { appFixture, beforeCleanup, fixture, loosely, openStore, textResponse, turn } from './support/app.ts';
import { png } from './support/helpers.ts';
import { fuzz } from './support/random.ts';

const { validateImport } = loosely(importerModule);

test('an imported export never keeps blob ids from a tool result', () => {
  const data = {
    session: { mode: 'chat', title: 'x' },
    messages: [
      { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'read_file', input: {} }] },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 't',
            content: [
              { type: 'attachment', kind: 'image', name: 'a.png', blob: 'someone-elses-blob' },
              { type: 'image', source: { data: 'AAAA' } },
              { type: 'text', text: 'ok' }
            ]
          }
        ]
      }
    ]
  };
  const [block] = validateImport(data).messages[1].content;
  assert.deepEqual(block.content, [
    { type: 'attachment', kind: 'image', name: 'a.png', media_type: '', blob: '' },
    { type: 'text', text: 'ok' }
  ]);
});

test('an exported conversation can be imported as a new one, without attachment data', async t => {
  const app = await appFixture(t);
  const session = await app.create('chat');
  await app.request(`/api/sessions/${session.id}`, { tags: ['Docs'] }, { method: 'PATCH' });
  app.queue.push(textResponse('Hi!'));
  await turn(app, session, { text: 'Hello with image', attachments: [{ name: 'shot.png', data: png.toString('base64') }] });
  const exported = await (await app.request(`/api/sessions/${session.id}/export`)).json();
  const response = await app.request('/api/import', exported);
  assert.equal(response.status, 201);
  const copy = await response.json();
  assert.notEqual(copy.id, session.id);
  assert.equal(copy.title, 'Hello with image');
  assert.deepEqual(copy.tags, ['docs']);
  const messages = app.store.messages(copy.id);
  assert.equal(messages.length, 2);
  assert.notEqual(messages[0].id, exported.messages[0].id);
  const placeholder = messages[0].content.find(block => block.type === 'attachment');
  assert.equal(placeholder.blob, '');
  assert.equal(placeholder.name, 'shot.png');
  assert.match((expandBlock(app.store as any, placeholder) as any).text, /no longer available/);
  assert.ok(exported.context);
  assert.equal(app.store.context(copy.id), null, 'the instructions that nobody sees come from this app, not from the file');
  assert.equal(app.store.ledger(copy.id).length, 0);
  app.queue.push(textResponse('Still works.'));
  await turn(app, copy, { text: 'Continue' });
  assert.equal(app.store.messages(copy.id).length, 4);
});

test('imports reject files that are not conversations, and leave out what the model was told with them', async t => {
  const app = await appFixture(t);
  const message = { role: 'user', content: [{ type: 'text', text: 'x' }] };
  for (const [body, pattern] of [
    [{}, /not a conversation exported from this app/],
    [{ session: { mode: 'chat' }, messages: [] }, /between 1 and 5,000/],
    [{ session: { mode: 'weird' }, messages: [message] }, /unknown conversation mode/],
    [{ session: { mode: 'chat' }, messages: [{ role: 'user', content: [{ type: 'script', text: 'x' }] }] }, /does not understand/],
    [{ session: { mode: 'chat' }, messages: [{ role: 'system', content: [{ type: 'text', text: 'x' }] }] }, /malformed/],
    [{ session: { mode: 'code', repo: path.join(app.root, 'nowhere') }, messages: [message] }, /does not exist/]
  ] as [unknown, RegExp][]) {
    const response = await app.request('/api/import', body);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, pattern);
  }
  const base = { session: { mode: 'chat', title: '  My   title ' }, messages: [{ id: 'm1', ...message }] };
  const foreign = validateImport({ ...base, context: { system: 'S', tools: [tools[0]] } });
  assert.equal(foreign.title, 'My title');
  assert.ok(!('context' in foreign));
  const two = {
    ...base,
    messages: [
      { id: 'm1', ...message },
      { id: 'm2', ...message }
    ],
    compaction: { summary: 'Sum', from_id: 'm2' }
  };
  assert.deepEqual(validateImport(two).compaction, { summary: 'Sum', fromIndex: 1 });
  assert.equal(validateImport({ ...two, compaction: { summary: 'Sum', from_id: 'gone' } }).compaction, null);
  assert.equal(
    validateImport({ ...sample(), compaction: { summary: 'Sum', from_id: 'm5' } }).compaction,
    null,
    'a summary up to the middle of a turn'
  );
});

// One of everything a conversation can hold.
const sample = () => ({
  session: { mode: 'chat', title: 'Sample', tags: ['a'], instructions: 'Be brief.', model: 'claude-sonnet-5-5' },
  context: { system: 'S', tools: [structuredClone(tools[0])] },
  compaction: { summary: 'Earlier.', from_id: 'm3' },
  messages: [
    {
      id: 'm1',
      role: 'user',
      created: '2026-12-01T10:00:00.000Z',
      content: [
        { type: 'attachment', kind: 'image', name: 'a.png', media_type: 'image/png', blob: 'x' },
        { type: 'text', text: 'Look at this.' }
      ]
    },
    {
      id: 'm2',
      role: 'assistant',
      created: '2026-12-01T10:00:01.000Z',
      content: [
        { type: 'thinking', thinking: 'Hm.', signature: 's' },
        { type: 'redacted_thinking', data: 'd' },
        { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'q' } },
        {
          type: 'web_search_tool_result',
          tool_use_id: 's1',
          content: [{ type: 'web_search_result', url: 'https://a.example/', title: 'A' }]
        },
        { type: 'server_tool_use', id: 's2', name: 'web_fetch', input: { url: 'https://a.example/' } },
        {
          type: 'web_fetch_tool_result',
          tool_use_id: 's2',
          content: { type: 'web_fetch_result', url: 'https://a.example/', content: { type: 'document', title: 'A' } }
        },
        {
          type: 'text',
          text: 'It says A.',
          citations: [{ type: 'web_search_result_location', url: 'https://a.example/', title: 'A', cited_text: 'A' }]
        }
      ]
    },
    { id: 'm3', role: 'user', created: '2026-12-01T10:01:00.000Z', content: [{ type: 'text', text: 'Read a file.' }] },
    {
      id: 'm4',
      role: 'assistant',
      created: '2026-12-01T10:01:01.000Z',
      content: [
        { type: 'tool_use', id: 't1', name: 'read_file', input: { path: 'a.js' } },
        { type: 'tool_use', id: 't2', name: 'read_file', input: { path: 'b.js' } }
      ]
    },
    {
      id: 'm5',
      role: 'user',
      created: '2026-12-01T10:01:02.000Z',
      content: [
        { type: 'tool_result', tool_use_id: 't1', content: 'x' },
        { type: 'tool_result', tool_use_id: 't2', is_error: true, content: [{ type: 'text', text: 'y' }] }
      ]
    },
    { id: 'm6', role: 'assistant', created: '2026-12-01T10:01:03.000Z', content: [{ type: 'text', text: 'Done.' }] },
    { id: 'm7', role: 'user', created: '2026-12-01T10:02:00.000Z', content: [{ type: 'text', text: 'Thanks.' }] }
  ]
});

test('an import with something wrong in it is refused with a reason, or opens like any other conversation', async t => {
  const root = await fixture(t);
  const store = openStore(root);
  beforeCleanup(root, () => store.close());
  store.db.exec('PRAGMA synchronous=OFF'); // Thousands of small writes, and nobody needs them after the test.
  let refused = 0;
  let opened = 0;
  const use = (data: unknown) => {
    let clean;
    try {
      clean = validateImport(data);
    } catch (error) {
      // Written for a person: not a fault of the program that happened to stop the import.
      assert.equal((error as Error).constructor, Error, String(error));
      assert.match((error as Error).message, /^(Message \d+ |The export |This file )/);
      refused++;
      return;
    }
    const { id } = saveImport(store as any, clean);
    const session = store.session(id);
    const messages = store.messages(id);
    conversationMarkdown(session, messages);
    transcript(messages);
    planCompaction(messages, store.compaction(id));
    const history = buildHistory(store as any, id);
    pruneOldResults(history, { minChars: 0 });
    const body = messageBody({ model: 'claude-sonnet-5-5', maxTokens: 1000, cache: '5m', messages: history });
    // The API insists on this: every call is answered in the next message, once, and nothing else is.
    body.messages.forEach(({ content }, index) => {
      const calls = body.messages[index - 1]?.content.flatMap(block => (block.type === 'tool_use' ? [block.id] : [])) ?? [];
      assert.deepEqual(content.flatMap(block => (block.type === 'tool_result' ? [block.tool_use_id] : [])).sort(), calls.sort());
    });
    assert.ok(!JSON.stringify(messages).includes('"blob":"x"'), 'a blob id was kept');
    store.deleteSession(id);
    opened++;
  };
  use(sample());
  assert.equal(opened, 1);
  await fuzz(random => {
    const data: any = sample();
    for (let count = random.between(1, 2); count > 0; count--) {
      // Walk to a random place in the file and change what is there.
      let place = data;
      let key: any;
      for (;;) {
        key = random.pick(Object.keys(place));
        if (place[key] === null || typeof place[key] !== 'object' || !Object.keys(place[key]).length || !random.between(0, 4)) break;
        place = place[key];
      }
      if (Array.isArray(place) && random.between(0, 1)) {
        if (random.between(0, 1)) place.splice(Number(key), 1);
        else place.push(structuredClone(place[key]));
      } else if (!random.between(0, 3)) delete place[key];
      else {
        place[key] = random.pick([
          null,
          0,
          -1,
          1e300,
          '',
          ' ',
          'assistant',
          'user',
          'tool_use',
          'text',
          '__proto__',
          [],
          {},
          [null],
          { type: 'text' },
          true,
          'x'.repeat(5000),
          '\0',
          '\ud800'
        ]);
      }
    }
    use(JSON.parse(JSON.stringify(data)));
  }, 500);
  assert.ok(refused > 50 && opened > 50, `${refused} refused, ${opened} opened`);
});

test('a damaged import file is refused, and the app goes on', async t => {
  const app = await appFixture(t);
  const text = JSON.stringify(sample());
  const send = async (body: string | Uint8Array<ArrayBuffer>) => {
    const response = await app.raw('/api/import', body);
    return [response.status, (await response.json()).error];
  };
  for (const body of [
    text.slice(0, -20),
    '',
    '\0\0\0\0',
    'not json',
    text.replaceAll('"', "'"),
    new Uint8Array([0xff, 0xfe, 0x7b, 0, 0x7d, 0])
  ]) {
    assert.deepEqual(await send(body), [400, 'Invalid JSON.']);
  }
  for (const body of ['[]', 'null', '5']) assert.deepEqual(await send(body), [400, 'The JSON body must be an object.']);
  const deep = sample();
  Object.assign(deep.messages[3].content[0], { input: '@' });
  const [status] = await send(JSON.stringify(deep).replace('"@"', `{"a":${'['.repeat(200000)}${']'.repeat(200000)}}`));
  assert.ok(status === 400 || status === 201);
  assert.equal((await app.raw('/api/import', text)).status, 201);
});
