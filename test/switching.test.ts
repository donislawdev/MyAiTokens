// A conversation that goes on with a model of another provider: what of it is sent, in which form, and what the user gets to know.
import assert from 'node:assert/strict';
import test from 'node:test';
import { startingHistory } from '../src/conversation/replay.ts';
import { validateImport } from '../src/conversation/importer.ts';
import { messageBody } from '../src/providers/anthropic/request.ts';
import { deepseek } from '../src/providers/deepseek/index.ts';
import { openai } from '../src/providers/openai/index.ts';
import { appFixture, beforeCleanup, fixture, listed, openStore, textResponse, turn } from './support/app.ts';
import { png } from './support/helpers.ts';

const text = (value: string) => ({ type: 'text', text: value });
const native = (provider: string, id: string) => ({ native: { provider, item: { id } } });

test('what one provider wrote for itself stays out of a request to another, and the rest is kept', async t => {
  const root = await fixture(t);
  const store = openStore(root);
  beforeCleanup(root, () => store.close());
  const session = store.conversations.create('chat');
  const add = (role: string, content: any[], ctx = '') => store.messages.add(session.id, role as any, content as any, undefined, ctx);
  add('user', [text('Hello')]);
  add('assistant', [{ type: 'thinking', thinking: 'Old.', signature: 'old' }, text('From before the writer was saved.')]);
  add('user', [text('Look it up')]);
  add(
    'assistant',
    [
      { type: 'thinking', thinking: 'Hm.', ...native('openai', 'r') },
      { type: 'server_tool_use', id: 's', name: 'web_search', input: { query: 'x' }, ...native('openai', 's') },
      {
        type: 'web_search_tool_result',
        tool_use_id: 's',
        content: [{ type: 'web_search_result', url: 'https://example.com', title: 'Example' }]
      },
      { ...text('Found.'), ...native('openai', 'm') },
      { type: 'tool_use', id: 'c', name: 'list_files', input: {}, ...native('openai', 'c') }
    ],
    'openai:gpt-6.2-sol|list_files'
  );
  add('user', [{ type: 'tool_result', tool_use_id: 'c', content: 'a.txt' }]);
  add('assistant', [text('Only one.')], 'openai:gpt-6.2-sol|list_files');
  const history = (provider: any, model: string) =>
    startingHistory(store as any, session.id, { provider, model: listed(model), shorten: false }).history.map(({ content }) => content);

  const elsewhere = history(deepseek, 'deepseek:deepseek-v4-pro');
  assert.ok(!/thinking|native|server_tool_use/.test(JSON.stringify(elsewhere)));
  assert.deepEqual(elsewhere[1], [text('From before the writer was saved.')]);
  assert.deepEqual(elsewhere[3][0], text('[Web results: Example (https://example.com)]'));
  assert.deepEqual(elsewhere[3].slice(-2), [text('Found.'), { type: 'tool_use', id: 'c', name: 'list_files', input: {} }]);
  // Back at the provider that wrote it, everything is as it was, and only the first answer is foreign.
  const back = history(openai, 'openai:gpt-6.2-sol');
  assert.deepEqual(back[3], store.messages.of(session.id)[3].content);
  assert.deepEqual(back[1], [text('From before the writer was saved.')]);
});

test('a turn with another provider gets the conversation without foreign reasoning, and saves whose answer it is', async t => {
  const app = await appFixture(t, { also: ['openai'] });
  const session = await app.create();
  app.queue.push({
    ...textResponse(),
    content: [{ type: 'thinking', thinking: 'Mine.', signature: 'signed-by-the-first' }, text('First.')]
  });
  await turn(app, session, { text: 'Hello' });
  assert.equal((await app.request(`/api/sessions/${session.id}`, { model: 'openai:gpt-6.2-sol' }, { method: 'PATCH' })).status, 200);
  app.queue.push({
    ...textResponse(),
    content: [
      { type: 'thinking', thinking: 'Theirs.', ...native('openai', 'r') },
      { ...text('Second.'), ...native('openai', 'm') }
    ]
  });
  assert.ok(!(await turn(app, session, { text: 'And you?' })).some(event => event.type === 'error' || event.type === 'notice'));
  assert.equal(app.bodies[1].model, 'gpt-6.2-sol');
  assert.deepEqual(app.bodies[1].messages[1].content, [text('First.')]);
  assert.equal(app.bodies[1].conversation, session.id);
  await turn(app, session, { text: 'Go on' });
  assert.deepEqual(
    app.bodies[2].messages[3].content.map(block => block.native?.item.id),
    ['r', 'm']
  );
  await app.request(`/api/sessions/${session.id}`, { model: '' }, { method: 'PATCH' });
  await turn(app, session, { text: 'Back again' });
  const { messages } = app.bodies[3];
  assert.equal(messages[1].content[0].signature, 'signed-by-the-first');
  assert.deepEqual(messages[3].content, [text('Second.')]);
  assert.ok(messageBody({ ...app.bodies[3], model: 'claude-sonnet-5-6' }).messages.every(message => message.content.length));
});

test('images that the model cannot read are left out with a note, and the user is told', async t => {
  const app = await appFixture(t, { also: ['deepseek'] });
  const session = await app.create();
  await turn(app, session, { text: 'What is this?', attachments: [{ name: 'shot.png', data: png.toString('base64') }] });
  await app.request(`/api/sessions/${session.id}`, { model: 'deepseek:deepseek-v4-pro' }, { method: 'PATCH' });
  const events = await turn(app, session, { text: 'And now?' });
  assert.ok(events.some(event => event.type === 'notice' && /DeepSeek V4 Pro cannot read an image or PDF/.test(event.data.text)));
  assert.ok(!JSON.stringify(app.bodies[1]).includes(png.toString('base64')));
  assert.match(JSON.stringify(app.bodies[1].messages[0]), /An image was here/);
  // The conversation still has it.
  await app.request(`/api/sessions/${session.id}`, { model: '' }, { method: 'PATCH' });
  await turn(app, session, { text: 'And back?' });
  assert.ok(JSON.stringify(app.bodies[2]).includes(png.toString('base64')));
});

test('an imported file cannot bring data in the form of an API, or pretend that a model declined', () => {
  const data = (ctx: unknown, content: object[] = [{ ...text('Hi.'), ...native('openai', 'smuggled') }]) => ({
    session: { mode: 'chat', title: 'x' },
    messages: [
      { role: 'user', content: [text('Hello')], ctx: 'openai:gpt-6.2-sol|' },
      { role: 'assistant', content, ctx }
    ]
  });
  const [asked, answered] = validateImport(data('openai:gpt-6.2-sol|read_file,web_search')).messages;
  assert.deepEqual(answered.content, [text('Hi.')]);
  assert.equal(answered.ctx, 'openai:gpt-6.2-sol|stale', 'its reasoning belongs to instructions that are not taken over');
  assert.equal(asked.ctx, '');
  const declined = [text('The model declined.')];
  for (const [ctx, kept] of [
    ['claude-sonnet-5-6||declined', '|stale|declined'],
    ['claude-sonnet-5-6|read_file|stay|declined', '|stale|stay|declined'],
    ['claude-sonnet-5-6|stale', '|stale']
  ]) {
    assert.equal(validateImport(data(ctx, declined)).messages[1].ctx, `claude-sonnet-5-6${kept}`);
  }
  // Something that a model did cannot be hidden from the next one by a mark that it declined.
  assert.equal(
    validateImport(data('claude-sonnet-5-6||declined', [{ type: 'thinking', thinking: 'x', signature: 's' }, ...declined])).messages[1].ctx,
    ''
  );
  for (const ctx of ['nobody:model|', 'claude-sonnet-5-6', 'claude-sonnet-5-6|a b|', 5, null, `claude-sonnet-5-6|${'a'.repeat(5000)}`]) {
    assert.equal(validateImport(data(ctx)).messages[1].ctx, '', String(ctx));
  }
});

test('a new user gets a model that the first key can be used for, and a choice is never changed', async t => {
  const app = await appFixture(t, { also: ['openai'] });
  const model = () => app.store.settings().model;
  const before = model();
  await app.request('/api/disconnect', { provider: 'anthropic' });
  assert.equal((await app.request('/api/connection', { provider: 'openai', key: 'another-test-key' })).status, 200);
  assert.equal(model(), 'openai:gpt-6.2-sol');
  // Connecting the other one again does not take it back.
  await app.request('/api/connection', { provider: 'anthropic', key: 'another-test-key' });
  assert.equal(model(), 'openai:gpt-6.2-sol');
  assert.notEqual(before, model());
});
