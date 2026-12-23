// A short message about something that just happened. It goes away by itself, except while the pointer or the focus is on it.
import { h, icon, type IconName } from '../core/dom.ts';
import { t } from '../texts/index.ts';
import { topLayer } from './layer.ts';

interface Options {
  kind?: 'good' | 'bad' | '';
  icon?: IconName;
  action?: { label: string; run: () => unknown };
}
const icons = { good: 'done', bad: 'error', '': 'info' } as const;
let box: HTMLElement | null = null;

export function toast(text: string, { kind = '', icon: name = icons[kind], action }: Options = {}) {
  box ??= h('div', { class: 'toasts', popover: 'manual', role: 'status', 'aria-live': 'polite' });
  const host = topLayer();
  const list = box;
  const item = h('div', { class: `toast ${kind}` }, icon(name), h('p', { class: 'toast-text' }, text));
  const close = () => {
    item.remove();
    if (!list.childElementCount && list.matches(':popover-open')) list.hidePopover();
  };
  if (action) {
    item.append(
      h(
        'button',
        {
          type: 'button',
          class: 'button small plain',
          onclick: () => {
            close();
            void action.run();
          }
        },
        action.label
      )
    );
  }
  item.append(
    h('button', { type: 'button', class: 'button small plain icon-only', 'aria-label': t('action.close'), onclick: close }, icon('close'))
  );
  // The same message twice in a row says nothing new.
  if (list.lastElementChild?.textContent === item.textContent) list.lastElementChild?.remove();
  while (list.childElementCount > 2) list.firstElementChild?.remove();
  if (list.parentElement !== host) host.append(list);
  list.append(item);
  // Shown again each time, which puts it above a dialog that was opened later.
  if (list.matches(':popover-open')) list.hidePopover();
  list.showPopover();
  // Long enough to read it, and longer when it went wrong or when there is something to click.
  const time = (kind === 'bad' || action ? 9000 : 5000) + text.length * 40;
  let timer = setTimeout(close, time);
  const hold = () => clearTimeout(timer);
  const release = () => {
    hold();
    timer = setTimeout(close, 3000);
  };
  item.addEventListener('pointerenter', hold);
  item.addEventListener('pointerleave', release);
  item.addEventListener('focusin', hold);
  item.addEventListener('focusout', release);
}
// A dialog takes everything inside it along when it closes.
export function rescueToasts(dialog: HTMLElement) {
  if (!box || !dialog.contains(box)) return;
  topLayer(dialog.parentElement).append(box);
  if (box.childElementCount) box.showPopover();
}
