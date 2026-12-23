// One list that opens under a button, used in two ways: to choose a value (chooser) and to do something (openMenu).
// With the keyboard: arrows, Home, End, Enter, Escape, and the first letters of an entry. A long list has a search box.
import { h, icon, type IconName } from '../core/dom.ts';
import { finder } from '../logic/find.ts';
import { t } from '../texts/index.ts';
import { working } from './button.ts';
import { place, topLayer } from './layer.ts';

interface Entry {
  label: string;
  more?: string;
  side?: string;
  icon?: IconName;
  disabled?: boolean;
  bad?: boolean;
  chosen?: boolean;
  run: () => unknown;
}
interface Group {
  label?: string;
  entries: Entry[];
}
interface PopupOptions {
  label: string;
  groups: Group[];
  role: 'listbox' | 'menu';
  search?: string;
  none?: string;
  top?: string;
  foot?: Entry;
}

let open: { box: HTMLElement; anchor: HTMLElement } | null = null;
let closed = { anchor: null as HTMLElement | null, at: 0 };
let serial = 0;

function popup(anchor: HTMLButtonElement, options: PopupOptions) {
  // The browser closes the list when the mouse is pressed on its own button; the click that follows must not open it again.
  if (closed.anchor === anchor && performance.now() - closed.at < 250) {
    closed.anchor = null;
    return;
  }
  open?.box.hidePopover();
  new Popup(anchor, options).show();
}
class Popup {
  private readonly id = `popup-${++serial}`;
  private readonly anchor: HTMLButtonElement;
  private readonly options: PopupOptions;
  private readonly list: HTMLElement;
  private readonly find: HTMLInputElement | null;
  // Where the keys are pressed: the search box, or the list when there is none.
  private readonly field: HTMLElement;
  private readonly box: HTMLElement;
  private rows: { node: HTMLElement; entry: Entry }[] = [];
  private active = -1;
  private typed = '';
  private typedAt = 0;

  constructor(anchor: HTMLButtonElement, options: PopupOptions) {
    const { label, role, search, top } = options;
    const id = `${this.id}-list`;
    this.anchor = anchor;
    this.options = options;
    this.list = h('div', { class: 'options', id, role, 'aria-label': label, tabIndex: -1 });
    this.find = search
      ? h('input', {
          class: 'input',
          type: 'search',
          placeholder: search,
          'aria-label': search,
          autocomplete: 'off',
          role: 'combobox',
          'aria-expanded': true,
          'aria-controls': id,
          spellcheck: false
        })
      : null;
    this.field = this.find ?? this.list;
    this.box = h(
      'div',
      { class: 'popup', popover: 'auto', id: this.id },
      this.find && h('label', { class: 'search' }, icon('search'), this.find),
      top ? h('p', { class: 'popup-top' }, top) : null,
      this.list
    );
    this.field.addEventListener('keydown', event => {
      if (this.press(event)) event.preventDefault();
    });
    this.find?.addEventListener('input', () => this.draw(this.find?.value));
    this.box.addEventListener('toggle', event => {
      if (event.newState !== 'open') this.gone();
    });
  }
  show() {
    const { anchor, box } = this;
    topLayer(anchor).append(box);
    this.draw();
    box.showPopover();
    place(box, anchor);
    this.mark(this.active);
    anchor.setAttribute('aria-expanded', 'true');
    open = { box, anchor };
    this.field.focus({ preventScroll: true });
  }
  private gone() {
    const { anchor, box } = this;
    const inside = box.contains(document.activeElement) || document.activeElement === document.body;
    closed = { anchor, at: performance.now() };
    if (open?.box === box) open = null;
    anchor.setAttribute('aria-expanded', 'false');
    box.remove();
    if (inside && anchor.isConnected) anchor.focus({ preventScroll: true });
  }

  private draw(query = '') {
    const { groups, none, foot } = this.options;
    const fits = finder(query);
    const nodes: Node[] = [];
    this.rows = [];
    for (const { label, entries } of groups) {
      const names = entries.filter(entry => fits(`${label ?? ''} ${entry.label} ${entry.more ?? ''}`)).map(entry => this.add(entry));
      if (names.length) {
        nodes.push(
          label
            ? h('div', { role: 'group', 'aria-label': label }, h('div', { class: 'option-group' }, label), names)
            : h('div', { role: 'presentation' }, names)
        );
      }
    }
    this.list.replaceChildren(...nodes, ...(nodes.length ? [] : [h('div', { class: 'empty' }, none ?? '')]));
    if (foot) this.list.append(h('div', { class: 'popup-foot' }, this.add(foot)));
    const chosen = query ? -1 : this.rows.findIndex(({ entry }) => entry.chosen);
    this.mark(chosen >= 0 ? chosen : this.rows.findIndex(({ entry }) => !entry.disabled));
  }
  private add(entry: Entry): HTMLElement {
    const index = this.rows.length;
    const choosing = this.options.role === 'listbox';
    const picture = entry.chosen ? 'check' : entry.icon;
    const node = h(
      'div',
      {
        class: `option${entry.bad ? ' bad' : ''}`,
        role: choosing ? 'option' : 'menuitem',
        id: `${this.id}-${index}`,
        'aria-disabled': entry.disabled || undefined,
        'aria-selected': choosing ? !!entry.chosen : undefined,
        onclick: () => this.choose(entry),
        onpointermove: () => {
          if (this.active !== index) this.mark(index, false);
        }
      },
      picture ? icon(picture) : h('span'),
      h('span', { class: 'cut' }, entry.label),
      entry.side ? h('span', { class: 'option-side' }, entry.side) : null,
      entry.more ? h('span', { class: 'option-more' }, entry.more) : null
    );
    this.rows.push({ node, entry });
    return node;
  }
  private choose(entry: Entry | undefined) {
    if (!entry || entry.disabled) return;
    this.box.hidePopover();
    void working(this.anchor, entry.run);
  }
  private mark(index: number, scroll = true) {
    this.rows[this.active]?.node.classList.remove('active');
    this.active = index;
    const node = this.rows[index]?.node;
    node?.classList.add('active');
    if (node) this.field.setAttribute('aria-activedescendant', node.id);
    else this.field.removeAttribute('aria-activedescendant');
    if (scroll) node?.scrollIntoView({ block: 'nearest' });
  }
  // To the next entry that can be chosen, or nowhere when there is none in that direction.
  private step(from: number, by: number) {
    for (let index = from; index >= 0 && index < this.rows.length; index += by) {
      if (!this.rows[index].entry.disabled) {
        this.mark(index);
        return;
      }
    }
  }
  // Whether the key meant something here. In a search box Home, End, the space, and the letters belong to the text.
  private press({ key, ctrlKey, metaKey, altKey }: KeyboardEvent): boolean {
    switch (key) {
      case 'ArrowDown':
        this.step(this.active + 1, 1);
        return true;
      case 'ArrowUp':
        this.step(this.active - 1, -1);
        return true;
      case 'Enter':
        this.choose(this.rows[this.active]?.entry);
        return true;
      case 'Tab':
        this.box.hidePopover();
        return false;
    }
    if (this.find) return false;
    switch (key) {
      case 'Home':
        this.step(0, 1);
        return true;
      case 'End':
        this.step(this.rows.length - 1, -1);
        return true;
      case ' ':
        this.choose(this.rows[this.active]?.entry);
        return true;
    }
    if (key.length !== 1 || ctrlKey || metaKey || altKey) return false;
    this.typeAhead(key.toLowerCase());
    return true;
  }
  private typeAhead(letter: string) {
    const now = performance.now();
    this.typed = now - this.typedAt < 700 ? this.typed + letter : letter;
    this.typedAt = now;
    const index = this.rows.findIndex(({ entry }) => !entry.disabled && entry.label.toLowerCase().startsWith(this.typed));
    if (index >= 0) this.mark(index);
  }
}

export interface MenuItem {
  label: string;
  more?: string;
  icon?: IconName;
  disabled?: boolean;
  bad?: boolean;
  run: () => unknown;
}
function openMenu(anchor: HTMLButtonElement, label: string, groups: { label?: string; items: MenuItem[] }[]) {
  popup(anchor, {
    label,
    role: 'menu',
    groups: groups.filter(({ items }) => items.length).map(({ label: name, items }) => ({ label: name, entries: items }))
  });
}
export function menuButton(
  label: string,
  groups: () => { label?: string; items: MenuItem[] }[],
  { small = false, name = 'more' as IconName, tip = '', kind = 'plain' } = {}
): HTMLButtonElement {
  const node = h(
    'button',
    {
      type: 'button',
      class: `button icon-only ${kind}${small ? ' small' : ''}`,
      'aria-label': label,
      'aria-haspopup': 'menu',
      'aria-expanded': false,
      'data-tip': tip || label
    },
    icon(name)
  );
  node.addEventListener('click', () => openMenu(node, label, groups()));
  return node;
}

export interface Choice<T extends string> {
  value: T;
  label: string;
  more?: string;
  side?: string;
  icon?: IconName;
  disabled?: boolean;
}
interface ChooserOptions<T extends string> {
  // What is being chosen, for screen readers and as the hint. `text` is the choice, and `name` what the button says when the choice alone
  // would not explain itself. `top` is about all entries of the list.
  label: string;
  tip?: string;
  text: string;
  name?: string;
  top?: string;
  value: T;
  icon?: IconName;
  wide?: boolean;
  disabled?: boolean;
  alert?: boolean;
  class?: string;
  groups: () => { label?: string; choices: Choice<T>[] }[];
  search?: string;
  none?: string;
  foot?: { label: string; icon?: IconName; more?: string; run: () => unknown };
  onpick: (value: T) => unknown;
}
export function chooser<T extends string>({
  label,
  tip,
  text,
  name = text,
  top,
  value,
  icon: picture,
  wide,
  disabled,
  alert,
  class: extra,
  groups,
  search,
  none,
  foot,
  onpick
}: ChooserOptions<T>): HTMLButtonElement {
  const node = h(
    'button',
    {
      type: 'button',
      class: `button chooser${wide ? ' wide' : ' plain small'}${alert ? ' alert' : ''} ${extra ?? ''}`,
      disabled,
      'aria-haspopup': 'listbox',
      'aria-expanded': false,
      'aria-label': `${label}: ${text}`,
      'data-tip': wide ? undefined : (tip ?? label)
    },
    picture && icon(picture),
    h('span', { class: 'cut' }, name),
    icon('down', 'small')
  );
  node.addEventListener('click', () =>
    popup(node, {
      label,
      role: 'listbox',
      search,
      none,
      top,
      foot,
      groups: groups().map(({ label: group, choices }) => ({
        label: group,
        entries: choices.map(choice => ({
          ...choice,
          chosen: choice.value === value,
          run: () => (choice.value === value ? undefined : onpick(choice.value))
        }))
      }))
    })
  );
  return node;
}
export const searchFrom = (count: number, label = t('action.search')) => (count > 9 ? label : undefined);
