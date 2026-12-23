// A button. While the work it starts is going on, it cannot be pressed again, and when that work fails, it says why.
import { messageOf } from '../core/api.ts';
import { h, icon, type IconName } from '../core/dom.ts';
import { toast } from './toast.ts';

export interface ButtonOptions {
  // What it does, in words. An icon on its own still has them, for screen readers and as its hint.
  label: string;
  icon?: IconName;
  only?: 'icon';
  kind?: 'main' | 'plain' | 'danger';
  small?: boolean;
  tip?: string;
  disabled?: boolean;
  pressed?: boolean;
  expanded?: boolean;
  submit?: boolean;
  class?: string;
  onclick?: (event: MouseEvent, button: HTMLButtonElement) => unknown;
}
export async function working(node: HTMLButtonElement, work: () => unknown) {
  const result = work();
  if (!(result instanceof Promise)) return;
  const focused = document.activeElement === node;
  node.disabled = true;
  node.setAttribute('aria-busy', 'true');
  try {
    await result;
  } catch (error) {
    toast(messageOf(error), { kind: 'bad' });
  } finally {
    node.disabled = false;
    node.removeAttribute('aria-busy');
    // A disabled button loses the focus. Without this, the keyboard would start again at the top of the page.
    if (focused && document.activeElement === document.body && node.isConnected) node.focus();
  }
}
// A link that looks like a button. It leads to a page we chose, in a tab of its own.
export const linkButton = ({
  label,
  href,
  icon: name = 'external',
  kind,
  small,
  tip = href,
  class: extra
}: Pick<ButtonOptions, 'label' | 'icon' | 'kind' | 'small' | 'tip' | 'class'> & { href: string }): HTMLAnchorElement =>
  h(
    'a',
    { class: classesOf({ kind, small, class: extra }), href, target: '_blank', rel: 'noopener noreferrer', 'data-tip': tip },
    icon(name),
    h('span', { class: 'cut' }, label)
  );
const classesOf = ({ kind, small, only, class: extra }: Pick<ButtonOptions, 'kind' | 'small' | 'only' | 'class'>) =>
  ['button', kind, small && 'small', only && 'icon-only', extra].filter(Boolean).join(' ');
export function button({
  label,
  icon: name,
  only,
  kind,
  small,
  tip,
  disabled,
  pressed,
  expanded,
  submit,
  class: extra,
  onclick
}: ButtonOptions): HTMLButtonElement {
  const node = h(
    'button',
    {
      type: submit ? 'submit' : 'button',
      class: classesOf({ kind, small, only, class: extra }),
      disabled,
      'aria-pressed': pressed,
      'aria-expanded': expanded,
      'aria-label': only ? label : undefined,
      'data-tip': tip ?? (only ? label : undefined)
    },
    name && icon(name),
    !only && h('span', { class: 'cut' }, label)
  );
  if (onclick) {
    node.addEventListener('click', event => {
      void working(node, () => onclick(event, node));
    });
  }
  return node;
}
