// The panel on the right: figures of the conversation, everything the model did, and the files and Git of the project.
import { loadFile } from '../actions/conversations.ts';
import { stopProcess } from '../actions/project.ts';
import { get, messageOf } from '../core/api.ts';
import { changed, drawOn } from '../core/changes.ts';
import { h, icon, show, showOne, type Entry } from '../core/dom.ts';
import { live, mode, model, modelName, openId, page, summaryOf, waitingActions, type PanelTab } from '../core/page.ts';
import { finder } from '../logic/find.ts';
import { empty, fold, label, loaded, loading, note, pathText, tabs } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { codeBox } from '../parts/code.ts';
import { openDialog } from '../parts/dialog.ts';
import { searchField } from '../parts/field.ts';
import { dateTime, money, plainNumber, t } from '../texts/index.ts';
import type { ActionView, ProcessOutput, ProcessView } from '../../src/page-data.ts';
import type { ActionStatus } from '../../src/types.ts';
import { isCheck, nameOf, showDetails } from './action-details.ts';
import { comparison } from './comparison.ts';
import { gitPanel } from './git-panel.ts';
import { isPage, isPicture, openPage } from './page-preview.ts';
import { togglePanel } from './topbar.ts';

const shown = (tab: PanelTab) => () => page.panelOpen && page.panelTab === tab;

// --- Overview ---
function overview(): HTMLElement {
  const facts = h('div');
  const others = h('div');
  const rules = h('div');
  const box = h('div', { class: 'stack far' }, facts, others, rules);
  drawOn(['open', 'app', 'layout', 'run'], () => {
    if (!shown('overview')()) return;
    const { open } = page;
    const id = openId();
    const cost = id ? (summaryOf(id)?.cost ?? 0) : 0;
    const answers = open?.messages.filter(message => message.role === 'assistant').length ?? 0;
    const list: [string, string][] = [
      ...(open
        ? ([
            [t('overview.cost'), money(cost)],
            [t('overview.answers'), plainNumber(answers)]
          ] as [string, string][])
        : []),
      ...(open?.contextTokens ? ([[t('overview.context'), plainNumber(open.contextTokens)]] as [string, string][]) : []),
      ...(open?.cacheSaved ? ([[t('overview.saved'), money(open.cacheSaved)]] as [string, string][]) : []),
      [t('overview.model'), modelName(model())],
      ...(open ? ([[t('overview.started'), dateTime(open.session.created)]] as [string, string][]) : [])
    ];
    showOne(facts, JSON.stringify(list), () =>
      h(
        'dl',
        { class: 'facts' },
        list.flatMap(([name, value]) => [h('dt', null, name), h('dd', null, value)])
      )
    );
    // The cost is part of it, so an open comparison is read again after the next answer.
    others.hidden = !cost;
    showOne(others, JSON.stringify([id, cost]), () =>
      cost ? comparison(`/api/sessions/${id}/comparison`, 'compare.conversation') : h('div')
    );
    showOne(rules, JSON.stringify([id, open?.session.instructions]), () => {
      if (open) {
        return h(
          'div',
          { class: 'stack near' },
          h('h3', { class: 'panel-title' }, t('overview.instructions')),
          h('p', { class: 'fine' }, t(open.session.instructions ? 'overview.instructionsFixed' : 'overview.instructionsNone')),
          open.session.instructions ? codeBox(open.session.instructions, { wrap: true }) : null
        );
      }
      const text = h('textarea', {
        class: 'input area',
        rows: 5,
        maxLength: 16000,
        value: page.next.instructions,
        placeholder: t('overview.instructionsPlaceholder'),
        'aria-label': t('overview.instructions')
      });
      text.addEventListener('input', () => {
        page.next.instructions = text.value;
      });
      return h(
        'div',
        { class: 'stack near' },
        h('h3', { class: 'panel-title' }, t('overview.instructions')),
        text,
        h('p', { class: 'fine' }, t('overview.instructionsNew')),
        page.app.settings.systemPrompt
          ? fold('usual-instructions', [t('overview.instructionsUsual')], () => codeBox(page.app.settings.systemPrompt, { wrap: true }))
          : null
      );
    });
  });
  return box;
}

// --- Activity ---
const levels: Record<ActionStatus, '' | 'good' | 'warn' | 'bad' | 'link'> = {
  pending: 'warn',
  running: 'link',
  completed: 'good',
  failed: 'bad',
  rejected: '',
  interrupted: '',
  reverted: ''
};
function actionRow(action: ActionView): Entry {
  const { id, status } = action;
  const check = isCheck(action);
  const { icon: name, text } = nameOf(action);
  return {
    key: id,
    stamp: `${status} ${check}`,
    draw: () =>
      h(
        'div',
        { class: `list-row${status === 'reverted' ? ' off' : ''}` },
        icon(name, 'small'),
        h('button', { type: 'button', onclick: () => showDetails(action), 'data-tip': text }, h('span', { class: 'cut' }, text)),
        check ? label(t('activity.isCheck'), 'link') : null,
        label(t(`action.status.${status}`), levels[status])
      )
  };
}
function showOutput({ id, command }: ProcessView) {
  openDialog({
    title: t('activity.outputOf', { command }),
    body: loaded(
      () => get<ProcessOutput>(`/api/processes/${id}`),
      ({ output, dropped, left }) =>
        h(
          'div',
          { class: 'stack' },
          left ? note('warn', t('activity.processLeftNote')) : null,
          dropped ? h('p', { class: 'fine' }, t('activity.outputDropped', { count: dropped })) : null,
          codeBox(output || t('activity.outputNone'), { wrap: true })
        )
    )
  });
}
function endOf({ code, left }: ProcessView) {
  if (left) return h('span', { class: 'fine warn', 'data-tip': t('activity.processLeftNote') }, t('activity.processLeft'));
  // Without a code it did not end by itself.
  return h('span', { class: 'fine' }, code === null ? t('activity.processStopped') : t('activity.processEnded', { code: String(code) }));
}
const processRow = (item: ProcessView): Entry => ({
  key: item.id,
  stamp: `${item.running} ${item.code} ${item.left}`,
  draw: () =>
    h(
      'div',
      { class: 'list-row' },
      h('span', { class: item.running ? 'live-dot' : '' }),
      h(
        'button',
        { type: 'button', 'data-tip': item.command, onclick: () => showOutput(item) },
        h('span', { class: 'mono cut' }, item.command)
      ),
      item.running ? button({ label: t('action.stop'), icon: 'stop', small: true, onclick: () => stopProcess(item.id) }) : endOf(item)
    )
});
function activity(): HTMLElement {
  const processes = h('div', { class: 'list' });
  const list = h('div', { class: 'list' });
  const title = h('h3', { class: 'panel-title' }, t('activity.processes'));
  const box = h('div', { class: 'stack' }, title, processes, list);
  drawOn(['open', 'layout', 'app'], () => {
    if (!shown('activity')()) return;
    const running = page.open?.processes ?? [];
    const actions = page.open?.actions ?? [];
    title.hidden = processes.hidden = !running.length;
    show(processes, running.map(processRow));
    show(list, actions.length ? actions.toReversed().map(actionRow) : [{ key: '', draw: () => empty(t('activity.empty'), 'terminal') }]);
  });
  return box;
}

// --- Files ---
const most = 500;
function readFile(path: string) {
  if (isPicture(path)) {
    openPage(path);
    return;
  }
  openDialog({
    title: path,
    size: 'wide',
    body: loaded(
      () => loadFile(path),
      text => codeBox(text)
    )
  });
}
const fileRow = (path: string): Entry => ({
  key: path,
  draw: () =>
    h(
      'div',
      { class: 'list-row' },
      icon(isPicture(path) ? 'image' : 'file', 'small'),
      h('button', { type: 'button', onclick: () => readFile(path) }, pathText(path)),
      isPage(path)
        ? button({ label: t('files.page'), icon: 'web', only: 'icon', kind: 'plain', small: true, onclick: () => openPage(path) })
        : null
    )
});
const only = (stamp: string, draw: () => HTMLElement): Entry[] => [{ key: '', stamp, draw }];
function files(): HTMLElement {
  let query = '';
  let asking = '';
  let problem = '';
  let of = '';
  const list = h('div', { class: 'list' });
  const hint = h('p', { class: 'fine' });
  const find = searchField(t('files.filter'), value => {
    query = value;
    changed('files');
  });
  const load = async () => {
    const id = openId();
    if (!id || asking === id) return;
    asking = id;
    problem = '';
    try {
      const found = await get<{ files: string[]; capped: boolean }>(`/api/sessions/${id}/files`);
      if (id === openId()) page.files = found;
    } catch (error) {
      problem = messageOf(error);
    } finally {
      asking = '';
      changed('files');
    }
  };
  const rows = (id: string, found: string[]): Entry[] => {
    if (!id) return only('closed', () => empty(t('files.closed'), 'folder'));
    if (problem) return only(problem, () => note('bad', problem, button({ label: t('start.retry'), small: true, onclick: load })));
    if (!page.files) return only('loading', loading);
    if (found.length) return found.slice(0, most).map(fileRow);
    const some = page.files.files.length > 0;
    return only(String(some), () => empty(t(some ? 'files.none' : 'files.empty'), 'folder'));
  };
  drawOn(['files', 'open', 'layout'], () => {
    if (!shown('files')()) return;
    const id = openId() ?? '';
    if (of !== id) {
      of = id;
      problem = '';
    }
    if (id && !page.files && !problem) void load();
    const all = page.files?.files ?? [];
    const found = all.filter(finder(query));
    find.hidden = !all.length;
    hint.textContent = [
      found.length > most ? t('files.first', { count: most, total: found.length }) : '',
      page.files?.capped ? t('files.capped') : ''
    ]
      .filter(Boolean)
      .join(' ');
    show(list, rows(id, found));
  });
  return h('div', { class: 'stack' }, find, list, hint);
}

export function panel(): HTMLElement {
  const bodies: Record<PanelTab, HTMLElement> = { overview: overview(), activity: activity(), files: files(), git: gitPanel(shown('git')) };
  const bar = h('div', { class: 'contents' });
  const body = h('div', { class: 'panel-body', id: 'panel-body', role: 'tabpanel' }, Object.values(bodies));
  const box = h(
    'aside',
    { class: 'panel', 'aria-label': t('panel.label') },
    h(
      'div',
      { class: 'panel-head' },
      bar,
      button({ label: t('topbar.panelHide'), icon: 'close', only: 'icon', kind: 'plain', onclick: togglePanel })
    ),
    body
  );
  const pick = (tab: PanelTab) => {
    page.panelTab = tab;
    changed('layout');
  };
  drawOn(['layout', 'open', 'run', 'app'], () => {
    box.hidden = !page.panelOpen;
    // In a chat there is only something to list when it has used the tools of an MCP server.
    const chat: PanelTab[] = page.open?.actions.length ? ['overview', 'activity'] : ['overview'];
    const names: PanelTab[] = mode() === 'code' ? ['overview', 'activity', 'files', 'git'] : chat;
    if (!names.includes(page.panelTab)) {
      page.panelTab = 'overview';
      changed('layout');
    }
    const waiting = live() ? waitingActions().length : 0;
    showOne(bar, JSON.stringify([names, page.panelTab, waiting]), () =>
      names.length > 1
        ? tabs(
            t('panel.label'),
            names.map(value => ({ value, label: t(`panel.${value}`), count: value === 'activity' ? waiting : 0 })),
            page.panelTab,
            pick,
            { panel: body.id }
          )
        : h('h2', null, t('panel.overview'))
    );
    body.setAttribute('aria-label', t(`panel.${page.panelTab}`));
    for (const [name, node] of Object.entries(bodies)) node.hidden = name !== page.panelTab;
  });
  return box;
}
