// The whole page: the conversations on the left, the open one in the middle, its details on the right.
import { changed, drawOn } from '../core/changes.ts';
import { h } from '../core/dom.ts';
import { page, panelFits, panelWanted } from '../core/page.ts';
import { composerView } from './composer.ts';
import { watchPage } from './page-preview.ts';
import { panel } from './panel.ts';
import { watchSettings } from './settings.ts';
import { sidebar } from './sidebar.ts';
import { thread } from './thread.ts';
import { connectionBar, projectBar, togglePanel, topbar } from './topbar.ts';

// On a narrow window the two sides lie over the conversation. One of them is open at a time.
export function closeSides(): boolean {
  if (page.sidebarOpen) {
    page.sidebarOpen = false;
    changed('layout');
    return true;
  }
  if (page.panelOpen && !panelFits.matches) {
    togglePanel();
    return true;
  }
  return false;
}
export function shell(): HTMLElement {
  const veil = h('div', { class: 'veil', onclick: () => closeSides() });
  const box = h(
    'div',
    { class: 'shell' },
    sidebar(),
    h('main', { class: 'middle' }, topbar(), connectionBar(), projectBar(), thread(), composerView()),
    panel(),
    veil
  );
  drawOn(['layout'], () => {
    box.classList.toggle('with-sidebar', page.sidebarOpen);
    box.classList.toggle('with-panel', page.panelOpen);
  });
  // A window that becomes narrow would find the panel lying over the conversation. A wide one gets it back.
  panelFits.addEventListener('change', () => {
    page.panelOpen = panelFits.matches && panelWanted();
    page.sidebarOpen = false;
    changed('layout', 'open', 'app', 'files', 'git');
  });
  watchSettings();
  watchPage();
  return box;
}
