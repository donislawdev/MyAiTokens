// The smaller rules of the page: settings, models and prices, attachments, paths, and the list of conversations.
import assert from 'node:assert/strict';
import test from 'node:test';
import { attachmentKind, attachmentLimits, attachmentProblem, messageLimit, readText } from '../public/logic/attachments.ts';
import { allTags, groupsOf, inShownOrder, recentProjects } from '../public/logic/groups.ts';
import * as models from '../public/logic/models.ts';
import { baseName, pathParts } from '../public/logic/paths.ts';
import { checkNumber, Edits, numberRules, readNumber, textLimits, type NumberSetting } from '../public/logic/settings-form.ts';
import { budgetTime, rowKind } from '../public/logic/usage.ts';
import { usageCsv } from '../src/costs/stats.ts';
import { defaults } from '../src/data/default-settings.ts';
import { mediaLimits } from '../src/media.ts';
import { allowedPath } from '../src/project/paths.ts';
import { describeModel, providers } from '../src/providers/registry.ts';
import * as message from '../src/server/message.ts';
import { validateSettings } from '../src/server/settings.ts';
import type { SessionSummary, Settings } from '../src/types.ts';
import { loosely } from './support/app.ts';
import { fuzz } from './support/random.ts';

const { afterRefusal, budgetUse, contextUse, modelGroups, modelInfo, priceOf, providerOf, thinkingOf } = loosely(models);
const accepted = (change: Partial<Settings>) => {
  try {
    validateSettings(change as any, defaults);
    return true;
  } catch {
    return false;
  }
};

test('numbers are read the way people write them', () => {
  for (const [text, value] of [
    ['1000.5', 1000.5],
    ['1 000,5', 1000.5],
    ['1,000.5', 1000.5],
    ['1,000', 1000],
    ['0,125', 0.125],
    ['12,5', 12.5],
    ['1,000,000', 1e6],
    [' 7 ', 7],
    ['.5', 0.5],
    ['-3', -3]
  ] as const) {
    assert.equal(readNumber(text), value, text);
  }
  for (const text of ['', ' ', 'ten', '1e5', '1.2.3', '1,2,3', '0x10', '--1', 'Infinity', 'NaN', '5 USD']) {
    assert.equal(readNumber(text), null, text);
  }
});

test('the page accepts exactly the numbers that the server accepts', async () => {
  const agree = (rules: Record<string, any>) =>
    fuzz(random => {
      const key = random.pick(Object.keys(rules)) as NumberSetting;
      const { min, max } = rules[key];
      const value = random.pick([
        min,
        max,
        min - 1,
        max + 1,
        min + 0.5,
        max - 0.5,
        random.between(Math.ceil(min), max),
        random.next() * max,
        0,
        -1,
        min / 2
      ]);
      assert.equal(
        typeof checkNumber(rules[key], value.toFixed(6)) === 'number',
        accepted({ [key]: Number(value.toFixed(6)) }),
        `${key} ${value}`
      );
    }, 600);
  await agree(numberRules);
  // The check itself notices when the two do not agree.
  await assert.rejects(agree({ ...numberRules, maxRounds: { min: 1, max: 500, whole: true } }), /maxRounds/);
  for (const [key, long] of [
    ['systemPrompt', textLimits.systemPrompt],
    ['projectNotes', textLimits.notes]
  ] as const) {
    const of = (length: number) => ({ [key]: key === 'projectNotes' ? { 'C:\\x': 'n'.repeat(length) } : 'n'.repeat(length) });
    assert.deepEqual([accepted(of(long)), accepted(of(long + 1))], [true, false], key);
  }
  const template = (name: number, text: number, many = 1) =>
    accepted({ templates: Array.from({ length: many }, () => ({ name: 'n'.repeat(name), text: 't'.repeat(text) })) });
  assert.deepEqual(
    [
      template(textLimits.templateName, textLimits.templateText, textLimits.templates),
      template(textLimits.templateName + 1, 1),
      template(1, textLimits.templateText + 1),
      template(1, 1, textLimits.templates + 1)
    ],
    [true, false, false, false]
  );
});

test('settings remember what was typed, send only what changed, and name what is wrong', () => {
  const edits = new Edits(() => defaults);
  assert.deepEqual([edits.changed, edits.toSave()], [false, {}]);
  edits.setNumber('budget', '12,50');
  edits.set('webAccess', 'on');
  assert.deepEqual(edits.toSave(), { budget: 12.5, webAccess: 'on' });
  edits.setNumber('budget', String(defaults.budget));
  edits.set('webAccess', defaults.webAccess);
  assert.equal(edits.changed, false, 'back to the saved value is no change');
  edits.setNumber('maxRounds', '2.5');
  assert.deepEqual([edits.numberText('maxRounds'), edits.changed, edits.toSave()], ['2.5', true, {}]);
  assert.deepEqual([...edits.problems()], [['maxRounds', { kind: 'whole', min: 1, max: 200 }]]);
  edits.setPrice('model-a', { input: '1', output: '' });
  assert.deepEqual(
    [edits.brokenPrice, edits.priceTexts('model-a'), edits.problems().get('priceOverrides')],
    ['model-a', { input: '1', output: '' }, { kind: 'prices' }]
  );
  edits.setPrice('model-a', { input: '1', output: '2,5' });
  assert.deepEqual([edits.brokenPrice, edits.toSave().priceOverrides], [undefined, { 'model-a': { input: 1, output: 2.5 } }]);
  edits.set('templates', [{ name: ' ', text: 'x' }]);
  assert.equal(edits.problems().get('templates')?.kind, 'template');
  edits.clear();
  assert.deepEqual([edits.changed, edits.problems().size], [false, 0]);
  // What a running task would not notice waits until it is over.
  edits.set('systemPrompt', 'Be brief.');
  assert.equal(edits.waitsForTasks, false);
  edits.set('webAccess', 'on');
  assert.equal(edits.waitsForTasks, true);
});

test('typing anything into a number field saves a valid number or nothing', async () => {
  await fuzz(random => {
    const edits = new Edits(() => defaults);
    const key = random.pick(Object.keys(numberRules)) as NumberSetting;
    const typed = Array.from({ length: random.between(0, 8) }, () => random.pick([..."0123456789.,- _'eE+$", '\u00a0', '\u0661'])).join('');
    edits.setNumber(key, typed);
    const saved = edits.toSave();
    assert.ok(accepted(saved), `${key}: ${JSON.stringify(typed)} gave ${JSON.stringify(saved)}`);
    assert.equal(edits.problems().has(key), typeof checkNumber(numberRules[key], typed) !== 'number');
  }, 500);
});

const provider = (id: string, configured = true) => ({ id, configured }) as any;
const app = (more = {}) =>
  ({
    providers: [provider('anthropic'), provider('openai', false)],
    models: [describeModel('claude-opus-5-6')],
    catalogue: ['claude-opus-5-6', 'claude-sonnet-5-6', 'openai:gpt-6-luna'].map(describeModel),
    prices: { 'claude-opus-5-6': { input: 4, output: 20 }, 'openai:gpt-6-luna': { input: 1, output: 2 } },
    settings: { priceOverrides: {} },
    ...more
  }) as any;

test('a model is found with its provider, its price, and its levels of thinking', () => {
  assert.deepEqual(
    [providerOf(app(), 'claude-opus-5-6').id, providerOf(app(), 'openai:gpt-6-luna').id, providerOf(app(), 'nobody:x')],
    ['anthropic', 'openai', null]
  );
  assert.deepEqual(
    [priceOf(app(), 'claude-opus-5-6-20261201').input, priceOf(app(), 'claude-opus-5-6-fast'), priceOf(app(), 'constructor')],
    [4, null, null]
  );
  assert.equal(priceOf(app({ settings: { priceOverrides: { 'claude-opus-5-6': { input: 9, output: 9 } } } }), 'claude-opus-5-6').input, 9);
  assert.deepEqual([modelInfo(app(), 'openai:brand-new').name, modelInfo(app(), 'openai:brand-new').thinking.known], ['brand-new', false]);
  assert.equal(thinkingOf(app(), 'claude-opus-5-6', 'off').level, 'auto', 'a level that this model does not have counts as automatic');
  const note = (thinking: any) => thinkingOf({ catalogue: [{ id: 'm', name: 'm', thinking }] }, 'm', 'auto').note;
  assert.deepEqual(
    [
      { known: false, levels: ['auto'] },
      { known: true, levels: ['auto'] },
      { known: true, levels: ['auto', 'low', 'high'] },
      { known: true, levels: ['auto', 'low', 'off'] },
      { known: true, levels: ['auto', 'low', 'off'], minimumOutput: 2048 }
    ].map(note),
    ['unknown', 'none', 'always', undefined, 'budget'],
    'a model that cannot think is not said to think always'
  );
  const listed = (options: any) =>
    modelGroups(app(), options).map(({ provider: { id }, models: list }: any) => [id, list.map((model: any) => model.id)]);
  assert.deepEqual(listed({}), [['anthropic', ['claude-opus-5-6']]]);
  assert.deepEqual(
    listed({ also: 'openai:gone' }),
    [
      ['anthropic', ['claude-opus-5-6']],
      ['openai', ['openai:gone']]
    ],
    'the model in use is always on the list'
  );
  assert.deepEqual(listed({ all: true })[1], ['openai', ['openai:gpt-6-luna']]);
});

test('after a refusal only a model that the same key can use is offered, the one its provider names or one that costs no more', () => {
  const rate = (input: number, output: number) => ({ input, output });
  const model = (id: string, more = {}) => ({ id, name: id, thinking: { known: true, levels: ['auto'] }, ...more });
  const catalogue = [
    model('one', { afterRefusal: ['two', 'three'] }),
    model('two'),
    model('three'),
    model('b:big'),
    model('b:pro'),
    model('b:small'),
    model('b:free'),
    model('c:only')
  ];
  const prices = {
    one: rate(1, 1),
    two: rate(9, 9),
    three: rate(1, 1),
    'b:big': rate(4, 20),
    'b:pro': rate(30, 180),
    'b:small': rate(1, 5),
    'c:only': rate(1, 1)
  };
  const offered = (id: string, usable = catalogue.map(item => item.id)) =>
    afterRefusal(
      {
        catalogue,
        prices,
        settings: {},
        models: catalogue.filter(item => usable.includes(item.id)),
        providers: ['a', 'b', 'c'].map(name => ({ id: name, configured: true }))
      },
      id
    )?.id ?? null;
  assert.deepEqual([offered('one'), offered('one', ['one', 'three', 'b:big']), offered('one', ['one', 'b:big'])], ['two', 'three', null]);
  assert.deepEqual(
    [offered('b:big'), offered('b:small'), offered('b:pro'), offered('c:only'), offered('b:unknown')],
    ['b:small', null, 'b:big', null, null]
  );
  // Every name in the bundled lists is a model that this app knows.
  const named = providers.flatMap(provider =>
    provider.modelIds.flatMap(id => (provider.describe(id).afterRefusal ?? []).map(other => [provider, id, other] as const))
  );
  assert.ok(named.length > 10);
  for (const [provider, id, other] of named) assert.ok(provider.modelIds.includes(other) && other !== id, `${id} names ${other}`);
});

test('the bars for the context and the budget warn in time', () => {
  const context = (tokens: number, writing = 0) => contextUse({ maxInput: 1000 }, tokens, writing).level;
  assert.deepEqual([context(599), context(600), context(500, 100), context(850)], ['', 'warn', 'warn', 'bad']);
  assert.equal(contextUse({}, 1).assumed, true);
  const budget = (spent: number, more = {}) => budgetUse({ spent, settings: { budget: 10, externalSpend: 1, budgetAlert: 50, ...more } });
  assert.deepEqual([budget(3).level, budget(4).level, budget(8.5).level, budget(4, { budgetAlert: 0 }).level], ['', 'warn', 'bad', '']);
  assert.deepEqual([budget(3).left, budget(20).left], [6, 0]);
});

test('the page refuses the same attachments as the server', () => {
  const file = (name: string, size = 10, type = '') => ({ name, size, type });
  const { files, image, pdf, media, text, texts } = attachmentLimits;
  assert.deepEqual([files, image, pdf, media], [mediaLimits.count, mediaLimits.image, mediaLimits.pdf, mediaLimits.total]);
  assert.deepEqual(
    [
      attachmentKind(file('a.PDF')),
      attachmentKind(file('a.jpeg')),
      attachmentKind(file('a', 1, 'image/webp')),
      attachmentKind(file('a.svg', 1, 'image/svg+xml'))
    ],
    ['pdf', 'image', 'image', 'text']
  );
  for (const name of ['.env', '.env.local', 'server.pem', 'credentials.json', 'data.sqlite']) {
    assert.deepEqual([attachmentProblem(file(name), []), allowedPath(name)], ['secret', false], name);
  }
  const have = (kind: 'text' | 'image', size: number, many = 1) =>
    Array.from({ length: many }, () => ({ name: 'x', size, kind, text: 't'.repeat(kind === 'text' ? size : 0) }));
  assert.equal(attachmentProblem(file('a.txt'), have('text', 1, files)), 'tooMany');
  assert.deepEqual([messageLimit, texts], [message.messageLimit, message.messageLimit]);
  assert.deepEqual(
    [
      attachmentProblem(file('a.txt', text), []),
      attachmentProblem(file('a.txt', text + 1), []),
      attachmentProblem(file('a.txt', 2), have('text', texts - 1))
    ],
    [null, 'textSize', 'textsSize']
  );
  assert.deepEqual(
    [
      attachmentProblem(file('a.png', image + 1), []),
      attachmentProblem(file('a.pdf', pdf + 1), []),
      attachmentProblem(file('a.png', image), have('image', image, 3))
    ],
    ['imageSize', 'pdfSize', 'mediaSize']
  );
});

test('only a file that really is text is read as text', async () => {
  const read = (...bytes: number[]) => readText(new Uint8Array(bytes).buffer);
  assert.deepEqual([read(), read(0x61, 0xc5, 0x82), read(0xef, 0xbb, 0xbf, 0x61)], ['', 'a\u0142', 'a']);
  assert.deepEqual([read(0x61, 0), read(0xff, 0xfe, 0x61), read(0xc5), read(0xed, 0xa0, 0x80)], [null, null, null, null]);
  await fuzz(random => {
    const bytes = Uint8Array.from({ length: random.between(0, 40) }, () => random.between(0, 255));
    const text = readText(bytes.buffer);
    if (text !== null) assert.ok((!text.includes('\0') && !text.includes('\ufffd')) || Buffer.from(bytes).includes(Buffer.from('\ufffd')));
  });
});

test('a path is shown in parts, and each part leads to its folder', async () => {
  const names = (full: string) => pathParts(full).map(({ name }) => name);
  const last = (full: string) => pathParts(full).at(-1)?.path;
  assert.deepEqual(
    [names('C:\\Users\\me'), names('/home/me'), names('\\\\server\\share\\x')],
    [
      ['C:', 'Users', 'me'],
      ['/', 'home', 'me'],
      ['server', 'share', 'x']
    ]
  );
  assert.equal(pathParts('C:\\Users')[0].path, 'C:\\');
  assert.deepEqual(names('/home/a\\b'), ['/', 'home', 'a\\b']);
  assert.deepEqual([baseName('C:\\Users\\me\\'), baseName('/home/me'), baseName('/'), baseName('')], ['me', 'me', '/', '']);
  await fuzz(random => {
    const parts = Array.from({ length: random.between(1, 5) }, () =>
      random.pick(['a', 'my files', '\u017c\u00f3\u0142w', '.hidden', 'x.y', '-'])
    );
    for (const full of [`C:\\${parts.join('\\')}`, `/${parts.join('/')}`]) {
      assert.equal(last(full), full);
      assert.equal(baseName(full), parts.at(-1));
    }
  });
});

test('conversations are grouped by the pin, the project, and the chat', () => {
  const session = (id: string, more = {}) => ({ id, title: id, mode: 'chat', repo: '', pinned: 0, tags: [], ...more }) as any;
  const list = [
    session('a', { pinned: 1, mode: 'code', repo: '/x/one' }),
    session('b', { mode: 'code', repo: '/x/two', tags: ['z', 'b'] }),
    session('c', { tags: ['b'] }),
    session('d', { mode: 'code', repo: '/y/two' }),
    session('e', { mode: 'code', repo: '/x/two' })
  ];
  assert.deepEqual(
    groupsOf(list).map(({ kind, name, sessions }) => [kind, name, sessions.map(item => item.id).join('')]),
    [
      ['pinned', '', 'a'],
      ['project', 'two', 'be'],
      ['chat', '', 'c'],
      ['project', 'two', 'd']
    ]
  );
  assert.deepEqual(
    [allTags(list), recentProjects(list, ['/y/two'])],
    [
      ['b', 'z'],
      ['/x/one', '/x/two']
    ]
  );
});

test('while somebody points at the list, only what is new, gone or pinned changes it', () => {
  // A capital letter is a pinned conversation.
  const list = (ids: string) => [...ids].map(id => ({ id: id.toLowerCase(), pinned: Number(id !== id.toLowerCase()) }) as SessionSummary);
  const order = (now: string, shown: string) =>
    inShownOrder(list(now), list(shown))
      .map(({ id }) => id)
      .join('');
  for (const [now, shown, expected] of [
    ['cab', 'abc', 'abc'],
    ['dcab', 'abc', 'dabc'],
    ['ca', 'abc', 'ac'],
    ['BAdc', 'ABcd', 'abcd'],
    ['ACeb', 'ACb', 'aceb'],
    ['Bca', 'abc', 'bca'],
    ['cab', 'Cab', 'cab'],
    ['cb', '', 'cb']
  ]) {
    assert.equal(order(now, shown), expected, `${now} after ${shown}`);
  }
});

test('the page and the downloaded table say the same about what a request cost', () => {
  const same = { exact: 'settled', summary: 'settled', estimate: 'estimate', allowance: 'allowance', corrected: 'reconciled' };
  for (const [estimated, note, kind] of [
    [0, '', 'exact'],
    [0, 'Context compaction', 'summary'],
    [0, 'Manually reconciled with the billed amount', 'corrected'],
    [1, 'Reserved', 'allowance'],
    [1, 'Interrupted \u00b7 estimated from the tokens received', 'estimate']
  ] as const) {
    assert.equal(rowKind({ estimated, note }), kind);
    const status = usageCsv([
      {
        id: 'x',
        session_id: 's',
        model: 'm',
        tokens: { input_tokens: 1, output_tokens: 1 },
        cost: 1,
        estimated,
        created: '2026-12-22',
        note
      }
    ])
      .split('\r\n')[1]
      .split(',')[9];
    assert.equal(status, same[kind]);
  }
});

test('how long the budget lasts is said only when it is known', () => {
  const time = (left: number, pace: number | null) => {
    const found = budgetTime(left, { pace });
    return found.kind === 'days' ? found.days : found.kind;
  };
  assert.deepEqual(
    [time(10, null), time(10, 0), time(0, 1), time(0, null), time(0.9, 1), time(1, 1), time(10, 3), time(365, 1), time(366, 1)],
    ['early', 'idle', 'empty', 'empty', 'today', 1, 3, 365, 'long']
  );
});
