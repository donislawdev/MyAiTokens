// Every shared component in every state, also with a text that is far too long. Look here before building a new one, and add what you build.
// It is served only by the demo (npm run demo), next to the app. States under the pointer and with the keyboard are the real ones: try them.
import { h, icon, loadIcons, type IconName } from '../../public/core/dom.ts';
import { currentTheme, themes, useTheme } from '../../public/core/theme.ts';
import { empty, fold, label, loaded, loading, meter, note, pathText, tabs } from '../../public/parts/bits.ts';
import { stoppedNote } from '../../public/views/stopped-note.ts';
import { button, linkButton, type ButtonOptions } from '../../public/parts/button.ts';
import { codeBox } from '../../public/parts/code.ts';
import { askConfirm, askText, openDialog } from '../../public/parts/dialog.ts';
import { diffView, gitView } from '../../public/parts/diff-view.ts';
import { pictures, searchField, segments, setting, toggle } from '../../public/parts/field.ts';
import { prose } from '../../public/parts/markdown-view.ts';
import { chooser, menuButton } from '../../public/parts/menu.ts';
import { table } from '../../public/parts/table.ts';
import { toast } from '../../public/parts/toast.ts';
import { startTooltips } from '../../public/parts/tooltip.ts';

const long = 'A text that is much longer than anybody planned for, because a name, a path, or another language needs the room';
const word = 'Donaudampfschifffahrtsgesellschaft'.repeat(4);
const nothing = () => {};
const wait = (ms: number) =>
  new Promise<void>(resolve => {
    setTimeout(resolve, ms);
  });

const group = (name: string, ...cases: Node[]) => h('section', { class: 'stack' }, h('h2', null, name), cases);
const sample = (name: string, ...nodes: (Node | null)[]) =>
  h('div', { class: 'case' }, h('p', { class: 'fine' }, name), h('div', { class: 'stack' }, nodes));
const inRow = (...nodes: Node[]) => h('div', { class: 'row wrap' }, nodes);

const colours = [
  'bg',
  'surface',
  'raised',
  'hover',
  'line',
  'edge',
  'text',
  'soft',
  'faint',
  'accent',
  'link',
  'tint',
  'focus',
  'good',
  'good-tint',
  'warn',
  'warn-tint',
  'bad',
  'bad-tint',
  'spent',
  'unsure'
];
const swatch = (name: string) => {
  const box = h('span');
  box.style.background = `var(--${name})`;
  return h('div', { class: 'swatch' }, box, h('span', { class: 'fine' }, name));
};
const allIcons = () => [...document.querySelectorAll('symbol[id^="icon-"]')].map(node => node.id.slice(5));
const picture = () => h('span', { class: 'theme-picture', 'aria-hidden': true }, h('span'), h('span', null, h('i'), h('i')));

const kinds: [string, ButtonOptions][] = [
  ['main', { label: 'Save', kind: 'main' }],
  ['usual', { label: 'Cancel' }],
  ['plain', { label: 'Retry', kind: 'plain' }],
  ['danger', { label: 'Delete', kind: 'danger' }]
];
function buttons(): HTMLElement {
  return group(
    'Button',
    ...kinds.map(([name, options]) =>
      sample(
        name,
        inRow(
          button(options),
          button({ ...options, icon: 'check' }),
          button({ ...options, small: true }),
          button({ ...options, disabled: true }),
          button({ ...options, icon: 'pencil', only: 'icon' })
        )
      )
    ),
    sample('switched on, and open', inRow(button({ label: 'Panel', pressed: true }), button({ label: 'List', expanded: true }))),
    sample(
      'works for two seconds, then fails',
      inRow(
        button({ label: 'Start', onclick: () => wait(2000) }),
        button({
          label: 'Fail',
          onclick: async () => {
            await wait(500);
            throw new Error('The connection was lost. Try again.');
          }
        })
      )
    ),
    sample(
      'a link that looks like a button',
      inRow(
        linkButton({ label: 'Get a key', href: 'https://example.com/' }),
        linkButton({
          label: 'Donate',
          href: 'https://example.com/',
          icon: 'heart',
          kind: 'plain',
          small: true,
          tip: 'Why somebody would go there'
        })
      )
    ),
    sample('too long', button({ label: long, icon: 'file' }), linkButton({ label: long, href: 'https://example.com/' }))
  );
}
function bits(): HTMLElement[] {
  const tabsFor = (value: string, extra = {}): HTMLElement => {
    const box = h('div');
    const draw = (now: string) =>
      box.replaceChildren(
        tabs(
          'Tabs',
          [
            { value: 'one', label: 'Overview' },
            { value: 'two', label: 'Activity', count: 3 },
            { value: 'three', label: 'Files' }
          ],
          now,
          draw,
          extra
        )
      );
    draw(value);
    return box;
  };
  return [
    group(
      'Label',
      sample(
        'levels',
        inRow(label('Plain'), label('Connected', 'good', 'done'), label('Waiting', 'warn'), label('Refused', 'bad'), label('Link', 'link'))
      )
    ),
    group(
      'Meter',
      ...(
        [
          [0, ''],
          [0.4, ''],
          [0.8, 'warn'],
          [1.3, 'bad']
        ] as const
      ).map(([share, level]) => sample(`${share * 100}% ${level}`, meter(share, level, 'Budget')))
    ),
    group(
      'Note',
      sample(
        'levels',
        note('', 'Something to know.'),
        note('good', 'It worked.'),
        note('warn', 'Look at this first.'),
        note('bad', 'It did not work, and this is what to do.')
      ),
      sample('with a button, too long', note('warn', `${long}. ${long}.`, button({ label: 'Undo', small: true, onclick: nothing }))),
      sample(
        'a task that stopped',
        stoppedNote({ text: 'The connection was lost.', error: true }),
        stoppedNote({
          text: 'Not sent: this request could cost up to $1.31, and only $0.42 is left of the money for one turn.',
          error: true,
          ways: [{ maxTokens: 18000, cost: 0.41 }, { cost: 0.42 }]
        })
      )
    ),
    group(
      'Empty, loading, failed',
      sample('empty', empty('Nothing here yet.', 'folder')),
      sample('loading', loading()),
      sample(
        'failed, with another try',
        loaded(
          async () => {
            await wait(300);
            throw new Error('The folder could not be read.');
          },
          () => h('p')
        )
      )
    ),
    group(
      'Fold',
      sample(
        'closed, open, too long',
        fold('catalogue-1', ['Details'], () => h('p', null, 'The content.')),
        fold('catalogue-2', ['Details'], () => h('p', null, 'The content.'), { open: true }),
        fold('catalogue-3', [h('span', { class: 'cut' }, long)], () => h('p', null, long))
      )
    ),
    group('Tabs', sample('usual', tabsFor('one'))),
    group(
      'Table',
      sample(
        'usual, too long',
        table(
          [{ name: 'Model' }, { name: 'Cost', right: true }],
          [
            ['Claude Opus 5.6', '$1.20'],
            [long, '$0.0123'],
            [inRow(h('span', null, 'With a label'), label('Used', 'good')), '$0.00']
          ]
        )
      )
    ),
    group('Path', sample('short, and cut at its beginning', pathText('src/index.js'), pathText(`src/${'components/'.repeat(12)}button.ts`)))
  ];
}
function fields(): HTMLElement[] {
  const input = (value: string, extra = {}) => h('input', { class: 'input', value, ...extra });
  const wrong = setting({ name: 'Limit for a day', hint: 'Starts again at midnight. 0 means no limit.', control: input('ten') });
  wrong.showError('Enter a number from 0 to 1,000,000.');
  const own = (name: string, extra = {}) => input('', { placeholder: name, 'aria-label': name, ...extra });
  return [
    group(
      'Field',
      sample(
        'usual, wrong, disabled',
        own('A pull request link or a branch'),
        own('Wrong value', { 'aria-invalid': 'true' }),
        own('Not now', { disabled: true })
      ),
      sample(
        'several lines',
        h('textarea', { class: 'input area', rows: 3, 'aria-label': 'Several lines', placeholder: 'Commit message' })
      ),
      sample('search', searchField('Search conversations', nothing), searchField('Search files', nothing, long))
    ),
    group(
      'Switch',
      sample(
        'off, on, disabled',
        toggle('Notify me', false, nothing),
        toggle('Notify me', true, nothing),
        toggle('Not now', true, nothing, { disabled: true })
      ),
      sample('too long', toggle(long, true, nothing))
    ),
    group(
      'A few choices',
      sample(
        'usual',
        segments(
          'Kind',
          [
            { value: 'chat', label: 'Chat', icon: 'chat' },
            { value: 'code', label: 'Code', icon: 'code' }
          ],
          'chat',
          nothing
        )
      ),
      sample(
        'with pictures',
        pictures(
          'Theme',
          themes.map(value => ({ value, label: value, picture: picture() })),
          currentTheme(),
          useTheme
        )
      )
    ),
    group(
      'Setting',
      setting({ name: 'Total budget', hint: 'All spending in this app, since the beginning.', control: input('40') }).node,
      setting({ name: long, hint: long, control: toggle('', true, nothing, { labelledBy: 'catalogue-title' }) }).node,
      wrong.node,
      setting({
        name: 'Instructions',
        hint: 'Used by every new conversation.',
        control: h('textarea', { class: 'input area', rows: 3 }),
        tall: true
      }).node
    )
  ];
}
function lists(): HTMLElement {
  const choices = (count: number) => () => [
    {
      label: 'Claude',
      choices: Array.from({ length: count }, (_, at) => ({
        value: `m${at}`,
        label: at === 2 ? long : `Model ${at + 1}`,
        more: at % 2 ? 'What it is good at, in one sentence.' : undefined,
        side: `$${at + 1}`,
        disabled: at === 3
      }))
    }
  ];
  const choose = (count: number, extra = {}) =>
    chooser({ label: 'Model', text: 'Model 1', value: 'm0', groups: choices(count), onpick: nothing, ...extra });
  return group(
    'Lists that open',
    sample(
      'choose a value',
      inRow(
        choose(4),
        choose(4, { icon: 'model' }),
        choose(4, { name: 'Model: Model 1', top: 'Prices are for a million tokens' }),
        choose(4, { alert: true, icon: 'warning' }),
        choose(4, { disabled: true })
      )
    ),
    sample(
      'wide, with a search and an entry below',
      choose(14, {
        wide: true,
        text: long,
        search: 'Search',
        none: 'No model has this name.',
        foot: { label: 'All settings', icon: 'settings', run: nothing }
      })
    ),
    sample(
      'do something',
      inRow(
        menuButton('More', () => [
          {
            items: [
              { label: 'Rename', icon: 'pencil', run: nothing },
              { label: long, more: long, icon: 'download', run: nothing },
              { label: 'Not now', disabled: true, run: nothing }
            ]
          },
          { items: [{ label: 'Delete', icon: 'trash', bad: true, run: nothing }] }
        ])
      )
    )
  );
}
function layers(): HTMLElement {
  const open = (size?: 'narrow' | 'wide', text = long) =>
    button({
      label: `Dialog, ${size ?? 'usual'}`,
      onclick: () => {
        openDialog({
          title: text,
          size,
          body: h(
            'div',
            { class: 'stack' },
            Array.from({ length: size === 'wide' ? 30 : 2 }, () => h('p', null, long))
          ),
          foot: [button({ label: 'Save', kind: 'main' })]
        });
      }
    });
  return group(
    'Above the page',
    sample('dialogs', inRow(open(), open('narrow'), open('wide'))),
    sample(
      'questions',
      inRow(
        button({
          label: 'Ask first',
          onclick: () => {
            void askConfirm({ title: 'Delete the conversation?', text: 'It cannot be brought back.', yes: 'Delete', danger: true });
          }
        }),
        button({
          label: 'Ask for a text',
          onclick: () => {
            void askText({
              title: 'Rename',
              label: 'Name',
              value: 'Forecast',
              hint: 'At most 120 characters.',
              yes: 'Save',
              check: value => (value ? null : 'Write a name.')
            });
          }
        })
      )
    ),
    sample(
      'messages',
      inRow(
        button({ label: 'Usual', onclick: () => toast('The file is attached.') }),
        button({ label: 'Good', onclick: () => toast('Settings saved.', { kind: 'good' }) }),
        button({ label: 'Bad', onclick: () => toast(`${long}. ${word}`, { kind: 'bad' }) }),
        button({ label: 'With a button', onclick: () => toast('A task needs your decision.', { action: { label: 'Open', run: nothing } }) })
      )
    ),
    sample('hint', inRow(button({ label: 'Point here', tip: `${long}.` })))
  );
}
const text = `A paragraph with **bold**, *italic*, \`code\`, a [link](https://example.com/), and ${word}.\n\n## A heading\n\n- One\n- Two\n  - Inside\n\n1. First\n2. Second\n\n> A quote\n\n| Name | Why |\n| --- | --- |\n| One | ${long} |\n\n\`\`\`js\nconst line = '${word}';\n\`\`\`\n\n<b>HTML stays text.</b>`;
const before = Array.from({ length: 14 }, (_, at) => `line ${at + 1}`);
const after = before.with(6, `line 7, changed ${word}`).toSpliced(9, 0, 'a new line');
function contents(): HTMLElement[] {
  return [
    group(
      'Code',
      sample('with a title', codeBox('const units = ["C", "F"];', { title: 'src/units.js' })),
      sample('long lines scroll, or wrap', codeBox(word.repeat(2)), codeBox(word.repeat(2), { wrap: true, copyable: false })),
      sample('hidden characters are shown', codeBox('user\u{202E}nimda = true\u{200B}'))
    ),
    group(
      'Difference',
      sample('changed', diffView('catalogue-a', { before: before.join('\n'), after: after.join('\n') })),
      sample('new', diffView('catalogue-b', { before: null, after: 'one\ntwo\n' })),
      sample('deleted', diffView('catalogue-c', { before: 'one\n', after: null })),
      sample('in a large file', diffView('catalogue-e', { before: 'one\ntwo\n', after: 'one\n2\n', left: { start: 12000, end: 8000 } })),
      sample('no difference', diffView('catalogue-d', { before: 'one\n', after: 'one\n' })),
      sample('from Git', gitView('diff --git a/x b/x\n@@ -1 +1 @@\n-old\n+new\n same'), gitView(''))
    ),
    group('Text of an answer', h('article', { class: 'message' }, prose(text)))
  ];
}

await loadIcons();
document.body.append(
  h(
    'main',
    { class: 'catalogue' },
    h(
      'header',
      { class: 'stack' },
      h('h1', { id: 'catalogue-title' }, 'Components'),
      h('p', { class: 'soft' }, 'Every shared part of the interface in every state. The theme below is the one of the app.'),
      segments(
        'Theme',
        themes.map(value => ({ value, label: value })),
        currentTheme(),
        useTheme
      )
    ),
    group('Colours', h('div', { class: 'swatches' }, colours.map(swatch))),
    group(
      'Icons',
      h(
        'div',
        { class: 'swatches' },
        allIcons().map(name => h('div', { class: 'row' }, icon(name as IconName), h('span', { class: 'fine' }, name)))
      )
    ),
    buttons(),
    ...bits(),
    ...fields(),
    lists(),
    layers(),
    ...contents()
  )
);
startTooltips();
