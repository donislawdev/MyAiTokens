// A conversation with a model that can read little at once: what gives way, and what has to stay.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { summarizeAt } from '../src/conversation/compact.ts';
import { longestTranscript, transcript } from '../src/conversation/context.ts';
import { fitResult, keptResults, makeRoom } from '../src/conversation/old-results.ts';
import type { ApiMessage } from '../src/types.ts';
import { appFixture, defaultModel, listed, loosely, textResponse, toolResponse, turn } from './support/app.ts';
import { fuzz } from './support/random.ts';

const step = (id: string, name: string, content: string): ApiMessage[] => [
  { role: 'assistant', content: [{ type: 'tool_use', id, name, input: { path: `${id}.txt` } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }
];
const resultsOf = (messages: ApiMessage[]) =>
  messages.flatMap(({ content }) => content.flatMap(block => (block.type === 'tool_result' ? [String(block.content)] : [])));
const large = 'x'.repeat(9000);

test('the oldest results give way until there is room, and what the user decided stays', () => {
  const history: ApiMessage[] = [
    { role: 'user', content: [{ type: 'text', text: 'Look at the files.' }] },
    ...step('plan', keptResults[0], large),
    ...step('first', 'read_file', large),
    ...step('small', 'read_file', 'short'),
    ...step('second', 'read_file', large),
    ...step('third', 'read_file', large),
    ...step('newest', 'read_file', large)
  ];
  const before = structuredClone(history);
  assert.equal(makeRoom(history, 17900, { maxInput: 20000 }), 0);
  assert.equal(makeRoom(history, 50000, {}), 0);
  assert.deepEqual(history, before);
  // 18,500 is too much for 20,000. Two results of about 3,000 tokens bring it to 12,000 and a little more, the third one below it.
  assert.equal(makeRoom(history, 17000, { maxInput: 18000 }), 3);
  const [plan, first, small, second, third, newest] = resultsOf(history);
  assert.deepEqual([plan, small, newest], [large, 'short', large]);
  for (const [text, name] of [
    [first, 'first'],
    [second, 'second'],
    [third, 'third']
  ]) {
    assert.match(text, new RegExp(`^\\[Earlier result of read_file .+${name}\\.txt.+9,000 characters.+Run the tool again`));
  }
  // Nothing is left that could go, so whoever asks again does not do it forever.
  assert.equal(makeRoom(history, 17000, { maxInput: 18000 }), 0);
});

test('making room only ever replaces results, whatever the conversation looks like', () =>
  fuzz(random => {
    const history: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'Go' }] }];
    for (let index = random.between(0, 8); index > 0; index--) {
      history.push(...step(`c${index}`, random.pick(['read_file', 'run_command', ...keptResults]), 'y'.repeat(random.between(0, 6000))));
    }
    const before = structuredClone(history);
    const tokens = random.between(0, 40000);
    const maxInput = random.between(1000, 30000);
    const count = makeRoom(history, tokens, { maxInput });
    const [old, now] = [resultsOf(before), resultsOf(history)];
    assert.equal(now.filter((text, index) => text !== old[index]).length, count);
    assert.equal(now.at(-1), old.at(-1));
    assert.ok(tokens > maxInput * 0.9 || count === 0);
    const calls = (messages: ApiMessage[]) => messages.map(({ role, content }) => [role, content.map(block => block.type)]);
    assert.deepEqual(calls(history), calls(before));
  }));

test('one result cannot fill the window, and says that it was cut off', () => {
  assert.equal(fitResult(large, { maxInput: 24576 }, 256000), large);
  const cut = fitResult('z'.repeat(50000), { maxInput: 24576 }, 256000);
  assert.match(cut, /^z{18432}\n\[Cut off here: this result has 50,000 characters, and only the first 18,432 fit\./);
  assert.match(fitResult('z'.repeat(300000), {}, 256000), /only the first 256,000 fit/);
});

test('a summary comes earlier where less fits, and its transcript keeps the beginning and the end', () => {
  const at = (compactAt: number, maxInput?: number) => summarizeAt({ compactAt }, { maxInput });
  assert.deepEqual([at(150000), at(150000, 1000000), at(150000, 24576), at(0, 24576)], [150000, 150000, 18432, 0]);
  const messages: ApiMessage[] = Array.from({ length: 40 }, (_, index) => ({
    role: 'user',
    content: [{ type: 'text', text: `message ${index} ${'w'.repeat(500)}` }]
  }));
  const short = transcript(messages, null, 6000);
  assert.ok(short.length < 6100 && short.length > 5900);
  assert.match(short, /^USER:\nmessage 0 [^]+characters omitted …\][^]+message 39 w+$/);
  assert.equal(transcript(messages, null, longestTranscript), transcript(messages));
});

test('a long turn in a small window goes on with fewer old results, and says so', async t => {
  let largest = 0;
  const app = loosely(
    await appFixture(t, {
      modelList: [listed(defaultModel, { maxInput: 24000, maxOutput: 8000 })],
      count: async (body: any) => {
        const tokens = Math.ceil(JSON.stringify(body.messages).length / 3);
        largest = Math.max(largest, tokens);
        return tokens;
      }
    })
  );
  await app.loadModels();
  const session = await app.create('code');
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  for (const name of names) await fs.writeFile(path.join(app.root, `${name}.txt`), `${name} ${name} ${name} ${name}\n`.repeat(1700));
  app.queue.push(...names.map(name => toolResponse('read_file', { path: `${name}.txt` }, `r-${name}`)), textResponse('Read them all.'));
  const events = await turn(app, session, { text: 'Read everything' });
  assert.ok(!events.some((event: any) => event.type === 'error'));
  assert.ok(events.some((event: any) => event.type === 'notice' && /almost filled what .+ can read at once/.test(event.data.text)));
  assert.equal(app.bodies.length, names.length + 1);
  const sent = app.bodies.map((body: any) => JSON.stringify(body.messages).length / 3);
  assert.ok(Math.max(...sent) <= 24000 * 0.9, `${Math.max(...sent)}`);
  assert.ok(largest > 24000 * 0.9);
  // The newest file is there in full, and the conversation on the screen keeps every one.
  assert.match(JSON.stringify(app.bodies.at(-1).messages.at(-1)), /g g g g/);
  const { messages } = await (await app.request(`/api/sessions/${session.id}`)).json();
  assert.match(JSON.stringify(messages), /a a a a/);
});
