// Reasoning the API no longer accepts is left out, step by step, without losing the turn.
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHistory } from '../src/conversation/context.ts';
import { ProviderError } from '../src/providers/errors.ts';
import { appFixture, beforeCleanup, fixture, openStore, readEvents, textResponse, turn, usage } from './support/app.ts';
import { finished, signatureError, until } from './support/helpers.ts';

// The real API ties each thinking signature to the tool list the block was written with. This stand-in does the same.
const toolNames = body => JSON.stringify([...(body.tools || []).map(tool => tool.name), ...(body.web ? ['web'] : [])]);
const bindingError = new ProviderError(
  'Anthropic: messages.3.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. The `tools` list differs from the one this block was created with. [400]',
  { kind: 'reasoning', status: 400 }
);
const boundTo = body => `bound:${toolNames(body)}`;
const checkBinding = body => {
  for (const message of body.messages) {
    for (const block of message.content) if (block.type === 'thinking' && block.signature !== boundTo(body)) throw bindingError;
  }
};
const thought = body => ({ type: 'thinking', thinking: 'Considering.', signature: boundTo(body) });
const signed = (signature, text = 'Answer.') => ({
  ...textResponse(text),
  content: [
    { type: 'thinking', thinking: '', signature },
    { type: 'text', text }
  ]
});

test('allowing web access in the middle of a turn does not break the turn, although it changes the tool list', async t => {
  const app = await appFixture(t, { check: checkBinding });
  await app.request('/api/settings', { webAccess: 'ask' });
  const session = await app.create();
  app.queue.push(body => ({ ...textResponse('First answer.'), content: [thought(body), { type: 'text', text: 'First answer.' }] }));
  assert.ok(!(await turn(app, session, { text: 'Hello' })).some(event => event.type === 'error'));
  app.queue.push(
    body => ({
      content: [
        thought(body),
        { type: 'text', text: 'Let me check.' },
        { type: 'tool_use', id: 'web-1', name: 'request_web_access', input: { reason: 'Current news.' } }
      ],
      usage,
      stop_reason: 'tool_use'
    }),
    body => {
      assert.ok(body.web);
      return textResponse('Found it.');
    }
  );
  const events = await turn(app, session, { text: 'What is new today?' });
  // Nothing was refused, so nothing was repaired and nobody saw a notice about reasoning.
  assert.ok(!events.some(event => event.type === 'error'));
  assert.ok(!events.some(event => event.type === 'notice' && /could not be reused/.test(event.data.text)));
  assert.equal(app.bodies.length, 3);
  assert.ok(!JSON.stringify(app.bodies.at(-1).messages).includes('"thinking"'));
  assert.equal(app.store.messages(session.id).at(-1).content[0].text, 'Found it.');
});

test('reasoning that the API still refuses is left out in two steps, finished turns first and then the turn in progress', async t => {
  // Every signature is refused, as if the tool list had changed in a way the app does not know about.
  const app = await appFixture(t, {
    check: body => {
      if (JSON.stringify(body.messages).includes('"thinking"')) throw bindingError;
    }
  });
  const session = await app.create('code');
  const reasoned =
    (text, extra: any[] = []) =>
    () => ({
      content: [{ type: 'thinking', thinking: 'Hm.', signature: 'any' }, { type: 'text', text }, ...extra],
      usage,
      stop_reason: extra.length ? 'tool_use' : 'end_turn'
    });
  app.queue.push(reasoned('First answer.'));
  await turn(app, session, { text: 'Hello' });
  app.queue.push(reasoned('Listing.', [{ type: 'tool_use', id: 'list-1', name: 'list_files', input: {} }]), reasoned('Done.'));
  const events = await turn(app, session, { text: 'List the files' });
  assert.ok(!events.some(event => event.type === 'error'));
  const notices = events.filter(event => event.type === 'notice').map(event => event.data.text);
  assert.equal(notices.length, 2);
  assert.match(notices[0], /Earlier reasoning could not be reused/);
  assert.match(notices[1], /reasoning of this step could not be reused either/);
  assert.equal(app.store.messages(session.id).at(-1).content.at(-1).text, 'Done.');
  // The stored messages keep their reasoning; only the requests left it out.
  assert.equal(app.store.messages(session.id)[1].content[0].type, 'thinking');
});

test('a refused signature later in the same turn is recovered again, instead of ending the turn', async t => {
  // Every signature starting with "bad" is refused, wherever in the turn it was written.
  const app = await appFixture(t, {
    check: body => {
      if (body.messages.some(message => message.content.some(block => block.type === 'thinking' && block.signature.startsWith('bad')))) {
        throw bindingError;
      }
    }
  });
  const session = await app.create('code');
  const step = (signature, id) => () => ({
    content: [
      { type: 'thinking', thinking: 'Hm.', signature },
      { type: 'tool_use', id, name: 'list_files', input: {} }
    ],
    usage,
    stop_reason: 'tool_use'
  });
  app.queue.push(step('bad-1', 'l1'), step('bad-2', 'l2'), step('bad-3', 'l3'), textResponse('Done.'));
  const events = await turn(app, session, { text: 'List three times' });
  assert.ok(!events.some(event => event.type === 'error'), JSON.stringify(events.filter(event => event.type === 'error')));
  assert.equal(app.store.messages(session.id).at(-1).content[0].text, 'Done.');
  assert.equal(events.filter(event => event.type === 'notice' && /could not be reused either/.test(event.data.text)).length, 3);
});

test('the API is asked to drop only the reasoning that no longer fits', async t => {
  // The stand-in API refuses stale reasoning, unless it is allowed to drop such blocks itself.
  const app = await appFixture(t, {
    check: body => {
      if (body.dropStaleReasoning) return;
      if (body.messages.some(message => message.content.some(block => block.type === 'thinking' && block.signature === 'stale'))) {
        throw bindingError;
      }
    }
  });
  await app.request('/api/settings', { thinkingLevel: 'high' });
  const session = await app.create('code');
  const step = (signature, id) => () => ({
    content: [
      { type: 'thinking', thinking: 'Hm.', signature },
      { type: 'tool_use', id, name: 'list_files', input: {} }
    ],
    usage,
    stop_reason: 'tool_use'
  });
  app.queue.push(step('stale', 'l1'), step('fine', 'l2'), textResponse('Done.'));
  const events = await turn(app, session, { text: 'List twice' });
  assert.ok(!events.some(event => event.type === 'error'));
  // The reasoning stayed in the requests, and the API was allowed to drop it from the refusal on.
  const last = app.bodies.at(-1);
  assert.equal(app.bodies[0].dropStaleReasoning, undefined);
  assert.equal(last.dropStaleReasoning, true);
  assert.equal(last.messages.flatMap(message => message.content).filter(block => block.type === 'thinking').length, 2);
  assert.ok(!events.some(event => event.type === 'notice' && /could not be reused/.test(event.data.text)));
});

test('if the API does not know how to drop reasoning, it is left out as before', async t => {
  const app = await appFixture(t, {
    check: body => {
      if (body.dropStaleReasoning) {
        throw new ProviderError('Anthropic: thinking.block_binding: Extra inputs are not permitted [400]', {
          kind: 'option',
          option: 'dropStaleReasoning',
          status: 400
        });
      }
      if (body.messages.some(message => message.content.some(block => block.type === 'thinking' && block.signature === 'stale'))) {
        throw bindingError;
      }
    }
  });
  await app.request('/api/settings', { thinkingLevel: 'high' });
  const session = await app.create('code');
  app.queue.push(
    () => ({
      content: [
        { type: 'thinking', thinking: 'Hm.', signature: 'stale' },
        { type: 'tool_use', id: 'l1', name: 'list_files', input: {} }
      ],
      usage,
      stop_reason: 'tool_use'
    }),
    textResponse('Done.')
  );
  const events = await turn(app, session, { text: 'List' });
  assert.ok(!events.some(event => event.type === 'error'));
  assert.equal(app.store.messages(session.id).at(-1).content[0].text, 'Done.');
  assert.equal(app.bodies.at(-1).dropStaleReasoning, undefined);
});

test('Ask-first web mode: reasoning written after access was granted is left out of later turns without a failed request or a notice', async t => {
  const app = await appFixture(t, { check: checkBinding });
  await app.request('/api/settings', { webAccess: 'ask' });
  const session = await app.create();
  app.queue.push(
    body => ({
      content: [
        thought(body),
        { type: 'text', text: 'Let me check.' },
        { type: 'tool_use', id: 'web-1', name: 'request_web_access', input: { reason: 'News.' } }
      ],
      usage,
      stop_reason: 'tool_use'
    }),
    // This answer is signed for the tool list that includes web_search, which the next turn will not have.
    body => ({ content: [thought(body), { type: 'text', text: 'Found it.' }], usage, stop_reason: 'end_turn' }),
    body => ({ content: [thought(body), { type: 'text', text: 'Second turn.' }], usage, stop_reason: 'end_turn' }),
    body => ({ content: [thought(body), { type: 'text', text: 'Third turn.' }], usage, stop_reason: 'end_turn' })
  );
  const grantEvents = await turn(app, session, { text: 'What is new today?' });
  assert.ok(!grantEvents.some(event => event.type === 'error'));
  const before = app.bodies.length;
  const events = await turn(app, session, { text: 'Thanks, and another question' });
  assert.ok(!events.some(event => event.type === 'error' || event.type === 'notice'));
  assert.equal(app.bodies.length - before, 1);
  // The reasoning that is still valid (written with the same tool list) stays; the other is gone.
  const sent = app.bodies.at(-1).messages;
  assert.equal(sent.filter(message => message.content.some(block => block.type === 'thinking')).length, 1);
  // Nothing needs repairing the next time either.
  const again = await turn(app, session, { text: 'And one more' });
  assert.ok(!again.some(event => event.type === 'error' || event.type === 'notice'));
});

test('reasoning the API refused once is remembered, so later requests leave it out without trying again', async t => {
  const app = await appFixture(t, {
    check: body => {
      if (JSON.stringify(body.messages).includes('stale-sig')) throw bindingError;
    }
  });
  const session = await app.create();
  app.store.addMessage(session.id, 'user', [{ type: 'text', text: 'Old question' }]);
  app.store.addMessage(session.id, 'assistant', [
    { type: 'thinking', thinking: 'x', signature: 'stale-sig' },
    { type: 'text', text: 'Old answer' }
  ]);
  await turn(app, session, { text: 'First' });
  const afterFirst = app.bodies.length;
  assert.equal(app.store.messages(session.id)[1].ctx, 'stale');
  const events = await turn(app, session, { text: 'Second' });
  assert.ok(!events.some(event => event.type === 'notice'));
  assert.equal(app.bodies.length - afterFirst, 1);
});

test('reasoning written before a compaction is left out of requests, reasoning written after it is kept', t =>
  fixture(t).then(root => {
    const store = openStore(root);
    beforeCleanup(root, () => store.close());
    const session = store.createSession('chat');
    const before = new Date(Date.now() - 60000).toISOString();
    const after = new Date(Date.now() + 60000).toISOString();
    const thought = (signature): any => ({ type: 'thinking', thinking: 'why', signature });
    const user = (text, created) => store.addMessage(session.id, 'user', [{ type: 'text', text }], created);
    const assistant = (signature, created) =>
      store.addMessage(session.id, 'assistant', [thought(signature), { type: 'text', text: `answer ${signature}` }], created);
    user('A', before);
    assistant('old-1', before);
    const kept = user('B', before);
    const stale = assistant('old-2', before);
    user('C', after);
    assistant('new-3', after);
    store.saveCompaction(session.id, 'Summary of A', kept.id);
    const history: any[] = buildHistory(store as any, session.id);
    assert.equal(history.length, 4);
    assert.match(history[0].content[0].text, /Summary of A/);
    assert.deepEqual(
      history[1].content.map(block => block.type),
      ['text']
    );
    assert.equal(history[3].content[0].signature, 'new-3');
    // The stored message keeps its reasoning; only the request leaves it out.
    assert.equal(store.messages(session.id).find(message => message.id === stale.id).content[0].signature, 'old-2');
  }));

test('a rejected thinking signature is repaired once, during token counting, without spending anything', async t => {
  let counts = 0;
  const app = await appFixture(t, {
    count: async body => {
      counts++;
      if (JSON.stringify(body.messages).includes('stale-sig')) throw signatureError;
      return 100;
    },
    message: async (body, auth, { text: onText, usage: onUsage }) => {
      const result = signed('stale-sig');
      onText('Answer.');
      onUsage(result.usage);
      return result;
    }
  });
  const session = await app.create();
  assert.equal((await app.run(session, 'First')).status, 202);
  await until(() => !app.runs.has(session.id), 'the first run');
  const events: any[] = [];
  const stream = readEvents(await app.request('/api/events'), list => {
    events.push(...list.splice(0));
    return finished(events, session.id);
  });
  await app.run(session, 'Second');
  await stream;
  assert.ok(events.some(event => event.data.type === 'notice' && /could not be reused/.test(event.data.data.text)));
  assert.ok(!events.some(event => event.data.type === 'error'));
  assert.ok(!JSON.stringify(app.bodies.at(-1).messages.slice(0, -1)).includes('stale-sig'));
  assert.equal(app.store.messages(session.id).length, 4);
  assert.equal(app.store.messages(session.id)[1].content[0].signature, 'stale-sig');
  assert.ok(app.store.ledger().every(entry => entry.estimated === 0));
});

test('a rejected thinking signature is also repaired when only the generation request complains, and the failed attempt costs nothing', async t => {
  let attempts = 0;
  const app = await appFixture(t, {
    message: async (body, auth, { text: onText, usage: onUsage }) => {
      attempts++;
      if (JSON.stringify(body.messages).includes('stale-sig')) throw signatureError;
      const result = signed('stale-sig');
      onText('Answer.');
      onUsage(result.usage);
      return result;
    }
  });
  const session = await app.create();
  const run = text =>
    app
      .request(`/api/sessions/${session.id}/run`, { text })
      .then(response => readEvents(response, events => events.some(event => event.type === 'done')));
  await run('First');
  const events = await run('Second');
  assert.ok(!events.some(event => event.type === 'error'));
  assert.ok(events.some(event => event.type === 'notice' && /could not be reused/.test(event.data.text)));
  assert.equal(attempts, 3);
  const ledger = app.store.ledger();
  assert.equal(ledger.length, 3);
  assert.ok(ledger.every(entry => entry.estimated === 0));
  assert.equal(ledger.filter(entry => entry.cost === 0).length, 1);
});
