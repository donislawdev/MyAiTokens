// What is sent with each request: how long it is kept for reuse, and old results that are left out.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as pricingModule from '../src/costs/pricing.ts';
import { ProviderError } from '../src/providers/errors.ts';
import { appFixture, loosely, textResponse, turn, usage } from './support/app.ts';

const { bundledPrices, reserveCost } = loosely(pricingModule);
const prices = bundledPrices();

test('a conversation is kept for reuse, and caching can be turned off', async t => {
  const app = await appFixture(t);
  await turn(app, await app.create(), { text: 'Cached' });
  assert.equal(app.bodies[0].cache, '5m');
  assert.equal((await app.request('/api/settings', { cacheMode: 'forever' })).status, 400);
  assert.equal((await app.request('/api/settings', { cacheMode: 'off' })).status, 200);
  await turn(app, await app.create(), { text: 'Uncached' });
  assert.equal(app.bodies[1].cache, 'off');
  // Keeping the beginning for an hour costs more to write, so more is reserved.
  assert.ok(reserveCost(100, 100, prices['claude-sonnet-5-5'], 0, true) > reserveCost(100, 100, prices['claude-sonnet-5-5']));
});

test('long Code turns let the API leave out old tool results, and stop asking if the model does not support it', async t => {
  let refuse = false;
  const app = await appFixture(t, {
    check: body => {
      if (refuse && body.trimToolResults) {
        throw new ProviderError('Anthropic: context_management: not supported for this model [400]', {
          kind: 'option',
          option: 'trimToolResults',
          status: 400
        });
      }
    }
  });
  const session = await app.create('code');
  await turn(app, session, { text: 'Hello' });
  const { from, keep } = app.bodies.at(-1).trimToolResults;
  assert.equal(from, 100000);
  assert.ok(keep.includes('update_plan'));
  refuse = true;
  const events = await turn(app, session, { text: 'Again' });
  assert.ok(!events.some(event => event.type === 'error'));
  assert.ok(events.some(event => event.type === 'notice' && /did not accept trimming/.test(event.data.text)));
  assert.equal(app.bodies.at(-1).trimToolResults, undefined);
  // Turned off in Settings, and never in Chat.
  refuse = false;
  await app.request('/api/settings', { trimTurnAt: 0 });
  await turn(app, session, { text: 'Third' });
  assert.equal(app.bodies.at(-1).trimToolResults, undefined);
  const chat = await app.create('chat');
  await app.request('/api/settings', { trimTurnAt: 60000 });
  await turn(app, chat, { text: 'Hi' });
  assert.equal(app.bodies.at(-1).trimToolResults, undefined);
});

test('large tool results of finished turns are replaced in later requests, and only there', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  const big = Array.from({ length: 200 }, (_, index) => `line ${index} of a long file`).join('\n');
  await fs.writeFile(path.join(app.root, 'big.txt'), big);
  const reads = id => ({
    content: [{ type: 'tool_use', id, name: 'read_file', input: { path: 'big.txt' } }],
    usage,
    stop_reason: 'tool_use'
  });
  app.queue.push(reads('r-1'), body => {
    assert.match(JSON.stringify(body.messages.at(-1)), /line 199 of a long file/);
    return textResponse('Read it.');
  });
  await turn(app, session, { text: 'Read big.txt' });
  app.queue.push(body => {
    const text = JSON.stringify(body.messages);
    assert.ok(!text.includes('line 199 of a long file'));
    assert.match(text, /Earlier result of read_file .*big\.txt.* was removed from this request to save tokens/);
    return textResponse('Ok.');
  });
  await turn(app, session, { text: 'Another question' });
  assert.match(JSON.stringify(app.store.messages.of(session.id)), /line 199 of a long file/);
  // With the setting off, everything is sent again.
  await app.request('/api/settings', { pruneResults: false });
  app.queue.push(body => {
    assert.match(JSON.stringify(body.messages), /line 199 of a long file/);
    return textResponse('Ok.');
  });
  const events = await turn(app, session, { text: 'A third question' });
  assert.ok(!events.some(event => event.type === 'error'));
});

test('a file read twice in one turn is sent once, and a full path inside the project works', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  await fs.writeFile(path.join(app.root, 'a.txt'), 'alpha\n');
  const call = (id, input) => ({ type: 'tool_use', id, name: 'read_file', input });
  app.queue.push(
    () => ({
      content: [call('a-1', { path: 'a.txt' }), call('a-2', { path: 'a.txt' }), call('a-3', { path: path.join(app.root, 'a.txt') })],
      usage,
      stop_reason: 'tool_use'
    }),
    body => {
      const [first, second, third] = body.messages.at(-1).content.map(block => block.content);
      assert.match(first, /alpha/);
      assert.match(second, /has not changed since you read it/);
      assert.match(third, /has not changed since you read it/);
      return textResponse('Done.');
    }
  );
  const events = await turn(app, session, { text: 'Read a.txt' });
  assert.ok(!events.some(event => event.type === 'error'));
  assert.equal(app.store.messages.of(session.id).at(-1).content[0].text, 'Done.');
});
