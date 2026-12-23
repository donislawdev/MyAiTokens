// The list of conversations, with what is left of the budget below it.
import {
  deleteConversation,
  editTags,
  exportConversation,
  importConversation,
  newConversation,
  openConversation,
  pin,
  rename
} from '../actions/conversations.ts';
import { appName } from '../core/brand.ts';
import { changed, drawOn } from '../core/changes.ts';
import { get, messageOf } from '../core/api.ts';
import { h, icon, show, showOne, type Entry } from '../core/dom.ts';
import { openId, page } from '../core/page.ts';
import { isTexts, readPreference, savePreference } from '../core/preferences.ts';
import { groupsOf, allTags, inShownOrder, type Group } from '../logic/groups.ts';
import { budgetUse } from '../logic/models.ts';
import { baseName } from '../logic/paths.ts';
import { meter } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { searchField } from '../parts/field.ts';
import { menuButton, type MenuItem } from '../parts/menu.ts';
import { toast } from '../parts/toast.ts';
import { money, t, wholeMoney } from '../texts/index.ts';
import type { SearchHit } from '../../src/page-data.ts';
import type { SessionSummary } from '../../src/types.ts';
import { donateLink, gitHubLink } from './project-links.ts';
import { openSettings } from './settings.ts';
import { budgetTexts, openSpending } from './spending.ts';

const folded = new Set(readPreference('foldedGroups', [], isTexts));
let hits: SearchHit[] | null = null;
// What the list showed last: its order, and the groups that were open only because of a conversation in them.
let shownOrder: SessionSummary[] = [];
let openedByWork = new Set<string>();
let tag = '';

export function conversationMenu(id: string, title: string, pinned: boolean): { items: MenuItem[] }[] {
  const running = page.runs.has(id);
  return [
    {
      items: [
        { label: t('conversation.rename'), icon: 'pencil', run: () => rename(id) },
        { label: pinned ? t('conversation.unpin') : t('conversation.pin'), icon: 'pin', run: () => pin(id, !pinned) },
        { label: t('conversation.tags'), icon: 'tag', run: () => editTags(id) }
      ]
    },
    {
      items: [
        {
          label: t('conversation.exportMarkdown'),
          more: t('conversation.exportMarkdownHint'),
          icon: 'download',
          disabled: running,
          run: () => exportConversation(id, 'markdown')
        },
        {
          label: t('conversation.exportJson'),
          more: t('conversation.exportJsonHint'),
          icon: 'download',
          disabled: running,
          run: () => exportConversation(id, 'json')
        }
      ]
    },
    { items: [{ label: t('conversation.delete'), icon: 'trash', bad: true, disabled: running, run: () => deleteConversation(id) }] }
  ];
}

function status(id: string): string {
  const live = page.runs.get(id);
  if (!live) return '';
  if (live.waiting.size) return t('sidebar.waiting');
  return t(live.kind === 'compact' ? 'sidebar.summarizing' : 'sidebar.working');
}
function row(session: SessionSummary, snippet = ''): Entry {
  const { id, title, cost, pinned, tags, mode, repo } = session;
  const open = (page.opening ?? openId()) === id;
  const working = status(id);
  const waiting = !!page.runs.get(id)?.waiting.size;
  const place = pinned && mode === 'code' ? baseName(repo) : '';
  return {
    key: id,
    stamp: JSON.stringify([title, cost, pinned, tags, open, working, snippet]),
    draw: () =>
      h(
        'div',
        { class: `conversation${open ? ' open' : ''}` },
        h(
          'button',
          { type: 'button', class: 'conversation-open', 'aria-current': open ? 'page' : undefined, onclick: () => openConversation(id) },
          h('span', { class: 'conversation-title cut' }, title),
          h(
            'span',
            { class: 'conversation-facts' },
            working
              ? [h('span', { class: `live-dot${waiting ? ' warn' : ''}` }), h('span', { class: waiting ? 'warn' : '' }, working)]
              : snippet
                ? h('span', { class: 'cut' }, snippet)
                : [
                    h('span', { class: 'number', 'data-tip': t('sidebar.cost') }, money(cost)),
                    place && h('span', { class: 'cut' }, place),
                    ...tags.map(name => h('span', { class: 'cut' }, `#${name}`))
                  ]
          )
        ),
        menuButton(t('conversation.more', { title }), () => conversationMenu(id, title, !!pinned), {
          small: true,
          tip: t('conversation.moreHere')
        })
      )
  };
}
function head(group: Group, closed: boolean): Entry {
  const { key, kind, name, folder, sessions } = group;
  const title = kind === 'project' ? name : kind === 'pinned' ? t('sidebar.pinned') : t('sidebar.chat');
  const flip = () => {
    if (folded.has(key)) folded.delete(key);
    else folded.add(key);
    savePreference('foldedGroups', [...folded].slice(-100));
    changed('app');
  };
  return {
    key: `group ${key}`,
    stamp: JSON.stringify([closed, sessions.length]),
    draw: () =>
      h(
        'div',
        { class: 'group-head' },
        h(
          'button',
          { type: 'button', 'aria-expanded': !closed, onclick: flip, 'data-tip': folder || undefined },
          icon('right', 'small'),
          h('span', { class: 'cut' }, title),
          h('span', { class: 'number' }, sessions.length)
        ),
        kind === 'pinned'
          ? null
          : button({
              label: t('sidebar.newIn', { folder: title }),
              icon: 'plus',
              only: 'icon',
              kind: 'plain',
              small: true,
              onclick: () => newConversation({ kind: kind === 'project' ? 'code' : 'chat', folder })
            })
      )
  };
}
// `held`: somebody is pointing at the list, so nothing moves.
function entries(held: boolean): Entry[] {
  const sessions = held ? inShownOrder(page.app.sessions, shownOrder) : page.app.sessions;
  shownOrder = sessions;
  const tagged = (session: SessionSummary) => !tag || session.tags.includes(tag);
  if (hits) {
    return hits.flatMap(hit => {
      const session = sessions.find(item => item.id === hit.id);
      return session && tagged(session) ? [row(session, hit.snippet)] : [];
    });
  }
  const opened = openedByWork;
  openedByWork = new Set();
  return groupsOf(sessions.filter(tagged)).flatMap(group => {
    const { key } = group;
    // A group never hides the open conversation or one that is working.
    const inUse = group.sessions.some(({ id }) => id === openId() || page.runs.has(id)) || (held && opened.has(key));
    if (folded.has(key) && inUse) openedByWork.add(key);
    const closed = folded.has(key) && !inUse;
    return [head(group, closed), ...(closed ? [] : group.sessions.map(session => row(session)))];
  });
}

let timer: ReturnType<typeof setTimeout> | undefined;
let latest = 0;
function search(text: string) {
  clearTimeout(timer);
  const query = text.trim();
  const turn = ++latest;
  if (query.length < 2) {
    hits = null;
    changed('app');
    return;
  }
  timer = setTimeout(async () => {
    try {
      const found = await get<SearchHit[]>(`/api/search?q=${encodeURIComponent(query.slice(0, 200))}`);
      if (turn === latest) {
        hits = found;
        changed('app');
      }
    } catch (error) {
      toast(messageOf(error), { kind: 'bad' });
    }
  }, 250);
}

function budget(): HTMLElement {
  const { settings, spentToday, spentMonth } = page.app;
  const { share, level } = budgetUse(page.app);
  const { title, about } = budgetTexts();
  const running = [...page.runs.values()].reduce((sum, run) => sum + (run.progress?.cost ?? 0), 0);
  return h(
    'button',
    { type: 'button', class: 'budget', 'data-tip': t('budget.openHint'), onclick: () => openSpending() },
    h('span', { class: `budget-left ${level}` }, title),
    meter(share, level, about),
    h('span', { class: 'fine' }, about),
    settings.dailyLimit > 0
      ? h('span', { class: 'fine' }, t('budget.today', { spent: wholeMoney(spentToday), limit: wholeMoney(settings.dailyLimit) }))
      : null,
    settings.monthlyLimit > 0
      ? h('span', { class: 'fine' }, t('budget.month', { spent: wholeMoney(spentMonth), limit: wholeMoney(settings.monthlyLimit) }))
      : null,
    running > 0.00005 ? h('span', { class: 'fine' }, t('budget.running', { amount: money(running) })) : null
  );
}

export function sidebar(): HTMLElement {
  const tags = h('div', { class: 'tag-row' });
  const list = h('nav', { class: 'conversations', 'aria-label': t('sidebar.label') });
  // A click also leaves the focus on a row. Only somebody who came with the keyboard is still there.
  const inHand = () => list.matches(':hover') || !!list.querySelector(':focus-visible');
  for (const leaving of ['pointerleave', 'focusout']) list.addEventListener(leaving, () => changed('app'));
  const money_ = h('div');
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  const importer = button({ label: t('sidebar.import'), icon: 'upload', only: 'icon', kind: 'plain', onclick: () => file.click() });
  file.addEventListener('change', async () => {
    const [chosen] = file.files ?? [];
    file.value = '';
    if (chosen) {
      try {
        await importConversation(chosen);
      } catch (error) {
        toast(messageOf(error), { kind: 'bad' });
      }
    }
  });
  const fresh = button({ label: t('sidebar.new'), icon: 'plus', class: 'new-conversation', onclick: () => newConversation({}) });
  fresh.append(h('kbd', { 'aria-hidden': true }, 'N'));

  drawOn(['app', 'open', 'run'], () => {
    const names = allTags(page.app.sessions);
    if (!names.includes(tag)) tag = '';
    showOne(tags, JSON.stringify([names, tag]), () =>
      names.length
        ? h(
            'div',
            { class: 'tag-row' },
            names.map(name =>
              h(
                'button',
                {
                  type: 'button',
                  class: 'label',
                  'aria-pressed': name === tag,
                  'data-tip': t('sidebar.filterByTag', { tag: name }),
                  onclick: () => {
                    tag = name === tag ? '' : name;
                    changed('app');
                  }
                },
                `#${name}`
              )
            )
          )
        : null
    );
    const shown = entries(inHand());
    show(
      list,
      shown.length
        ? shown
        : [
            {
              key: 'none',
              stamp: String(!!hits || !!tag),
              draw: () => h('p', { class: 'empty' }, hits || tag ? t('sidebar.noMatch') : t('sidebar.empty'))
            }
          ]
    );
    const { spent, spentToday, spentMonth, settings } = page.app;
    showOne(
      money_,
      JSON.stringify([
        spent,
        spentToday,
        spentMonth,
        settings.budget,
        settings.externalSpend,
        settings.dailyLimit,
        settings.monthlyLimit,
        settings.budgetAlert,
        [...page.runs.values()].map(run => run.progress?.cost)
      ]),
      budget
    );
    warnAboutBudget();
  });
  return h(
    'aside',
    { class: 'sidebar', 'aria-label': t('sidebar.label') },
    h('div', { class: 'brand' }, h('img', { src: '/favicon.svg', alt: '' }), h('span', { class: 'grow cut' }, appName), importer, file),
    h('div', { class: 'sidebar-top' }, fresh, searchField(t('sidebar.search'), search), tags),
    list,
    h(
      'div',
      { class: 'sidebar-foot' },
      money_,
      button({ label: t('sidebar.settings'), icon: 'settings', kind: 'plain', onclick: () => openSettings() }),
      h('div', { class: 'sidebar-links' }, gitHubLink({ kind: 'plain', small: true }), donateLink({ kind: 'plain', small: true }))
    )
  );
}

// Once, at the moment when the warning level is reached, and not each time the page is opened.
let warned: boolean | null = null;
function warnAboutBudget() {
  const {
    settings: { budgetAlert }
  } = page.app;
  const { share } = budgetUse(page.app);
  const over = budgetAlert > 0 && share >= budgetAlert / 100;
  if (over && warned === false) {
    toast(t('budget.alert', { share: `${Math.round(share * 100)}%` }), {
      icon: 'coins',
      action: { label: t('budget.open'), run: () => openSpending() }
    });
  }
  warned = over;
}
