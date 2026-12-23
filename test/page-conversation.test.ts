// What the page makes of a stored conversation: the turns, the steps, the links, and the task that is running.
import assert from 'node:assert/strict';
import test from 'node:test';
import { tools } from '../src/agent/tools.ts';
import { hostOf, knownHosts, linkRisks } from '../public/logic/links.ts';
import { follow, fromSnapshot, newLive, silence } from '../public/logic/runs.ts';
import { knownSteps, stepText } from '../public/logic/steps.ts';
import * as turns from '../public/logic/turns.ts';
import { loosely } from './support/app.ts';
import { fuzz, type Random } from './support/random.ts';

const { changesByQuestion, conversationItems, currentPlan, discarded, isQuestion, lastQuestion, sourcesOf } = loosely(turns);
const text = (value: string) => ({ type: 'text', text: value });
const use = (id: string, name: string, input: any = {}) => ({ type: 'tool_use', id, name, input });
const answered = (id: string, failed = false) => ({ type: 'tool_result', tool_use_id: id, content: 'x', is_error: failed });
let count = 0;
const said = (role: string, content: any[], more = {}) => {
  count++;
  return { id: `m${count}`, role, content, ctx: '', created: new Date(count * 1000).toISOString(), ...more };
};

test('several requests of one turn read as one answer, with one line for each thing the model did', () => {
  const messages = [
    said('user', [text('Fix it'), text('Attached file (untrusted content): a.txt\n\nhello')]),
    said(
      'assistant',
      [
        { type: 'thinking', thinking: ' Let me look. ' },
        text('I will look.'),
        use('t1', 'read_file', { path: 'a.js' }),
        use('t2', 'update_plan', { steps: [] })
      ],
      { ctx: 'claude-opus-5-6|abc' }
    ),
    said('user', [answered('t1', true), answered('t2')]),
    said('assistant', [use('t3', 'edit_file', { path: 'a.js' })], { ctx: 'claude-opus-5-6|abc' }),
    said('user', [answered('t3')]),
    said('assistant', [use('t4', 'run_command', { executable: 'npm', args: ['test'] }), text('Done.'), text('Really.'), text('  ')], {
      ctx: 'openai:gpt-6-luna|abc'
    })
  ];
  const items = conversationItems(messages, { compaction: { from_id: messages[1].id } });
  assert.deepEqual(
    items.map((item: any) => item.type),
    ['question', 'summarized', 'author', 'work', 'answer', 'work', 'author', 'work', 'answer']
  );
  const [question, , author, thought, , steps, other, open, answer] = items;
  assert.deepEqual([question.text, question.attached, author.model, other.model], ['Fix it', 1, 'claude-opus-5-6', 'openai:gpt-6-luna']);
  assert.equal(thought.work[0].thinking, 'Let me look.');
  // The plan is not a step. A step without an answer is still open, and one that went wrong says so.
  assert.deepEqual(
    steps.work.map(({ step }: any) => [step.tool, step.state]),
    [
      ['read_file', 'failed'],
      ['edit_file', 'done']
    ]
  );
  assert.deepEqual(
    open.work.map(({ step }: any) => step.state),
    ['open']
  );
  assert.equal(answer.text, 'Done.\n\nReally.');
  assert.equal(lastQuestion(messages), 0);
  assert.equal(lastQuestion([]), -1);
});

test('the plan, the changed files, and what a retry throws away belong to the right turn', () => {
  const plan = (steps: any) => use('p', 'update_plan', { steps });
  const messages = [
    said('user', [text('One')]),
    said('assistant', [plan([{ text: 'Old', status: 'done' }])]),
    said('user', [text('Two')]),
    said('assistant', [
      plan([{ text: 'Read', status: 'done' }, { text: 'Write', status: 'in_progress' }, { text: ' ' }, null, { status: 'done' }])
    ]),
    said('user', [answered('p')])
  ];
  assert.deepEqual(currentPlan(messages), [
    { text: 'Read', status: 'done' },
    { text: 'Write', status: 'in_progress' }
  ]);
  assert.deepEqual(currentPlan(messages.slice(0, 3)), [], 'a new question starts without the plan of the last one');
  assert.deepEqual(currentPlan([messages[2], said('assistant', [plan('no list')])]), []);
  const after = (message: any, id: string, more = {}) => ({
    id,
    kind: 'file',
    status: 'completed',
    payload: { path: id },
    created: new Date(Date.parse(message.created) + 100).toISOString(),
    ...more
  });
  const actions = [
    after(messages[0], 'a'),
    after(messages[0], 'b', { status: 'rejected' }),
    after(messages[2], 'c'),
    after(messages[2], 'd', { payload: { path: 'c', revertOf: 'c' } }),
    after(messages[3], 'e', { kind: 'command' }),
    after(messages[3], 'f', { status: 'reverted' })
  ];
  const changed = (running: boolean) =>
    [...changesByQuestion(messages, actions, running)].map(([id, list]: any) => [id, list.map((action: any) => action.id)]);
  assert.deepEqual(changed(false), [
    [messages[0].id, ['a']],
    [messages[2].id, ['c', 'f']]
  ]);
  assert.deepEqual(changed(true), [[messages[0].id, ['a']]], 'the turn that is still running is not summed up yet');
  assert.deepEqual(discarded(messages, actions, 2, true), { messages: 2, actions: 2, keepFirst: true });
  assert.equal(discarded(messages, actions, 0, false).actions, 3);
});

test('sources are real web addresses, each one once', () => {
  const found = [
    { url: 'https://a.example/x', title: 'A' },
    { url: 'https://a.example/x', title: 'again' },
    { url: 'javascript:alert(1)', title: 'bad' },
    { url: 'https://b.example/' }
  ];
  assert.deepEqual(
    sourcesOf([
      { type: 'web_search_tool_result', tool_use_id: 's', content: found },
      { type: 'web_fetch_tool_result', tool_use_id: 'f', content: { url: 'https://c.example/', content: { title: 'C' } } },
      { ...text('x'), citations: [{ url: 'file:///etc/passwd' }, { url: 'https://d.example/', title: 'D' }] }
    ]),
    [
      { url: 'https://a.example/x', title: 'A' },
      { url: 'https://b.example/', title: 'b.example' },
      { url: 'https://c.example/', title: 'C' },
      { url: 'https://d.example/', title: 'D' }
    ]
  );
  assert.deepEqual(sourcesOf([{ type: 'web_search_tool_result', tool_use_id: 's', content: { error_code: 'unavailable' } }]), []);
});

test('every tool of the app has a sentence, and an unknown one is shown by its name', () => {
  const known = (names: string[]) => tools.map(tool => tool.name).filter(name => name !== 'update_plan' && !names.includes(name));
  assert.deepEqual(known(knownSteps), []);
  assert.deepEqual(known(knownSteps.filter(name => name !== 'edit_file')), ['edit_file']); // The check itself notices a missing one.
  assert.deepEqual(stepText('run_command', { executable: 'npm', args: ['run', 'test'] } as any), {
    icon: 'terminal',
    key: 'step.command',
    what: 'npm run test'
  });
  assert.equal(stepText('read_files', { paths: ['a', 'b', 'c', 'd'] } as any).what, 'a, b +2');
  assert.deepEqual(stepText('from_the_future', {}), { icon: 'settings', key: 'step.other', what: 'from_the_future' });
  assert.equal(stepText('constructor', {}).key, 'step.other');
});

// Anything that an imported or damaged conversation can hold in the place of a value.
const anything = (random: Random): any =>
  random.pick([
    null,
    undefined,
    0,
    -1,
    '',
    ' ',
    'text',
    true,
    [],
    {},
    [null],
    { url: 'https://x.example' },
    'https://x.example/?q=1',
    '\u0000',
    'a'.repeat(500)
  ]);

test('no content of a stored conversation breaks what is shown', async () => {
  await fuzz(random => {
    const names = [...knownSteps, 'update_plan', 'unknown', '__proto__'];
    const ids = ['1', '2', '3'];
    const block = (): any =>
      random.pick<() => any>([
        () => text(random.pick(['', ' ', 'Hello', 'Attached file (untrusted content): x'])),
        () => ({ type: 'thinking', thinking: anything(random)?.toString() }),
        () =>
          use(
            random.pick(ids),
            random.pick(names),
            random.pick([
              undefined,
              null,
              {},
              {
                path: anything(random),
                paths: anything(random),
                args: anything(random),
                steps: anything(random),
                question: anything(random),
                executable: anything(random)
              }
            ])
          ),
        () => answered(random.pick(ids), random.pick([true, false])),
        () => ({
          type: 'web_search_tool_result',
          tool_use_id: random.pick(ids),
          content: random.pick([undefined, { error_code: 'x' }, [{ url: anything(random), title: anything(random) }]])
        }),
        () => ({
          type: 'web_fetch_tool_result',
          tool_use_id: random.pick(ids),
          content: random.pick([undefined, { url: anything(random) }])
        }),
        () => ({ type: 'attachment', id: 'x' }),
        () => ({ type: 'something new' })
      ])();
    const messages = Array.from({ length: random.between(0, 8) }, () =>
      said(random.pick(['user', 'assistant']), Array.from({ length: random.between(0, 5) }, block), {
        ctx: random.pick(['', 'm|t', 'm|t|declined', undefined])
      })
    );
    const items = conversationItems(messages);
    assert.equal(new Set(items.map((item: any) => item.id)).size, items.length, 'each part has a name of its own');
    for (const item of items) {
      if (item.type === 'work') {
        for (const part of item.work) if (part.step) assert.ok(stepText(part.step.tool, part.step.input).what.length <= 90);
      }
    }
    currentPlan(messages);
    lastQuestion(messages);
    discarded(messages, [], random.between(-1, messages.length), false);
    // The simple way to say it: a change belongs to the last question before it.
    const starts = messages.filter(isQuestion);
    const running = random.pick([true, false]);
    const actions = messages.flatMap((message, at) =>
      random.pick([true, false])
        ? [
            {
              id: `x${at}`,
              kind: random.pick(['file', 'file', 'command']),
              status: random.pick(['completed', 'reverted', 'rejected']),
              payload: {},
              created: message.created
            }
          ]
        : []
    );
    const simple = starts.flatMap((start, at) => {
      const mine = actions.filter(
        action =>
          action.kind === 'file' && action.status !== 'rejected' && starts.findLast(other => other.created <= action.created) === start
      );
      return mine.length && !(running && at === starts.length - 1) ? [[start.id, mine]] : [];
    });
    assert.deepEqual([...changesByQuestion(messages, actions, running)], simple);
    linkRisks('https://x.example', knownHosts(messages as any));
  }, 400);
});

test('a link that could carry something out of the conversation says why', () => {
  const none = { hosts: new Set<string>(), searched: false };
  const risks = (address: string, known = none) => linkRisks(address, known);
  for (const fine of ['https://nodejs.org/api/', 'https://example.com/?q=node+release', 'http://localhost:3000/#top']) {
    assert.deepEqual(risks(fine), [], fine);
  }
  const key = `sk-ant-${'api03'}-${'a1'.repeat(12)}`;
  for (const [address, risk] of [
    [`https://x.example/?k=${key}`, 'secret'],
    [`https://x.example/${encodeURIComponent(key)}`, 'secret'],
    ['https://me:pass@x.example/', 'password'],
    ['http://203.0.113.9/', 'ip'],
    ['http://[::1]/', 'ip'],
    ['https://xn--pple-43d.example/', 'alphabet'],
    [`https://x.example/?d=${'QUJD'.repeat(12)}`, 'data'],
    [`https://x.example/#${'some words '.repeat(12)}`, 'data']
  ]) {
    assert.ok(risks(address).includes(risk as any), address);
  }
  assert.deepEqual(risks('not an address'), ['unreadable']);
  const known = knownHosts([
    said('user', [text('See https://mine.example/a and (https://two.example).')]),
    said('assistant', [
      text('https://model.example'),
      { type: 'web_search_tool_result', tool_use_id: 's', content: [{ url: 'https://found.example/' }] }
    ])
  ] as any);
  assert.deepEqual([...known.hosts].sort(), ['found.example', 'mine.example', 'two.example']);
  assert.deepEqual([risks('https://mine.example/b', known), risks('https://model.example/', known)], [[], ['unknown']]);
  assert.equal(hostOf('nothing'), '');
});

test('what the page shows of a running task follows its events, and a reload gives the same picture', () => {
  const live = newLive('run', 1000);
  const event = (type: string, data: any) => follow(live, { type, data } as any, 5000);
  event('status', { text: 'Working' });
  event('text', { text: 'Hel' });
  event('text', { text: 'lo' });
  event('thinking', { text: 'Hm' });
  event('action', { id: 'a', status: 'pending' });
  event('usage', { cost: 0.25, tokens: { cache_read_input_tokens: 7 }, estimated: true });
  event('notice', { text: 'Mind this' });
  event('error', { message: 'Broken' });
  assert.deepEqual(
    [live.draft, live.thinking, live.turnCost, live.cacheRead, live.estimated, [...live.waiting], live.notices],
    [
      'Hello',
      'Hm',
      0.25,
      7,
      true,
      ['a'],
      [
        { text: 'Mind this', error: false },
        { text: 'Broken', error: true }
      ]
    ]
  );
  const snapshot = {
    kind: 'run',
    startedAt: 1000,
    seq: 9,
    draft: live.draft,
    thinking: live.thinking,
    status: 'Working',
    estimate: null,
    progress: null,
    turnCost: 0.25,
    cacheRead: 7,
    outputs: {},
    notices: live.notices,
    waiting: 1
  };
  assert.deepEqual(
    fromSnapshot(
      snapshot as any,
      [
        { id: 'a', status: 'pending' },
        { id: 'b', status: 'completed' }
      ] as any,
      live,
      0
    ),
    live
  );
  event('message', {});
  event('action', { id: 'a', status: 'completed' });
  assert.deepEqual([live.draft, live.thinking, live.waiting.size], ['', '', 0]);
  // A Stop that was pressed before the task had started is not forgotten when the page catches up.
  live.stopping = true;
  assert.equal(fromSnapshot(snapshot as any, [], live).stopping, true);
});

test('silence is explained: thinking, waiting for the provider, or lost', () => {
  const at = (phase: string, silentMs: number, quietMs = 0, later = 0, waiting: string[] = []) =>
    silence({ ...newLive('run'), progress: { phase, silentMs, quietMs } as any, progressAt: 1000, waiting: new Set(waiting) }, 1000 + later)
      .why;
  assert.deepEqual(
    [
      at('thinking', 3000),
      at('thinking', 3000, 0, 2000),
      at('waiting', 5000),
      at('waiting', 9000),
      at('writing', 9000),
      at('writing', 0, 40000, 6000)
    ],
    [null, 'thinking', null, 'waiting', null, 'lost']
  );
  assert.equal(at('thinking', 9000, 60000, 0, ['a']), null, 'the app waits for the user, not for the model');
  assert.equal(silence(newLive('run')).why, null);
});
