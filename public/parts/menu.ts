// One list that opens under a button, used in two ways: to choose a value (chooser) and to do something (openMenu).
// With the keyboard: arrows, Home, End, Enter, Escape, and the first letters of an entry. A long list has a search box.
import { h, icon, type IconName } from '../core/dom.ts';
import { t } from '../texts/index.ts';
import { working } from './button.ts';
import { place, topLayer } from './layer.ts';

interface Entry { label: string; more?: string; side?: string; icon?: IconName; disabled?: boolean; bad?: boolean; chosen?: boolean; run: () => unknown }
interface Group { label?: string; entries: Entry[] }
interface PopupOptions { label: string; groups: Group[]; role: 'listbox' | 'menu'; search?: string; none?: string; top?: string; foot?: Entry }

let open: { box: HTMLElement; anchor: HTMLElement } | null = null, closed = { anchor: null as HTMLElement | null, at: 0 }, serial = 0;

function popup(anchor: HTMLButtonElement, { label, groups, role, search, none, top, foot }: PopupOptions) {
  // The browser closes the list when the mouse is pressed on its own button; the click that follows must not open it again.
  if (closed.anchor === anchor && performance.now() - closed.at < 250) { closed.anchor = null; return; }
  open?.box.hidePopover();
  const id = `popup-${++serial}`, list = h('div', { class: 'options', role, 'aria-label': label, tabIndex: -1 });
  const find = search ? h('input', { class: 'input', type: 'search', placeholder: search, 'aria-label': search, autocomplete: 'off', role: 'combobox', 'aria-expanded': true, 'aria-controls': `${id}-list`, spellcheck: false }) : null;
  const box = h('div', { class: 'popup', popover: 'auto', id }, find && h('label', { class: 'search' }, icon('search'), find), top ? h('p', { class: 'popup-top' }, top) : null, list);
  list.id = `${id}-list`;
  const field = find ?? list;
  let rows: { node: HTMLElement; entry: Entry }[] = [], active = -1;

  const choose = (entry: Entry) => { if (entry.disabled) return; box.hidePopover(); void working(anchor, entry.run); };
  const row = (entry: Entry, index: number) => h('div', {
    class: `option${entry.bad ? ' bad' : ''}`, role: role === 'menu' ? 'menuitem' : 'option', id: `${id}-${index}`, 'aria-disabled': entry.disabled || undefined, 'aria-selected': role === 'listbox' ? !!entry.chosen : undefined,
    onclick: () => choose(entry), onpointermove: () => { if (active !== index) mark(index, false); }
  }, entry.chosen ? icon('check') : entry.icon ? icon(entry.icon) : h('span'), h('span', { class: 'cut' }, entry.label), entry.side ? h('span', { class: 'option-side' }, entry.side) : null, entry.more ? h('span', { class: 'option-more' }, entry.more) : null);
  const mark = (index: number, scroll = true) => {
    rows[active]?.node.classList.remove('active');
    active = index;
    const node = rows[active]?.node;
    node?.classList.add('active');
    if (node) field.setAttribute('aria-activedescendant', node.id); else field.removeAttribute('aria-activedescendant');
    if (scroll) node?.scrollIntoView({ block: 'nearest' });
  };
  const draw = (query = '') => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean), nodes: Node[] = [];
    rows = [];
    for (const group of groups) {
      const shown = group.entries.filter(entry => words.every(word => `${group.label ?? ''} ${entry.label} ${entry.more ?? ''}`.toLowerCase().includes(word)));
      if (!shown.length) continue;
      const names = shown.map(entry => { const node = row(entry, rows.length); rows.push({ node, entry }); return node; });
      nodes.push(group.label ? h('div', { role: 'group', 'aria-label': group.label }, h('div', { class: 'option-group' }, group.label), names) : h('div', { role: 'presentation' }, names));
    }
    list.replaceChildren(...nodes, ...(rows.length ? [] : [h('div', { class: 'empty' }, none ?? '')]));
    if (foot) { const node = row(foot, rows.length); rows.push({ node, entry: foot }); list.append(h('div', { class: 'popup-foot' }, node)); }
    const chosen = rows.findIndex(({ entry }) => entry.chosen);
    mark(chosen >= 0 && !query ? chosen : rows.findIndex(({ entry }) => !entry.disabled));
  };
  const step = (from: number, by: number) => {
    for (let index = from; index >= 0 && index < rows.length; index += by) if (!rows[index].entry.disabled) { mark(index); return; }
  };
  let typed = '', typedAt = 0;
  field.addEventListener('keydown', event => {
    const { key } = event;
    if (key === 'ArrowDown') step(active + 1, 1);
    else if (key === 'ArrowUp') step(active - 1, -1);
    else if (key === 'Home' && !find) step(0, 1);
    else if (key === 'End' && !find) step(rows.length - 1, -1);
    else if (key === 'Enter' || (key === ' ' && !find)) { if (rows[active]) choose(rows[active].entry); }
    else if (key === 'Tab') { box.hidePopover(); return; }
    else if (!find && key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      typed = performance.now() - typedAt < 700 ? typed + key.toLowerCase() : key.toLowerCase(); typedAt = performance.now();
      const index = rows.findIndex(({ entry }) => !entry.disabled && entry.label.toLowerCase().startsWith(typed));
      if (index >= 0) mark(index);
    } else return;
    event.preventDefault();
  });
  find?.addEventListener('input', () => draw(find.value));
  box.addEventListener('toggle', event => {
    if (event.newState === 'open') return;
    const inside = box.contains(document.activeElement) || document.activeElement === document.body;
    closed = { anchor, at: performance.now() };
    if (open?.box === box) open = null;
    anchor.setAttribute('aria-expanded', 'false'); box.remove();
    if (inside && anchor.isConnected) anchor.focus({ preventScroll: true });
  });
  topLayer(anchor).append(box);
  draw(); box.showPopover(); place(box, anchor); mark(active);
  anchor.setAttribute('aria-expanded', 'true'); open = { box, anchor };
  field.focus({ preventScroll: true });
}

export interface MenuItem { label: string; more?: string; icon?: IconName; disabled?: boolean; bad?: boolean; run: () => unknown }
export function openMenu(anchor: HTMLButtonElement, label: string, groups: { label?: string; items: MenuItem[] }[]) {
  popup(anchor, { label, role: 'menu', groups: groups.filter(({ items }) => items.length).map(({ label: name, items }) => ({ label: name, entries: items })) });
}
export function menuButton(label: string, groups: () => { label?: string; items: MenuItem[] }[], { small = false, name = 'more' as IconName, tip = '', kind = 'plain' } = {}): HTMLButtonElement {
  const node = h('button', { type: 'button', class: `button icon-only ${kind}${small ? ' small' : ''}`, 'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': false, 'data-tip': tip || label }, icon(name));
  node.addEventListener('click', () => openMenu(node, label, groups()));
  return node;
}

export interface Choice<T extends string> { value: T; label: string; more?: string; side?: string; icon?: IconName; disabled?: boolean }
export interface ChooserOptions<T extends string> {
  // What is being chosen, for screen readers and as the hint. `text` is the choice, and `name` what the button says when the choice alone
  // would not explain itself. `top` is about all entries of the list.
  label: string; tip?: string; text: string; name?: string; top?: string; value: T; icon?: IconName; wide?: boolean; disabled?: boolean; alert?: boolean; class?: string;
  groups: () => { label?: string; choices: Choice<T>[] }[]; search?: string; none?: string; foot?: { label: string; icon?: IconName; more?: string; run: () => unknown };
  onpick: (value: T) => unknown;
}
export function chooser<T extends string>({ label, tip, text, name = text, top, value, icon: picture, wide, disabled, alert, class: extra, groups, search, none, foot, onpick }: ChooserOptions<T>): HTMLButtonElement {
  const node = h('button', {
    type: 'button', class: `button chooser${wide ? ' wide' : ' plain small'}${alert ? ' alert' : ''} ${extra ?? ''}`, disabled, 'aria-haspopup': 'listbox', 'aria-expanded': false, 'aria-label': `${label}: ${text}`, 'data-tip': wide ? undefined : tip ?? label
  }, picture && icon(picture), h('span', { class: 'cut' }, name), icon('down', 'small'));
  node.addEventListener('click', () => popup(node, {
    label, role: 'listbox', search, none, top, foot,
    groups: groups().map(({ label: group, choices }) => ({ label: group, entries: choices.map(choice => ({ ...choice, chosen: choice.value === value, run: () => choice.value === value ? undefined : onpick(choice.value) })) }))
  }));
  return node;
}
export const searchFrom = (count: number, label = t('action.search')) => count > 9 ? label : undefined;
