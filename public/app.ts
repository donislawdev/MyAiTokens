// The start of the page.
import { idInAddress, newConversation, openConversation } from './actions/conversations.ts';
import { begin, connect, refreshApp } from './actions/tasks.ts';
import { messageOf, post } from './core/api.ts';
import { appName } from './core/brand.ts';
import { changed, drawNow } from './core/changes.ts';
import { h, loadIcons } from './core/dom.ts';
import { openId, page, panelFits, panelWanted } from './core/page.ts';
import { windows } from './core/windows.ts';
import { empty } from './parts/bits.ts';
import { button } from './parts/button.ts';
import { toast } from './parts/toast.ts';
import { startTooltips } from './parts/tooltip.ts';
import { t } from './texts/index.ts';
import { openProjectDialog } from './views/project-dialog.ts';
import { openSettings } from './views/settings.ts';
import { closeSides, shell } from './views/shell.ts';

// The lists of models come from the providers. When one could not be read while the app was starting, it is asked for again now.
async function loadMissingModels() {
  const { providers, models, activeSessions } = page.app;
  if (activeSessions.length) return;
  const [first] = providers;
  const missing = providers.filter(
    ({ id, configured }) => configured && !models.some(model => (model.id.includes(':') ? model.id.split(':')[0] : first.id) === id)
  );
  for (const { id, company } of missing) {
    try {
      await post('/api/connection', { provider: id });
    } catch (error) {
      toast(t('connection.models', { company, message: messageOf(error) }), { kind: 'bad' });
    }
  }
  if (missing.length) await refreshApp();
}
function followAddress() {
  const id = idInAddress();
  if (id && id !== openId()) void openConversation(id);
  else if (!id && openId()) newConversation();
}
function shortcuts(event: KeyboardEvent) {
  if (event.defaultPrevented || document.querySelector('dialog[open], .popup:popover-open')) return;
  const { target, key } = event;
  const writing = target instanceof HTMLElement && target.matches('input, textarea, select, [contenteditable]');
  if (key === 'Escape') {
    if (closeSides()) event.preventDefault();
  } else if (key.toLowerCase() === 'n' && !writing && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    newConversation();
  }
}

const icons = loadIcons();
async function start() {
  try {
    await icons.catch(loadIcons);
    await begin();
  } catch (error) {
    document.body.replaceChildren(
      h(
        'main',
        { class: 'start' },
        empty(
          t('start.failed', { message: messageOf(error) }),
          'error',
          button({ label: t('start.retry'), icon: 'retry', kind: 'main', onclick: start })
        )
      )
    );
    return;
  }
  page.panelOpen = panelFits.matches && panelWanted();
  document.body.replaceChildren(shell());
  // At once and not in the next frame, so an empty page is never seen.
  changed('app', 'open', 'run', 'composer', 'files', 'git', 'layout');
  drawNow();
  connect();
  followAddress();
  void loadMissingModels().catch(error => toast(messageOf(error), { kind: 'bad' }));
}

document.title = appName;
windows.key = provider => openSettings('providers', provider);
windows.project = () => openProjectDialog();
startTooltips();
globalThis.addEventListener('popstate', followAddress);
document.addEventListener('keydown', shortcuts);
// An error in the page itself is said and not swallowed. It is also in the console, for a report.
globalThis.addEventListener('error', event => {
  if (event.error) toast(t('state.failed', { message: messageOf(event.error) }), { kind: 'bad' });
});
globalThis.addEventListener('unhandledrejection', event => toast(t('state.failed', { message: messageOf(event.reason) }), { kind: 'bad' }));
void start();
