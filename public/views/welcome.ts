// What stands in place of a conversation that has not begun: what the app can do, and examples to start from.
import { focusPrompt, newConversation } from '../actions/conversations.ts';
import { addText, composer, write } from '../core/composer.ts';
import { h, icon } from '../core/dom.ts';
import { mode, page, project, serverTools } from '../core/page.ts';
import { note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { segments } from '../parts/field.ts';
import { t, type TextKey } from '../texts/index.ts';
import { openProjectDialog } from './project-dialog.ts';
import { openSettings } from './settings.ts';

const starters = {
  chat: [
    ['code', 'chat.code'],
    ['idea', 'chat.idea'],
    ['pencil', 'chat.write'],
    ['question', 'chat.solve']
  ],
  code: [
    ['search', 'code.explain'],
    ['warning', 'code.review'],
    ['plus', 'code.build'],
    ['done', 'code.test']
  ]
} as const;
// An example that was put into the box and not changed is not the user's own text: another one takes its place, and it does not stay for
// the other kind.
const examples = () => [...starters.chat, ...starters.code].map(([, key]) => t(`starter.${key}.prompt`));
const dropExample = () => {
  if (examples().includes(composer.text)) write({ text: '' });
};
export function welcome(): HTMLElement {
  const kind = mode();
  const ready = page.app.configured;
  const homeless = kind === 'code' && !project();
  const chatHint = serverTools() ? 'welcome.chatToolsHint' : 'welcome.chatHint';
  const start = (key: Extract<TextKey, `starter.${string}.prompt`>) => {
    dropExample();
    addText(t(key));
    focusPrompt();
  };
  return h(
    'div',
    { class: 'welcome' },
    h(
      'header',
      null,
      h(
        'h2',
        { class: 'welcome-title' },
        t(homeless ? 'welcome.codeTitleFirst' : kind === 'code' ? 'welcome.codeTitle' : 'welcome.chatTitle')
      ),
      segments(
        t('welcome.kind'),
        [
          { value: 'chat', label: t('welcome.chat'), icon: 'chat' },
          { value: 'code', label: t('welcome.code'), icon: 'code' }
        ],
        kind,
        value => {
          if (value !== mode()) {
            dropExample();
            newConversation({ kind: value });
          }
        }
      ),
      h('p', { class: 'quiet' }, t(kind === 'code' ? 'welcome.codeHint' : chatHint))
    ),
    !ready
      ? note(
          '',
          h(
            'div',
            { class: 'stack' },
            h('strong', null, t('welcome.connectTitle')),
            h('p', null, t('welcome.connectText')),
            button({ label: t('welcome.connect'), icon: 'key', kind: 'main', onclick: () => openSettings('providers') })
          )
        )
      : null,
    ready && homeless
      ? note(
          '',
          h(
            'div',
            { class: 'stack' },
            h('p', null, t('project.chooseHint')),
            button({ label: t('project.choose'), icon: 'folder', kind: 'main', onclick: () => openProjectDialog() })
          )
        )
      : null,
    h(
      'div',
      { class: 'stack' },
      h('h3', { class: 'fine' }, t('welcome.starters')),
      h(
        'div',
        { class: 'starters' },
        starters[kind].map(([name, key]) =>
          h(
            'button',
            { type: 'button', class: 'starter', onclick: () => start(`starter.${key}.prompt`) },
            icon(name),
            h('strong', null, t(`starter.${key}.title`)),
            h('span', { class: 'quiet' }, t(`starter.${key}.hint`))
          )
        )
      )
    )
  );
}
