// Small parts without a life of their own.
import { h, icon, width, type IconName } from '../core/dom.ts';
import { t } from '../texts/index.ts';
import { messageOf } from '../core/api.ts';
import { button } from './button.ts';

type Level = '' | 'good' | 'warn' | 'bad';
export const label = (text: string, level: Level | 'link' = '', name?: IconName) =>
  h('span', { class: `label ${level}` }, name && icon(name, 'small'), text);
export function meter(share: number, level: Level, name: string): HTMLElement {
  const fill = h('div', { class: 'meter-fill' });
  width(fill, share);
  return h(
    'div',
    {
      class: `meter ${level}`,
      role: 'meter',
      'aria-label': name,
      'aria-valuemin': 0,
      'aria-valuemax': 100,
      'aria-valuenow': Math.round(Math.min(1, share) * 100)
    },
    fill
  );
}
const noteIcons = { '': 'info', good: 'done', warn: 'warning', bad: 'error' } as const;
export const note = (level: Level, text: string | Node | (string | Node)[], ...extra: (Node | null)[]) =>
  h(
    'div',
    { class: `note ${level}`, role: level === 'bad' ? 'alert' : undefined },
    icon(noteIcons[level]),
    h('div', { class: 'note-text' }, text),
    extra
  );
export const empty = (text: string, name: IconName = 'info', ...extra: Node[]) =>
  h('div', { class: 'empty' }, icon(name), h('p', null, text), extra);
export const loading = () => h('div', { class: 'empty busy', role: 'status' }, icon('busy'), h('p', null, t('state.loading')));

// A part of the page whose content comes from the server: it says that it is loading, and when that fails it says why and offers to try again.
export function loaded<T>(load: () => Promise<T>, draw: (data: T) => Node): HTMLElement {
  const box = h('div', { class: 'stack' });
  const start = async () => {
    box.replaceChildren(loading());
    try {
      box.replaceChildren(draw(await load()));
    } catch (error) {
      box.replaceChildren(note('bad', messageOf(error), button({ label: t('start.retry'), small: true, onclick: start })));
    }
  };
  void start();
  return box;
}

// Opens and closes in place. What the user opened stays open when the part is drawn again.
const opened = new Map<string, boolean>();
export function fold(
  key: string,
  title: (Node | string)[],
  body: () => Node,
  { open = false, class: extra = '' } = {}
): HTMLDetailsElement {
  const node = h('details', { class: `fold ${extra}` }, h('summary', null, icon('right', 'small fold-arrow'), title));
  const fill = () => {
    if (node.childElementCount === 1) node.append(body());
  };
  node.open = opened.get(key) ?? open;
  if (node.open) fill();
  node.addEventListener('toggle', () => {
    if (node.open) fill();
    if (node.open !== (opened.get(key) ?? open)) opened.set(key, node.open);
  });
  return node;
}

interface Tab<T extends string> {
  value: T;
  label: string;
  count?: number;
}
export function tabs<T extends string>(
  name: string,
  list: Tab<T>[],
  value: T,
  onpick: (value: T) => void,
  { panel = '', class: extra = 'tabs', icons = {} as Partial<Record<T, IconName>>, vertical = false } = {}
): HTMLElement {
  const nodes = list.map(tab => {
    const picture = icons[tab.value];
    return h(
      'button',
      {
        type: 'button',
        role: 'tab',
        'aria-selected': tab.value === value,
        'aria-controls': panel || undefined,
        tabIndex: tab.value === value ? 0 : -1,
        onclick: () => onpick(tab.value)
      },
      picture && icon(picture),
      h('span', { class: 'cut' }, tab.label),
      tab.count ? h('span', { class: 'count' }, tab.count) : null
    );
  });
  const bar = h(
    'div',
    { class: extra, role: 'tablist', 'aria-label': name, 'aria-orientation': vertical ? 'vertical' : 'horizontal' },
    nodes
  );
  bar.addEventListener('keydown', event => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const at = nodes.indexOf(event.target as HTMLButtonElement);
    if (!by || at < 0) return;
    event.preventDefault();
    const next = (at + by + nodes.length) % nodes.length;
    onpick(list[next].value);
    // The bar may have been drawn again in the meantime.
    (nodes[next].isConnected
      ? nodes[next]
      : document.querySelector<HTMLElement>(`[role="tablist"][aria-label="${CSS.escape(name)}"] [aria-selected="true"]`)
    )?.focus();
  });
  return bar;
}
// A path with the file name always visible: when there is no room, the beginning is cut.
export const pathText = (path: string) => h('span', { class: 'path', 'data-tip': path }, h('bdi', null, path));
