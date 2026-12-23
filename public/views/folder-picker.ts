// Choosing a folder on this computer. A browser never tells a page the real path of a folder, so the server lists them, names only.
// One click selects a folder, a double click goes into it. With the keyboard: type to filter, arrows to select, Enter to go in,
// Backspace to go up, Ctrl+Enter to take the folder.
import { get, messageOf } from '../core/api.ts';
import { h, icon, type Entry, show } from '../core/dom.ts';
import { baseName, pathParts } from '../logic/paths.ts';
import { empty, label, loading, note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { t } from '../texts/index.ts';
import type { FolderEntry, FolderListing } from '../../src/page-data.ts';

export interface FolderPicker { node: HTMLElement; focus: () => void; start: (near: string, select?: string) => void }

// `ontarget` hears which folder would be taken now: the selected one, or the one on the screen. `onchoose` takes it.
export function folderPicker(ontarget: (folder: string) => void, onchoose: (folder: string) => unknown): FolderPicker {
  let listing: FolderListing | null = null, selected = '', latest = 0;
  const problem = h('div'), crumbs = h('nav', { class: 'crumbs', 'aria-label': t('open.browse') }), drives = h('div', { class: 'row wrap', role: 'group', 'aria-label': t('open.drives') }), hint = h('p', { class: 'fine' });
  const list = h('div', { class: 'folders', role: 'listbox', id: 'folder-list' });
  const filter = h('input', { class: 'input', type: 'search', placeholder: t('open.filter'), 'aria-label': t('open.filter'), 'aria-controls': list.id, role: 'combobox', 'aria-expanded': true, autocomplete: 'off', spellcheck: false });
  const typed = h('input', { class: 'input grow', placeholder: t('open.pathPlaceholder'), 'aria-label': t('open.path'), autocomplete: 'off', spellcheck: false, hidden: true });
  const up = button({ label: t('open.up'), icon: 'up', only: 'icon', kind: 'plain', onclick: () => goUp() });
  const pencil = button({ label: t('open.type'), icon: 'pencil', only: 'icon', kind: 'plain', onclick: () => typePath(!!typed.hidden) });

  const target = () => selected || listing?.path || '';
  const visible = (): FolderEntry[] => { const query = filter.value.trim().toLowerCase(); return (listing?.folders ?? []).filter(folder => folder.name.toLowerCase().includes(query)); };
  const say = (text: string) => problem.replaceChildren(...(text ? [note('bad', text)] : []));

  // Only the marks change, so a double click still lands on the row of the first click.
  function select(folder: string, scroll = false) {
    selected = folder;
    filter.removeAttribute('aria-activedescendant');
    for (const node of list.children) {
      const on = node instanceof HTMLElement && !!folder && node.dataset.path === folder;
      node.setAttribute('aria-selected', String(on));
      if (on) { filter.setAttribute('aria-activedescendant', node.id); if (scroll) node.scrollIntoView({ block: 'nearest' }); }
    }
    ontarget(target());
  }
  function row({ name, path, project }: FolderEntry, index: number): Entry {
    return { key: path, stamp: String(index), draw: () => h('div', { class: 'list-row', role: 'option', id: `folder-${index}`, 'data-path': path, 'aria-selected': false, onclick: () => select(path), ondblclick: () => go(path) },
      icon('folder', 'small'), h('span', { class: 'grow cut' }, name), project ? label(t('open.isProject'), 'link') : null,
      h('button', { type: 'button', class: 'button plain small icon-only', tabIndex: -1, 'aria-label': t('open.into', { name }), 'data-tip': t('open.into', { name }), onclick: event => { event.stopPropagation(); void go(path); } }, icon('right'))) };
  }
  function drawList() {
    const shown = visible();
    show(list, shown.length ? shown.map(row) : [{ key: '', stamp: String(!!filter.value), draw: () => empty(listing?.folders.length ? t('open.noMatch') : t('open.none'), 'folder') }]);
    select(shown.some(folder => folder.path === selected) ? selected : '');
  }
  function draw() {
    if (!listing) return;
    const { path, parent, roots, truncated } = listing, parts = pathParts(path);
    crumbs.replaceChildren(...parts.flatMap((part, index) => [index && parts[index - 1].name !== '/' ? icon('right', 'small') : '',
      h('button', { type: 'button', 'aria-current': index === parts.length - 1 ? 'location' : undefined, onclick: () => go(part.path, parts[index + 1]?.path) }, part.name)]));
    crumbs.scrollLeft = crumbs.scrollWidth;
    list.setAttribute('aria-label', t('open.folders', { name: baseName(path) }));
    up.disabled = !parent;
    drives.hidden = roots.length < 2;
    drives.replaceChildren(...roots.map(root => button({ label: root.replace(/\\$/, ''), small: true, pressed: path.toUpperCase().startsWith(root.toUpperCase()), onclick: () => go(root) })));
    hint.textContent = [truncated ? t('open.cut') : '', t('open.keys')].join(' ').trim();
    drawList();
  }
  // Someone who clicks quickly gets the folder they clicked last, whichever answer comes first.
  async function go(folder: string, choose = ''): Promise<boolean> {
    const turn = ++latest;
    say('');
    if (!listing) show(list, [{ key: 'loading', draw: loading }]);
    try {
      const next = await get<FolderListing>(`/api/browse${folder ? `?path=${encodeURIComponent(folder)}` : ''}`);
      if (turn !== latest) return false;
      listing = next; selected = ''; filter.value = '';
      draw(); list.scrollTop = 0;
      if (choose && next.folders.some(item => item.path === choose)) select(choose, true);
      return true;
    } catch (error) { if (turn === latest) { if (!listing) show(list, []); say(messageOf(error)); } return false; }
  }
  const goUp = () => listing?.parent ? go(listing.parent, listing.path) : undefined;
  function typePath(on: boolean) {
    typed.hidden = !on; crumbs.hidden = on; pencil.setAttribute('aria-pressed', String(on));
    if (on) { typed.value = listing?.path ?? ''; typed.focus(); typed.select(); } else filter.focus();
  }

  typed.addEventListener('keydown', async event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); typePath(false); return; }
    const folder = typed.value.trim();
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (folder && await go(folder)) { typePath(false); if (event.ctrlKey || event.metaKey) void onchoose(target()); }
  });
  filter.addEventListener('input', () => { drawList(); const [first] = visible(); if (filter.value.trim() && first) select(first.path); });
  filter.addEventListener('keydown', event => {
    const shown = visible(), at = shown.findIndex(folder => folder.path === selected);
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && shown.length) select(shown[event.key === 'ArrowDown' ? Math.min(shown.length - 1, at + 1) : Math.max(0, at - 1)].path, true);
    else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { if (target()) void onchoose(target()); }
    else if (event.key === 'Enter') { if (selected) void go(selected); }
    else if (event.key === 'Backspace' && !filter.value) void goUp();
    else if (event.key === 'Escape' && filter.value) { filter.value = ''; drawList(); event.stopPropagation(); }
    else return;
    event.preventDefault();
  });
  return {
    node: h('div', { class: 'stack' },
      h('div', { class: 'picker-bar' }, up, button({ label: t('open.home'), icon: 'home', only: 'icon', kind: 'plain', onclick: () => go(listing?.home ?? '') }), crumbs, typed, pencil),
      drives, h('label', { class: 'search' }, icon('search'), filter), problem, list, hint),
    focus: () => filter.focus(),
    // A folder that is gone in the meantime leads to the usual starting place.
    start: async (near, choose) => { if (!await go(near, choose) && near && !listing) await go(''); }
  };
}
