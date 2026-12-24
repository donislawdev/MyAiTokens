// Choosing a folder on this computer. A browser never tells a page the real path of a folder, so the server lists them, names only.
// One click selects a folder, a double click goes into it. With the keyboard: type to filter, arrows to select, Enter to go in,
// Backspace to go up, Ctrl+Enter to take the folder.
import { get, messageOf } from '../core/api.ts';
import { h, icon, show, type Entry, type IconName } from '../core/dom.ts';
import { finder } from '../logic/find.ts';
import { baseName, pathParts } from '../logic/paths.ts';
import { empty, label, loading, note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { t } from '../texts/index.ts';
import type { FolderEntry, FolderListing } from '../../src/page-data.ts';

const input = (label: string, attributes: Parameters<typeof h<'input'>>[1]) =>
  h('input', { placeholder: label, autocomplete: 'off', spellcheck: false, ...attributes });
const small = (label: string, picture: IconName, onclick: () => unknown) =>
  button({ label, icon: picture, only: 'icon', kind: 'plain', onclick });
// The folder itself is at the end of its path, which can be wider than the window. What is hidden cannot be scrolled.
const showEnd = (path: HTMLElement) => {
  path.scrollLeft = path.scrollWidth;
};
const withControl = (event: KeyboardEvent) => event.ctrlKey || event.metaKey;

// `ontarget` hears which folder would be taken now: the selected one, or the one on the screen. `onchoose` takes it.
export class FolderPicker {
  readonly node: HTMLElement;
  private readonly ontarget: (folder: string) => void;
  private readonly onchoose: (folder: string) => unknown;
  private listing: FolderListing | null = null;
  private selected = '';
  // Counts the folders that were asked for, to know the newest one.
  private latest = 0;
  private readonly problem = h('div');
  private readonly crumbs = h('nav', { class: 'crumbs', 'aria-label': t('open.browse') });
  private readonly drives = h('div', { class: 'row wrap', role: 'group', 'aria-label': t('open.drives') });
  private readonly hint = h('p', { class: 'fine' });
  private readonly list = h('div', { class: 'folders', role: 'listbox', id: 'folder-list' });
  private readonly filter = input(t('open.filter'), {
    class: 'input',
    type: 'search',
    'aria-label': t('open.filter'),
    'aria-controls': 'folder-list',
    role: 'combobox',
    'aria-expanded': true
  });
  private readonly typed = input(t('open.pathPlaceholder'), { class: 'input grow', 'aria-label': t('open.path'), hidden: true });
  private readonly up = small(t('open.up'), 'up', () => this.goUp());
  private readonly pencil = small(t('open.type'), 'pencil', () => this.typePath(!!this.typed.hidden));

  constructor(ontarget: (folder: string) => void, onchoose: (folder: string) => unknown) {
    this.ontarget = ontarget;
    this.onchoose = onchoose;
    this.typed.addEventListener('keydown', event => this.pressInPath(event));
    this.filter.addEventListener('input', () => {
      this.drawList();
      const [first] = this.visible();
      if (this.filter.value.trim() && first) this.select(first.path);
    });
    this.filter.addEventListener('keydown', event => {
      if (this.pressInFilter(event)) event.preventDefault();
    });
    this.node = h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'picker-bar' },
        this.up,
        small(t('open.home'), 'home', () => this.go(this.listing?.home ?? '')),
        this.crumbs,
        this.typed,
        this.pencil
      ),
      this.drives,
      h('label', { class: 'search' }, icon('search'), this.filter),
      this.problem,
      this.list,
      this.hint
    );
  }
  focus() {
    this.filter.focus();
  }
  // A folder that is gone in the meantime leads to the usual starting place.
  async start(near: string, choose?: string) {
    if (!(await this.go(near, choose)) && near && !this.listing) await this.go('');
  }

  private get target() {
    return this.selected || this.listing?.path || '';
  }
  private visible(): FolderEntry[] {
    const fits = finder(this.filter.value);
    return (this.listing?.folders ?? []).filter(folder => fits(folder.name));
  }
  private say(text: string) {
    this.problem.replaceChildren(...(text ? [note('bad', text)] : []));
  }

  // Someone who clicks quickly gets the folder they clicked last, whichever answer comes first.
  private async go(folder: string, choose = ''): Promise<boolean> {
    const turn = ++this.latest;
    this.say('');
    if (!this.listing) show(this.list, [{ key: 'loading', draw: loading }]);
    try {
      const next = await get<FolderListing>(`/api/browse${folder ? `?path=${encodeURIComponent(folder)}` : ''}`);
      if (turn !== this.latest) return false;
      this.listing = next;
      this.selected = '';
      this.filter.value = '';
      this.draw(next);
      this.list.scrollTop = 0;
      if (choose && next.folders.some(item => item.path === choose)) this.select(choose, true);
      return true;
    } catch (error) {
      if (turn !== this.latest) return false;
      if (!this.listing) show(this.list, []);
      this.say(messageOf(error));
      return false;
    }
  }
  private goUp() {
    return this.listing?.parent ? this.go(this.listing.parent, this.listing.path) : undefined;
  }

  // Only the marks change, so a double click still lands on the row of the first click.
  private select(folder: string, scroll = false) {
    this.selected = folder;
    this.filter.removeAttribute('aria-activedescendant');
    for (const node of this.list.children) {
      const on = node instanceof HTMLElement && !!folder && node.dataset.path === folder;
      node.setAttribute('aria-selected', String(on));
      if (on) this.filter.setAttribute('aria-activedescendant', node.id);
      if (on && scroll) node.scrollIntoView({ block: 'nearest' });
    }
    this.ontarget(this.target);
  }
  private row({ name, path, project }: FolderEntry, index: number): Entry {
    const into = t('open.into', { name });
    const go = () => this.go(path);
    return {
      key: path,
      stamp: String(index),
      draw: () =>
        h(
          'div',
          {
            class: 'list-row',
            role: 'option',
            id: `folder-${index}`,
            'data-path': path,
            'aria-selected': false,
            onclick: () => this.select(path),
            ondblclick: go
          },
          icon('folder', 'small'),
          h('span', { class: 'grow cut' }, name),
          project ? label(t('open.isProject'), 'link') : null,
          h(
            'button',
            {
              type: 'button',
              class: 'button plain small icon-only',
              tabIndex: -1,
              'aria-label': into,
              'data-tip': into,
              onclick: event => {
                event.stopPropagation();
                void go();
              }
            },
            icon('right')
          )
        )
    };
  }
  private drawList() {
    const shown = this.visible();
    const nothing = t(this.listing?.folders.length ? 'open.noMatch' : 'open.none');
    show(
      this.list,
      shown.length
        ? shown.map((folder, index) => this.row(folder, index))
        : [{ key: '', stamp: nothing, draw: () => empty(nothing, 'folder') }]
    );
    this.select(shown.some(folder => folder.path === this.selected) ? this.selected : '');
  }
  private draw({ path, parent, roots, truncated }: FolderListing) {
    const parts = pathParts(path);
    this.crumbs.replaceChildren(
      ...parts.flatMap((part, index) => [
        index && parts[index - 1].name !== '/' ? icon('right', 'small') : '',
        h(
          'button',
          {
            type: 'button',
            'aria-current': index === parts.length - 1 ? 'location' : undefined,
            onclick: () => this.go(part.path, parts[index + 1]?.path)
          },
          part.name
        )
      ])
    );
    showEnd(this.crumbs);
    this.list.setAttribute('aria-label', t('open.folders', { name: baseName(path) }));
    this.up.disabled = !parent;
    this.drives.hidden = roots.length < 2;
    this.drives.replaceChildren(
      ...roots.map(root =>
        button({
          label: root.replace(/\\$/, ''),
          small: true,
          pressed: path.toUpperCase().startsWith(root.toUpperCase()),
          onclick: () => this.go(root)
        })
      )
    );
    this.hint.textContent = [truncated ? t('open.cut') : '', t('open.keys')].join(' ').trim();
    this.drawList();
  }

  // The path as text instead of buttons, for those who would rather paste it.
  private typePath(on: boolean) {
    this.typed.hidden = !on;
    this.crumbs.hidden = on;
    this.pencil.setAttribute('aria-pressed', String(on));
    if (on) {
      this.typed.value = this.listing?.path ?? '';
      this.typed.focus();
      this.typed.select();
    } else {
      showEnd(this.crumbs);
      this.focus();
    }
  }
  private async pressInPath(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.typePath(false);
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const folder = this.typed.value.trim();
    if (!folder || !(await this.go(folder))) return;
    this.typePath(false);
    if (withControl(event)) void this.onchoose(this.target);
  }
  // Whether the key meant something here. Everything else belongs to the text.
  private pressInFilter(event: KeyboardEvent): boolean {
    switch (event.key) {
      case 'ArrowDown':
        return this.move(1);
      case 'ArrowUp':
        return this.move(-1);
      case 'Enter':
        if (withControl(event)) {
          if (this.target) void this.onchoose(this.target);
        } else if (this.selected) void this.go(this.selected);
        return true;
      case 'Backspace':
        if (this.filter.value) return false;
        void this.goUp();
        return true;
      case 'Escape':
        if (!this.filter.value) return false;
        this.filter.value = '';
        this.drawList();
        event.stopPropagation();
        return true;
      default:
        return false;
    }
  }
  private move(by: number): boolean {
    const shown = this.visible();
    const at = shown.findIndex(folder => folder.path === this.selected);
    if (shown.length) this.select(shown[Math.min(shown.length - 1, Math.max(0, at + by))].path, true);
    return shown.length > 0;
  }
}
