// A card for each decision that the model waits for, and the output of a command while it runs.
import { alwaysAllow, commandText, decide } from '../actions/project.ts';
import { h, icon, type Entry } from '../core/dom.ts';
import { page } from '../core/page.ts';
import { button } from '../parts/button.ts';
import { codeBox } from '../parts/code.ts';
import { t } from '../texts/index.ts';
import type { ActionView } from '../../src/page-data.ts';
import type { ActionOf } from '../../src/types.ts';
import { askTitle, details, liveOutput, nameOf } from './action-details.ts';

function yes(action: ActionView): string {
  if (action.kind === 'command') return t(action.payload.background ? 'ask.start' : 'ask.run');
  if (action.kind === 'memory') return t('ask.save');
  if (action.kind !== 'file') return t('ask.allow');
  const { directory, copyOf, renameTo, before, after } = action.payload;
  return renameTo
    ? t('ask.move')
    : directory === 'remove' || (!directory && after === null)
      ? t('ask.delete')
      : directory || copyOf || before === null
        ? t('ask.create')
        : t('ask.save');
}
function card(action: ActionView): HTMLElement {
  const about =
    action.kind === 'file' ? h('p', { class: 'cut', 'data-tip': nameOf(action).text }, h('code', null, nameOf(action).text)) : null;
  const deleting =
    action.kind === 'file' && !action.payload.renameTo && action.payload.after === null && action.payload.directory !== 'create';
  return h(
    'section',
    { class: 'card ask', 'aria-label': askTitle(action) },
    h('header', null, icon(nameOf(action).icon), h('h3', null, askTitle(action))),
    about,
    details(action),
    h(
      'div',
      { class: 'ask-buttons' },
      button({ label: yes(action), icon: 'check', kind: deleting ? 'danger' : 'main', onclick: () => decide(action, true) }),
      action.canRemember ? button({ label: t('ask.always'), onclick: () => alwaysAllow(action) }) : null,
      button({ label: t('ask.reject'), icon: 'close', onclick: () => decide(action, false) })
    ),
    h('p', { class: 'fine' }, t('ask.waiting'))
  );
}
function question(action: ActionOf<'question'>): HTMLElement {
  const { question: text, options } = action.payload;
  const input = h('input', {
    class: 'input',
    maxLength: 4000,
    placeholder: options.length ? t('ask.answerOwn') : t('ask.answer'),
    'aria-label': t('ask.answer')
  });
  const answer = button({ label: t('ask.answerSend'), kind: 'main', submit: true });
  const form = h('form', { class: 'row' }, input, answer);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const value = input.value.trim();
    if (value) void decide(action, true, { answer: value });
    else input.focus();
  });
  return h(
    'section',
    { class: 'card ask', 'aria-label': askTitle(action) },
    h('header', null, icon('question'), h('h3', null, askTitle(action))),
    h('p', null, text),
    options.length
      ? h(
          'div',
          { class: 'ask-buttons' },
          options.map(option => button({ label: option, onclick: () => decide(action, true, { answer: option }) }))
        )
      : null,
    form,
    h(
      'div',
      { class: 'row wrap' },
      button({ label: t('ask.skip'), kind: 'plain', small: true, tip: t('ask.skipHint'), onclick: () => decide(action, false) }),
      h('p', { class: 'fine' }, t('ask.waiting'))
    )
  );
}
function running(action: ActionOf<'command'>): HTMLElement {
  const output = h('pre', { tabIndex: 0 });
  const box = codeBox(commandText(action.payload), { title: t('ask.running'), wrap: true });
  box.classList.add('running-output');
  output.id = `output-${action.id}`;
  box.append(output);
  return box;
}

export function decisions(): Entry[] {
  return (page.open?.actions ?? []).flatMap((action): Entry[] => {
    if (action.status === 'pending') {
      return [
        {
          key: action.id,
          stamp: `pending ${!!action.canRemember}`,
          draw: () => (action.kind === 'question' ? question(action) : card(action))
        }
      ];
    }
    return action.status === 'running' && action.kind === 'command'
      ? [{ key: action.id, stamp: 'running', draw: () => running(action) }]
      : [];
  });
}
// The output grows in place, so what the user selected or scrolled to in it stays.
export function writeOutputs() {
  for (const action of page.open?.actions ?? []) {
    const box = action.status === 'running' ? document.getElementById(`output-${action.id}`) : null;
    if (!box) continue;
    const text = liveOutput(action.id) || t('live.output.waiting');
    const last = box.textContent ?? '';
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    if (text === last) continue;
    if (last && text.startsWith(last)) box.append(text.slice(last.length));
    else box.textContent = text;
    if (atEnd) box.scrollTop = box.scrollHeight;
  }
}
