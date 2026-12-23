// Web search and web pages: off, on, or after asking.
import assert from 'node:assert/strict';
import test from 'node:test';
import { appFixture, collectEvents, textResponse, toolResponse, turn, usage } from './support/app.ts';

test('web access Off sends no tools, and On lets the provider search, with a reservation', async t => {
  const bodies: any[] = [];
  const app = await appFixture(t, {
    message: async body => {
      bodies.push(structuredClone(body));
      return { ...textResponse(), usage: { input_tokens: 100, output_tokens: 20, server_tool_use: { web_search_requests: 2 } } };
    }
  });
  const first = await app.create();
  await collectEvents(await app.request(`/api/sessions/${first.id}/run`, { text: 'No web' }));
  assert.equal(bodies[0].tools, undefined);
  assert.equal(bodies[0].web, undefined);
  await app.request('/api/settings', { webAccess: 'on', webMaxUses: 3 });
  const second = await app.create();
  await collectEvents(await app.request(`/api/sessions/${second.id}/run`, { text: 'With web' }));
  assert.deepEqual(bodies[1].web, { searches: 3, pages: 5, pageTokens: 40000 });
  assert.match(bodies[1].system, /web_fetch/);
  assert.doesNotMatch(bodies[1].system, /request_web_access/);
  const [latest] = app.store.spending.ledger();
  assert.ok(Math.abs(latest.cost - 0.0204) < 1e-9);
});

test('web access Ask requires approval, then enables search only after it is granted', async t => {
  const bodies: any[] = [];
  let round = 0;
  const app = await appFixture(t, {
    message: async body => {
      bodies.push(structuredClone(body));
      return ++round === 1 ? toolResponse('request_web_access', { reason: 'Need current docs' }) : textResponse('Found it.');
    }
  });
  await app.request('/api/settings', { webAccess: 'ask' });
  const session = await app.create('chat');
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'What is new?' }), async event => {
    if (event.type === 'action' && event.data.status === 'pending') {
      assert.equal(event.data.kind, 'web');
      assert.equal(event.data.payload.reason, 'Need current docs');
      await app.request(`/api/actions/${event.data.id}`, { approved: true });
    }
  });
  assert.deepEqual(
    bodies[0].tools.map(tool => tool.name),
    ['request_web_access']
  );
  assert.equal(bodies[0].web, undefined);
  assert.ok(bodies[1].web);
  assert.equal(bodies[1].tools, undefined);
  assert.match(bodies[0].system, /request_web_access/);
  assert.equal(app.store.actions.of(session.id)[0].status, 'completed');
});

test('denied web access keeps search unavailable and tells the model', async t => {
  const bodies: any[] = [];
  let round = 0;
  const app = await appFixture(t, {
    message: async body => {
      bodies.push(structuredClone(body));
      return ++round === 1 ? toolResponse('request_web_access', { reason: 'Look it up' }) : textResponse('Without the web.');
    }
  });
  await app.request('/api/settings', { webAccess: 'ask' });
  const session = await app.create('chat');
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Question' }), async event => {
    if (event.type === 'action' && event.data.status === 'pending') await app.request(`/api/actions/${event.data.id}`, { approved: false });
  });
  assert.deepEqual(
    bodies[1].tools.map(tool => tool.name),
    ['request_web_access']
  );
  const result = bodies[1].messages.at(-1).content[0];
  assert.equal(result.is_error, true);
  assert.match(result.content, /denied/);
});

test('a paused web search turn is resumed with the assistant message', async t => {
  const bodies: any[] = [];
  let round = 0;
  const serverBlocks = [{ type: 'server_tool_use', id: 'srv-1', name: 'web_search', input: { query: 'node' } }];
  const app = await appFixture(t, {
    message: async body => {
      bodies.push(structuredClone(body));
      return ++round === 1
        ? { content: serverBlocks, usage: { input_tokens: 100, output_tokens: 20 }, stop_reason: 'pause_turn' }
        : textResponse('Resumed.');
    }
  });
  await app.request('/api/settings', { webAccess: 'on' });
  const session = await app.create('chat');
  const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Search' }));
  assert.equal(round, 2);
  assert.equal(bodies[1].messages.at(-1).role, 'assistant');
  assert.deepEqual(bodies[1].messages.at(-1).content, serverBlocks);
  assert.ok(!events.some(event => event.type === 'error'));
});

test('a web_search call without granted access gets an explanation instead of an unknown-tool error', async t => {
  const app = await appFixture(t);
  await app.request('/api/settings', { webAccess: 'ask' });
  const session = await app.create('code');
  app.queue.push(
    { content: [{ type: 'tool_use', id: 'search-1', name: 'web_search', input: { query: 'news' } }], usage, stop_reason: 'tool_use' },
    textResponse('Understood.')
  );
  await turn(app, session, { text: 'Search the web' });
  const result = app.store.messages.of(session.id).find(message => message.role === 'user' && message.content[0].type === 'tool_result')
    .content[0];
  assert.equal(result.is_error, true);
  assert.match(result.content, /web access lasts for one turn only[\s\S]*request_web_access/);
});
