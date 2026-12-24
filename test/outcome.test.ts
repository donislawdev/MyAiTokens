// What is done with an answer that is not a complete one. A refused or broken answer can look like any other, tool calls included, so
// the promise tested here is: nothing of it is run, nothing of it is passed off as an answer, and the user is told.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as context from '../src/conversation/context.ts';
import { readOutcome, type Outcome } from '../src/conversation/outcome.ts';
import { isDeclined } from '../src/conversation/thinking.ts';
import { messageBody } from '../src/providers/anthropic/request.ts';
import { switchHelps } from '../public/logic/turns.ts';
import type { ContentBlock, MessageResult, StopReason } from '../src/types.ts';
import { appFixture, defaultModel, textResponse, toolResponse, turn, usage, loosely } from './support/app.ts';
import { fuzz, type Random } from './support/random.ts';

const text = (value: string): ContentBlock => ({ type: 'text', text: value });
const call = (id: string, name = 'create_file', input = { path: 'new.txt', content: 'x' }): ContentBlock => ({
  type: 'tool_use',
  id,
  name,
  input
});
const refusal = { explanation: 'It could enable harm.' };
const refused = (content: ContentBlock[] = [], more = {}): any => ({ content, usage, stop_reason: 'refusal', refusal, ...more });
const exists = (file: string) =>
  fs.access(file).then(
    () => true,
    () => false
  );
const lastText = (app: any, session: { id: string }) => app.store.messages.of(session.id).at(-1).content.at(-1).text;

test('every way an answer can end says what may be kept, what may run, and what the user has to know', () => {
  const read = (stop_reason: StopReason | null, content = [text('Some text.'), call('a')], more = {}) => {
    const { state, calls, dropped, problem } = readOutcome({ content, usage, stop_reason, ...more }, 'Claude');
    return [state, calls.length, dropped, problem];
  };
  assert.deepEqual(read('tool_use'), ['complete', 1, [], '']);
  assert.deepEqual(read('end_turn', [text('Done.')]), ['complete', 0, [], '']);
  assert.deepEqual(read('end_turn', []), ['complete', 0, [], 'Claude finished without writing an answer.']);
  assert.deepEqual(read('pause_turn', [text('Searching.')]), ['complete', 0, [], '']);
  assert.deepEqual(read('pause_turn', []), ['complete', 0, [], '']);
  assert.deepEqual(read('refusal', undefined, { refusal }), [
    'discarded',
    0,
    ['create_file'],
    'Claude declined this request. The reason given: It could enable harm.'
  ]);
  assert.deepEqual(read('refusal'), ['discarded', 0, ['create_file'], 'Claude declined this request and gave no reason.']);
  assert.equal(read('invalid')[0], 'discarded');
  // A call that was complete before the limit is a real one. The one that was cut off is not.
  assert.deepEqual(read('max_tokens').slice(0, 3), ['cut', 1, []]);
  assert.deepEqual(read('max_tokens', undefined, { discarded: ['edit_file'] }).slice(0, 3), ['cut', 1, ['edit_file']]);
  assert.match(String(read('max_tokens', [])[3]), /before Claude produced an answer/);
  assert.deepEqual(read('context_full').slice(0, 3), ['cut', 0, ['create_file']]);
  assert.match(String(read('context_full')[3]), /context window.*tool calls were not run/);
  // A reason from the future: the text is shown, and nothing is run on a guess.
  assert.deepEqual(read(null).slice(0, 3), ['cut', 0, ['create_file']]);
});

test('whatever an answer contains, nothing runs unless the model asked for it with an answer that counts', async () => {
  const reasons = ['end_turn', 'tool_use', 'max_tokens', 'pause_turn', 'refusal', 'context_full', 'invalid', null] as const;
  const block = (random: Random): ContentBlock =>
    random.pick<() => ContentBlock>([
      () => text(random.pick(['', ' ', 'Text.'])),
      () => call(`c${random.between(1, 9)}`, random.pick(['create_file', 'run_command'])),
      () => ({ type: 'thinking', thinking: '', signature: 'sig' }),
      () => ({ type: 'server_tool_use', id: 's', name: 'web_search', input: {} })
    ])();
  const check = (read: (result: MessageResult, assistant: string) => Outcome) =>
    fuzz(random => {
      const result: MessageResult = {
        usage,
        stop_reason: random.pick(reasons),
        content: Array.from({ length: random.between(0, 5) }, () => block(random)),
        ...(random.between(0, 2) ? {} : { discarded: ['edit_file'] })
      };
      const before = structuredClone(result);
      const { state, content, calls, dropped, problem, text: written } = read(result, 'Claude');
      const asked = result.content.filter(item => item.type === 'tool_use');
      assert.deepEqual(result, before);
      assert.ok(!calls.length || result.stop_reason === 'tool_use' || result.stop_reason === 'max_tokens', 'a call would run');
      // Every call either runs or is named as left out, and the conversation keeps only the ones that run.
      assert.equal(calls.length + dropped.length, asked.length + (result.discarded?.length ?? 0));
      assert.deepEqual(
        content.filter(item => item.type === 'tool_use'),
        calls
      );
      if (state === 'discarded') assert.deepEqual([content, written], [[], '']);
      const wordless = result.stop_reason === 'end_turn' && !written;
      assert.equal(problem === '', state === 'complete' && !dropped.length && !wordless);
    });
  await check(readOutcome);
  // The same check notices a reader that goes by the content alone.
  await assert.rejects(
    check((result, assistant) => ({
      ...readOutcome(result, assistant),
      content: result.content,
      calls: result.content.filter(item => item.type === 'tool_use')
    })),
    /a call would run/
  );
});

test('a refusal after a complete tool call writes no file, stays visible, and is not sent to a model again', async t => {
  const app = await appFixture(t);
  const file = path.join(app.root, 'new.txt');
  await app.request('/api/settings', { autoApprove: 'edits' });
  const session = await app.create('code');
  const answer = [text('Writing it now.'), call('w1')];
  app.queue.push(refused(answer));
  const events = await turn(app, session, { text: 'Write the file' });
  assert.ok(!events.some(event => event.type === 'error'));
  assert.equal(await exists(file), false);
  assert.equal(app.store.actions.of(session.id).length, 0);
  assert.equal(app.requests(), 1);
  // What the user finds in the conversation, also after a reload: the reason, and what to do.
  const [, note] = app.store.messages.of(session.id);
  assert.match(
    note.content[0].text,
    /^\[Claude declined this request\. The reason given: It could enable harm\. .*Ask another model, or edit your message\.\]$/
  );
  assert.ok(!JSON.stringify(app.store.messages.of(session.id)).includes('Writing it now'));
  // It was billed, and the ledger says for what.
  const [row] = app.store.spending.ledger(session.id);
  assert.ok(row.cost > 0);
  assert.equal(row.estimated, 0);
  assert.equal(row.note, 'Declined by the model');

  // The next request holds what the user wrote, and not a word about the refusal. A copy of the conversation behaves the same.
  await turn(app, session, { text: 'And now?' });
  assert.deepEqual(
    app.bodies.at(-1).messages.map(message => message.role),
    ['user', 'user']
  );
  assert.ok(!JSON.stringify(app.bodies.at(-1).messages).includes('declined'));
  const copy = await (
    await app.request(`/api/sessions/${session.id}/fork`, { messageId: app.store.messages.of(session.id).at(-1).id })
  ).json();
  assert.equal(app.store.messages.of(copy.id).length, 4);
  assert.equal(loosely(context).sharedMessages(app.store, copy.id).length, 3);

  // The same answer, when the model stands behind it, does write the file.
  app.queue.push({ content: answer, usage, stop_reason: 'tool_use' });
  await turn(app, session, { text: 'Write it after all' });
  assert.equal(await fs.readFile(file, 'utf8'), 'x');
});

test('after a refusal, Retry asks another model the same question', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  app.queue.push(refused([], { cost: 0 }));
  await turn(app, session, { text: 'A question' });
  assert.match(lastText(app, session), /This request was not charged\.\]$/);
  const [row] = app.store.spending.ledger(session.id);
  assert.equal(row.cost, 0);
  assert.equal(row.note, 'Declined by the model, not charged');
  await app.request(`/api/sessions/${session.id}`, { model: 'claude-opus-5-5' }, { method: 'PATCH' });
  app.queue.push(textResponse('The answer.'));
  await turn(app, session, { retry: true });
  assert.equal(app.bodies.at(-1).model, 'claude-opus-5-5');
  assert.deepEqual(app.bodies.at(-1).messages, [{ role: 'user', content: [text('A question')] }]);
  assert.equal(app.store.messages.of(session.id).length, 2);
  assert.equal(lastText(app, session), 'The answer.');
});

test('an answer without a word says so in the conversation, where it stays, and the turn can be repeated', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  app.queue.push({ content: [{ type: 'thinking', thinking: 'What now?' }], usage, stop_reason: 'end_turn' });
  const events = await turn(app, session, { text: 'A question' });
  assert.ok(!events.some(event => event.type === 'notice' || event.type === 'error'));
  assert.match(lastText(app, session), /^\[Claude finished without writing an answer\. Press Retry/);
  app.queue.push(textResponse('The answer.'));
  await turn(app, session, { retry: true });
  assert.equal(app.store.messages.of(session.id).length, 2);
  assert.equal(lastText(app, session), 'The answer.');
});

test('a full context window keeps the text, runs none of the calls, and says how to go on', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  await app.request('/api/settings', { autoApprove: 'edits' });
  app.queue.push({ content: [text('First part.'), call('w1')], usage, stop_reason: 'context_full' });
  const events = await turn(app, session, { text: 'Go' });
  assert.match(events.find(event => event.type === 'notice')!.data.text, /filled the model's context window.*not run\. Press Compact/);
  assert.equal(app.requests(), 1);
  assert.equal(await exists(path.join(app.root, 'new.txt')), false);
  assert.deepEqual(
    app.store.messages.of(session.id)[1].content.map(block => block.type),
    ['text', 'text']
  );
});

test('an explorer that declines or runs out of room says so to the model that sent it', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  const report = async (answer: any) => {
    app.queue.push(toolResponse('explore', { question: 'Where is it?' }, 'm1'), answer, textResponse('Understood.'));
    await turn(app, session, { text: 'Look' });
    const { content, is_error } = app.bodies.at(-1).messages.at(-1).content[0];
    return { content, is_error };
  };
  const declined = await report(refused([text('Half a report'), call('e1', 'read_file')]));
  assert.equal(declined.is_error, true);
  assert.match(declined.content, /no report\. Claude declined this request/);
  assert.ok(!declined.content.includes('Half a report'));
  const cut = await report({ content: [text('Half a report')], usage, stop_reason: 'max_tokens' });
  assert.equal(cut.is_error, undefined);
  assert.match(cut.content, /Half a report\n\[The output token limit was reached, so the answer is cut off\.\]/);
  assert.equal(app.bodies.find(body => body.model !== defaultModel).maxTokens, 16000);
});

test('an explorer that has read a lot is told to write its report', async t => {
  let size = 1000;
  const app = await appFixture(t, { count: async () => size });
  const session = await app.create('code');
  app.queue.push(
    toolResponse('explore', { question: 'Where is it?' }, 'm1'),
    toolResponse('list_files', {}, 'e1'),
    () => {
      size = 95000;
      return toolResponse('list_files', {}, 'e2');
    },
    toolResponse('list_files', {}, 'e3'),
    toolResponse('list_files', {}, 'e4'),
    textResponse('Understood.')
  );
  await turn(app, session, { text: 'Look' });
  const asked = app.bodies
    .filter(body => body.model !== defaultModel)
    .map(body => JSON.stringify(body.messages.at(-1)).includes('This is your last step'));
  assert.deepEqual(asked, [false, false, false, true]);
  assert.match(app.bodies.at(-1).messages.at(-1).content[0].content, /used all its steps before finishing; this report may be incomplete/);
});

test('after a refusal another model goes on with the same messages, and the work that was done stays', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  const file = path.join(app.root, 'new.txt');
  await app.request('/api/settings', { autoApprove: 'edits' });
  // Nothing to go on with as long as every message has an answer.
  await turn(app, session, { text: 'Hello' });
  assert.equal((await app.request(`/api/sessions/${session.id}/run`, { resume: true })).status, 409);
  app.queue.push({ content: [call('w1')], usage, stop_reason: 'tool_use' }, refused([]));
  await turn(app, session, { text: 'Write the file, then go on' });
  assert.equal(await fs.readFile(file, 'utf8'), 'x');
  const before = app.store.messages.of(session.id);
  assert.match(before.at(-1).ctx, /^claude-[\w-]+\|[\w,-]*\|declined$/);

  await app.request(`/api/sessions/${session.id}`, { model: 'claude-sonnet-5-5' }, { method: 'PATCH' });
  await turn(app, session, { resume: true });
  const request = app.bodies.at(-1);
  assert.equal(request.model, 'claude-sonnet-5-5');
  assert.deepEqual(
    request.messages.slice(-2).map(message => message.content.at(-1).type),
    ['tool_use', 'tool_result']
  );
  assert.ok(!JSON.stringify(request.messages).includes('declined'));
  const after = app.store.messages.of(session.id);
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(after.length, before.length + 1);
  assert.equal(after.at(-1).content[0].text, 'Answer.');
});

test('another model is offered only where it helps', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  for (const [answer, ending] of [
    [{ ...refused([]), refusal: { rephrase: true } }, '|stay|declined'],
    [{ content: [text('{')], usage, stop_reason: 'invalid' }, '|stay|declined'],
    [refused([]), '|declined']
  ] as const) {
    app.queue.push(answer);
    await turn(app, session, { text: 'Hello' });
    const { ctx } = app.store.messages.of(session.id).at(-1);
    assert.ok(ctx.endsWith(ending));
    assert.equal(ctx.includes('stay'), ending.includes('stay'));
    assert.equal(isDeclined({ ctx }), true);
    assert.equal(switchHelps({ ctx }), !ending.includes('stay'));
  }
});

test('a summary that was declined or cut off replaces nothing', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  await app.request('/api/settings', { maxTokens: 2000 });
  for (const question of ['One', 'Two', 'Three']) await turn(app, session, { text: question });
  const compact = () => app.request(`/api/sessions/${session.id}/compact`, {});
  for (const [answer, reason] of [
    [refused([text('A summary')]), /Claude declined this request/],
    [{ content: [text('A summ')], usage, stop_reason: 'max_tokens' }, /limit was reached/],
    [{ content: [], usage, stop_reason: 'end_turn' }, /without writing an answer/]
  ] as const) {
    app.queue.push(answer);
    const response = await compact();
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, reason);
    assert.equal(app.store.messages.compaction(session.id), null);
  }
  // The room for a summary does not depend on how long the user wants answers to be.
  assert.equal(app.bodies.at(-1).maxTokens, 16000);
  assert.equal(app.bodies.at(-1).thinking, 'low');
  app.queue.push(textResponse('A summary'));
  assert.equal((await compact()).status, 200);
  assert.equal(app.store.messages.compaction(session.id).summary, 'A summary');
});

test('a file whose review was declined is listed without one, and a review that was cut off says so', async t => {
  let results: any[] = [];
  const app = await appFixture(t, {
    batches: { create: async () => 'msgbatch_1', status: async () => ({ ended: true }), results: async () => results }
  });
  const session = await app.create('code');
  for (const name of ['a.txt', 'b.txt', 'c.txt']) await fs.writeFile(path.join(app.root, name), name);
  assert.equal(
    (await app.request(`/api/sessions/${session.id}/batch`, { instruction: 'Check it', scope: 'filter', filter: '.txt' })).status,
    201
  );
  const tokens = { input_tokens: 1000, output_tokens: 200 };
  results = [
    { id: 'f0', result: { content: [text('Looks fine.')], usage: tokens, stop_reason: 'end_turn' } },
    { id: 'f1', result: refused([], { usage: tokens, cost: 0 }) },
    { id: 'f2', result: { content: [text('The first')], usage: tokens, stop_reason: 'max_tokens' } }
  ];
  await app.pollBatches();
  const report = lastText(app, session);
  assert.match(report, /2 reviewed, 1 without a result/);
  assert.match(report, /## b\.txt\s+No review: Claude declined this request\. The reason given: It could enable harm\.\n/);
  assert.match(report, /## c\.txt\s+The first\s+_The output token limit was reached, so the answer is cut off\._/);
  // Two reviews at half price. The refusal was free.
  assert.ok(Math.abs(app.store.spending.ledger(session.id)[0].cost - 2 * 0.002) < 1e-9);
});

test('a web search that never got its result does not block the conversation', async t => {
  const app = await appFixture(t);
  const session = await app.create();
  await app.request('/api/settings', { webAccess: 'on', maxRounds: 1 });
  const search = (id: string): ContentBlock => ({ type: 'server_tool_use', id, name: 'web_search', input: { query: 'news' } });
  const found: ContentBlock = { type: 'web_search_tool_result', tool_use_id: 'done', content: [] };
  app.queue.push({ content: [search('done'), found, text('Looking.'), search('waiting')], usage, stop_reason: 'pause_turn' });
  await turn(app, session, { text: 'What is new?' });
  await turn(app, session, { text: 'Go on' });
  // The app sends what it has, and the module for Claude leaves out what that API would refuse.
  assert.deepEqual(messageBody(app.bodies.at(-1)).messages[1].content, [search('done'), found, text('Looking.')]);
});
