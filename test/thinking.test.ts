// Thinking levels, and reasoning that is sent back to the API.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as thinkingModule from '../src/conversation/thinking.ts';
import * as pricingModule from '../src/costs/pricing.ts';
import { describeModel } from '../src/providers/registry.ts';
import { withSafety } from '../src/safety.ts';
import { appFixture, collectEvents, defaultModel, listed, loosely, textResponse, toolResponse, turn } from './support/app.ts';

const { checkThinking, dropEarlierThinking } = loosely(thinkingModule);
const { outputLimit } = loosely(pricingModule);

test('only a level that the model knows, with enough room to think, is let through', () => {
  const check =
    (model, thinkingLevel, maxTokens = 4096) =>
    () =>
      checkThinking({ thinkingLevel, maxTokens }, describeModel(model));
  check('claude-sonnet-5-5', 'max')();
  check('claude-sonnet-5-5', 'between_tools')();
  check('claude-opus-4-6', 'off')();
  check('future-model', 'auto')();
  assert.throws(check('claude-sonnet-5-5', 'off'), /not supported/);
  assert.throws(check('future-model', 'high'), /not supported/);
  check('claude-haiku-4-5', 'low')();
  assert.throws(check('claude-haiku-4-5', 'low', 1024), /greater than 1,024/);
});

test('thinking settings persist and incompatible model switches fall back to Auto', async t => {
  const app = await appFixture(t);
  assert.equal((await app.request('/api/settings', { thinkingLevel: 'xhigh' })).status, 200);
  assert.equal((await (await app.request('/api/state')).json()).settings.thinkingLevel, 'xhigh');
  assert.equal((await app.request('/api/settings', { model: 'claude-sonnet-4-6' })).status, 200);
  assert.equal(app.store.settings().thinkingLevel, 'auto');
  assert.equal((await app.request('/api/settings', { thinkingLevel: 'xhigh' })).status, 400);
  assert.equal((await app.request('/api/settings', { thinkingLevel: 'imaginary-level' })).status, 400);
  assert.equal((await app.request('/api/settings', { model: 'claude-haiku-4-5', thinkingLevel: 'high', maxTokens: 128 })).status, 400);
  const state = await (await app.request('/api/state')).json();
  assert.ok(state.catalogue.find(model => model.id === 'claude-opus-5-5').thinking.levels.includes('max'));
});

test('agent sends the thinking level to counting and generation and replays signed tool history', async t => {
  let round = 0;
  let counted: any[] = [];
  let generated: any[] = [];
  const thought = { type: 'thinking', thinking: '', signature: 'signed-tool-turn' };
  const app = await appFixture(t, {
    count: async body => {
      counted.push(structuredClone(body));
      return 100;
    },
    message: async body => {
      generated.push(structuredClone(body));
      const usage = { input_tokens: 100, output_tokens: 20, output_tokens_details: { thinking_tokens: 12 } };
      if (++round === 1) return { ...toolResponse('list_files', {}), content: [thought, ...toolResponse('list_files', {}).content], usage };
      return { ...textResponse(), usage };
    }
  });
  await app.request('/api/settings', { thinkingLevel: 'high' });
  const session = await app.create('code');
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Explore the files' }));
  assert.equal(round, 2);
  for (const body of [...counted, ...generated]) {
    assert.equal(body.thinking, 'high');
  }
  assert.deepEqual(generated[1].messages[1].content[0], thought);
  assert.equal(app.store.spending.ledger()[0].tokens.output_tokens_details.thinking_tokens, 12);
  assert.equal(app.store.spending.total(), 0.0008);
});

test('thinking effort can change while the signed conversation prefix stays unchanged', async t => {
  const bodies: any[] = [];
  const app = await appFixture(t, {
    message: async body => {
      bodies.push(structuredClone(body));
      return { ...textResponse(), content: [{ type: 'thinking', thinking: '', signature: 'signed-answer' }, ...textResponse().content] };
    }
  });
  await app.request('/api/settings', { thinkingLevel: 'high' });
  const first = await app.create();
  await collectEvents(await app.request(`/api/sessions/${first.id}/run`, { text: 'First turn' }));
  await app.request('/api/settings', { thinkingLevel: 'low', systemPrompt: 'Different instructions for new conversations.' });
  await collectEvents(await app.request(`/api/sessions/${first.id}/run`, { text: 'Second turn' }));
  const second = await app.create();
  await collectEvents(await app.request(`/api/sessions/${second.id}/run`, { text: 'New conversation' }));
  assert.deepEqual(bodies[0].system, bodies[1].system);
  assert.equal(bodies[1].thinking, 'low');
  assert.equal(bodies[1].messages[1].content[0].signature, 'signed-answer');
  // The safety rules come first in every request. The saved instructions follow them.
  assert.equal(bodies[2].system, withSafety('Different instructions for new conversations.'));
  const exported = await (await app.request(`/api/sessions/${first.id}/export`)).json();
  assert.equal(withSafety(exported.context.system), bodies[0].system);
});

test('reasoning text streams to the browser and stays in the stored message', async t => {
  const app = await appFixture(t, {
    message: async (body, auth, { text: onText, usage: onUsage, thinking: onThinking }) => {
      onThinking('Weighing the options. ');
      onThinking('Done.');
      const result = {
        ...textResponse(),
        content: [{ type: 'thinking', thinking: 'Weighing the options. Done.', signature: 'sig' }, ...textResponse().content]
      };
      onText(result.content[1].text);
      onUsage(result.usage);
      return result;
    }
  });
  const session = await app.create();
  const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Think' }));
  assert.equal(
    events
      .filter(event => event.type === 'thinking')
      .map(event => event.data.text)
      .join(''),
    'Weighing the options. Done.'
  );
  assert.equal(events.find(event => event.type === 'message')!.data.content[0].thinking, 'Weighing the options. Done.');
});

test('thinking-only output leaves an actionable note about the limit and remains billed as output', async t => {
  const app = await appFixture(t, {
    message: async () => ({
      content: [{ type: 'thinking', thinking: '', signature: 'opaque' }],
      usage: { input_tokens: 100, output_tokens: 4096 },
      stop_reason: 'max_tokens'
    })
  });
  await app.request('/api/settings', { thinkingLevel: 'max' });
  const session = await app.create();
  const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'A complex problem' }));
  assert.match(events.find(event => event.type === 'message')!.data.content.at(-1).text, /before Claude produced an answer.+Raise/);
  assert.equal(app.store.spending.ledger()[0].tokens.output_tokens, 4096);
  assert.equal(app.store.spending.ledger()[0].estimated, 0);
});

test('the output limit never exceeds what the model allows', async t => {
  assert.equal(outputLimit({ maxTokens: 128000 }, { maxOutput: 8000 }), 8000);
  assert.equal(outputLimit({ maxTokens: 4000 }, { maxOutput: 8000 }), 4000);
  assert.equal(outputLimit({ maxTokens: 4000 }, {}), 4000);
  const app = await appFixture(t, { modelList: [listed(defaultModel, { maxOutput: 8000 })] });
  await app.loadModels();
  const session = await app.create();
  await turn(app, session, { text: 'Hello' });
  assert.equal(app.bodies[0].maxTokens, 8000);
  // The allowance is built from the limit that is really used (about $0.08), not from the 128,000 default (more than $1.28).
  assert.ok(app.reserves[0]! > 0.08 && app.reserves[0]! < 0.1);
});

test('dropping earlier reasoning keeps the turn in progress intact', () => {
  const thought = { type: 'thinking', thinking: '', signature: 'sig' };
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'one' }] },
    { role: 'assistant', content: [thought, { type: 'text', text: 'two' }] },
    { role: 'assistant', content: [thought] },
    { role: 'user', content: [{ type: 'text', text: 'three' }] },
    { role: 'assistant', content: [thought, { type: 'tool_use', id: 'a', name: 'list_files', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: '[]' }] }
  ];
  assert.equal(dropEarlierThinking(messages), true);
  assert.deepEqual(
    messages.map(message => message.content.map(block => block.type)),
    [['text'], ['text'], ['text'], ['thinking', 'tool_use'], ['tool_result']]
  );
  assert.equal(dropEarlierThinking(messages), false);
});

test('a thinking level the conversation model lacks falls back to Auto instead of blocking the message', async t => {
  const app = await appFixture(t);
  assert.equal((await app.request('/api/settings', { model: 'claude-sonnet-5-5', thinkingLevel: 'between_tools' })).status, 200);
  const session = await app.create('chat');
  await app.request(`/api/sessions/${session.id}`, { model: 'claude-haiku-5-5' }, { method: 'PATCH' });
  await turn(app, session, { text: 'Hi' });
  assert.equal(app.bodies.at(-1).model, 'claude-haiku-5-5');
  assert.equal(app.bodies.at(-1).thinking, 'auto');
  assert.equal(app.store.settings().thinkingLevel, 'between_tools');
  // With a conversation id, the level is checked against that conversation's model.
  assert.equal((await app.request('/api/settings', { thinkingLevel: 'between_tools', sessionId: session.id })).status, 400);
  assert.equal((await app.request('/api/settings', { thinkingLevel: 'off', sessionId: session.id })).status, 200);
  await turn(app, session, { text: 'Again' });
  assert.equal(app.bodies.at(-1).thinking, 'off');
  // The default model does not offer "off", so another conversation simply runs on Auto.
  const other = await app.create('chat');
  await turn(app, other, { text: 'Hello' });
  assert.equal(app.bodies.at(-1).model, 'claude-sonnet-5-5');
  assert.equal(app.bodies.at(-1).thinking, 'auto');
});
