// The conversation: what was said, what was done, and what is happening right now.
import { edit, focusPrompt, fork, newConversation, resume, retry, stop } from '../actions/conversations.ts';
import { undo } from '../actions/project.ts';
import { drawOn } from '../core/changes.ts';
import { addText, composer, write } from '../core/composer.ts';
import { h, icon, show, type Entry } from '../core/dom.ts';
import { busy, company, live, mode, modelName, openId, page, project } from '../core/page.ts';
import { diffLines } from '../logic/diff.ts';
import { silence, type Live } from '../logic/runs.ts';
import { afterRefusal } from '../logic/models.ts';
import { stepText } from '../logic/steps.ts';
import {
  changesByQuestion,
  conversationItems,
  currentPlan,
  isDeclined,
  lastQuestion,
  switchHelps,
  writtenBy,
  type FileAction,
  type Item,
  type PlanStep,
  type Work
} from '../logic/turns.ts';
import { fold, loading, note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { copy } from '../parts/code.ts';
import { openDialog } from '../parts/dialog.ts';
import { segments } from '../parts/field.ts';
import { outside, prose, writeMarkdown } from '../parts/markdown-view.ts';
import { duration, money, plainNumber, rich, t, type TextKey } from '../texts/index.ts';
import type { Notice } from '../../src/page-data.ts';
import type { StoredMessage } from '../../src/types.ts';
import { nameOf, showDetails } from './action-details.ts';
import { decisions, writeOutputs } from './approval.ts';
import { priceText } from './model-choice.ts';
import { openProjectDialog } from './project-dialog.ts';
import { openSettings } from './settings.ts';
import { stoppedNote } from './stopped-note.ts';

// --- Before the first message ---
const starters = {
  chat: [
    ['code', 'chat.code'],
    ['idea', 'chat.idea'],
    ['pencil', 'chat.write'],
    ['question', 'chat.solve']
  ],
  code: [
    ['search', 'code.explain'],
    ['warning', 'code.review'],
    ['plus', 'code.build'],
    ['done', 'code.test']
  ]
} as const;
// An example that was put into the box and not changed is not the user's own text: another one takes its place, and it does not stay for the other kind.
const examples = () => [...starters.chat, ...starters.code].map(([, key]) => t(`starter.${key}.prompt`));
const dropExample = () => {
  if (examples().includes(composer.text)) write({ text: '' });
};
function welcome(): HTMLElement {
  const kind = mode();
  const ready = page.app.configured;
  const homeless = kind === 'code' && !project();
  const start = (key: Extract<TextKey, `starter.${string}.prompt`>) => {
    dropExample();
    addText(t(key));
    focusPrompt();
  };
  return h(
    'div',
    { class: 'welcome' },
    h(
      'header',
      null,
      h(
        'h2',
        { class: 'welcome-title' },
        t(homeless ? 'welcome.codeTitleFirst' : kind === 'code' ? 'welcome.codeTitle' : 'welcome.chatTitle')
      ),
      segments(
        t('welcome.kind'),
        [
          { value: 'chat', label: t('welcome.chat'), icon: 'chat' },
          { value: 'code', label: t('welcome.code'), icon: 'code' }
        ],
        kind,
        value => {
          if (value !== mode()) {
            dropExample();
            newConversation({ kind: value });
          }
        }
      ),
      h('p', { class: 'quiet' }, t(kind === 'code' ? 'welcome.codeHint' : 'welcome.chatHint'))
    ),
    !ready
      ? note(
          '',
          h(
            'div',
            { class: 'stack' },
            h('strong', null, t('welcome.connectTitle')),
            h('p', null, t('welcome.connectText')),
            button({ label: t('welcome.connect'), icon: 'key', kind: 'main', onclick: () => openSettings('providers') })
          )
        )
      : null,
    ready && homeless
      ? note(
          '',
          h(
            'div',
            { class: 'stack' },
            h('p', null, t('project.chooseHint')),
            button({ label: t('project.choose'), icon: 'folder', kind: 'main', onclick: () => openProjectDialog() })
          )
        )
      : null,
    h(
      'div',
      { class: 'stack' },
      h('h3', { class: 'fine' }, t('welcome.starters')),
      h(
        'div',
        { class: 'starters' },
        starters[kind].map(([name, key]) =>
          h(
            'button',
            { type: 'button', class: 'starter', onclick: () => start(`starter.${key}.prompt`) },
            icon(name),
            h('strong', null, t(`starter.${key}.title`)),
            h('span', { class: 'quiet' }, t(`starter.${key}.hint`))
          )
        )
      )
    )
  );
}

// --- One entry for each part of the conversation ---
function files(message: StoredMessage): HTMLElement | null {
  const list = message.content.filter(block => block.type === 'attachment');
  if (!list.length) return null;
  return h(
    'div',
    { class: 'message-files' },
    list.map(({ kind, name, blob }) => {
      const address = blob ? `/api/sessions/${openId()}/attachments/${blob}` : '';
      const gone = () =>
        h('span', { class: 'attachment' }, icon(kind === 'pdf' ? 'file' : 'image', 'small'), t('message.imageGone', { name }));
      if (!address) return gone();
      if (kind === 'pdf') {
        return h('a', { class: 'attachment', href: address, download: name }, icon('file', 'small'), h('span', { class: 'cut' }, name));
      }
      const image = h('img', { src: address, alt: name, 'data-tip': name });
      image.addEventListener('error', () => image.replaceWith(gone()));
      return image;
    })
  );
}
function questionEntry({ id, message, text, attached }: Extract<Item, { type: 'question' }>, editable: boolean): Entry {
  const editing = composer.editing === id;
  return {
    key: id,
    stamp: `${editable} ${editing}`,
    draw: () =>
      h(
        'article',
        { class: `message mine${editing ? ' edited' : ''}`, 'aria-label': t('message.you') },
        files(message),
        h('div', { class: 'bubble' }, text),
        attached ? h('p', { class: 'fine' }, t('message.attached', { count: attached })) : null,
        editable
          ? h(
              'div',
              { class: 'message-tools' },
              button({
                label: t('message.edit'),
                icon: 'pencil',
                kind: 'plain',
                small: true,
                tip: t('message.editHint'),
                onclick: () => edit(message)
              }),
              button({ label: t('action.copy'), icon: 'copy', only: 'icon', kind: 'plain', small: true, onclick: () => copy(text) })
            )
          : null
      )
  };
}
// What the provider of a web search wants to be shown with it. The server sends it as a page of its own that can only open links.
function searchNotice({ id, content }: StoredMessage): HTMLElement | null {
  const owner = content.find(block => block.type === 'web_search_tool_result')?.native?.provider;
  if (!page.app.providers.some(provider => provider.id === owner && provider.searchNotice)) return null;
  const frame = h('iframe', { class: 'suggestions', title: t('message.suggestions') });
  frame.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
  frame.src = `/api/sessions/${openId()}/search-notice/${id}`;
  return frame;
}
// A declined request has no answer yet, so it goes on from where it was and nothing that was done before is thrown away.
function afterDeclined(message: StoredMessage): HTMLElement[] {
  const other = switchHelps(message) ? afterRefusal(page.app, writtenBy(message)) : null;
  return [
    ...(other
      ? [
          button({
            label: t('declined.ask', { model: other.name }),
            icon: 'model',
            kind: 'main',
            small: true,
            tip: t('declined.askHint', { price: priceText(other.id) }),
            onclick: () => resume({ model: other.id })
          })
        ]
      : []),
    button({ label: t('message.tryAgain'), icon: 'retry', small: true, tip: t('message.tryAgainHint'), onclick: () => resume() })
  ];
}
function answerEntry(item: Extract<Item, { type: 'answer' }>, last: boolean, idle: boolean): Entry {
  const { id, message, text, sources } = item;
  const whole = !message.content.some(block => block.type === 'tool_use');
  const declined = isDeclined(message);
  const open = declined && last && idle;
  return {
    key: id,
    stamp: `${last} ${idle} ${open && JSON.stringify(page.app.models.map(model => model.id))}`,
    draw: () =>
      h(
        'article',
        { class: 'message' },
        prose(text),
        sources.length
          ? fold(
              `sources-${id}`,
              [t('message.sources', { count: sources.length })],
              () =>
                h(
                  'ul',
                  { class: 'bullets' },
                  sources.map(({ url, title }) => h('li', null, outside(title, url)))
                ),
              { open: sources.length <= 3 }
            )
          : null,
        searchNotice(message),
        open ? h('div', { class: 'row wrap' }, afterDeclined(message)) : null,
        whole
          ? h(
              'div',
              { class: 'message-tools' },
              button({ label: t('message.copyHint'), icon: 'copy', only: 'icon', kind: 'plain', small: true, onclick: () => copy(text) }),
              idle && last && !declined
                ? button({
                    label: t('message.retry'),
                    icon: 'retry',
                    kind: 'plain',
                    small: true,
                    tip: t('message.retryHint'),
                    onclick: retry
                  })
                : null,
              idle
                ? button({
                    label: t('message.fork'),
                    icon: 'fork',
                    kind: 'plain',
                    small: true,
                    tip: t('message.forkHint'),
                    onclick: () => fork(message)
                  })
                : null
            )
          : null
      )
  };
}
function workNode(part: Work, running: boolean): HTMLElement {
  if ('thinking' in part) {
    return fold(`thinking-${part.id}`, [icon('thinking', 'small'), t('message.thinking')], () => prose(part.thinking), {
      class: 'thinking'
    });
  }
  const {
    step: { id, tool, input, state }
  } = part;
  const { icon: name, key, what } = stepText(tool, input);
  return h(
    'div',
    { class: `step${state === 'failed' ? ' bad' : ''}`, id: `step-${id}` },
    icon(state === 'open' && running ? 'busy' : name, 'small'),
    h(
      'span',
      { class: 'cut', 'data-tip': what.length > 60 ? what : undefined },
      rich(key as 'step.other', { what: h('span', { class: 'mono' }, what) })
    ),
    state === 'failed'
      ? h('span', { class: 'bad' }, t('step.failed'))
      : state === 'open' && !running
        ? h('span', { class: 'quiet' }, t('step.open'))
        : null
  );
}
function workEntry({ id, work }: Extract<Item, { type: 'work' }>, running: boolean): Entry {
  const steps = work.filter(part => 'step' in part).length;
  return {
    key: id,
    stamp: JSON.stringify([running, work.map(part => ('step' in part ? part.step.state : part.id))]),
    draw: () => {
      const rows = () =>
        h(
          'div',
          null,
          work.map(part => workNode(part, running))
        );
      // Many finished steps take one line. While the model is still at it, they are all visible.
      return h('div', { class: 'steps' }, steps > 4 && !running ? fold(`steps-${id}`, [t('steps.count', { count: steps })], rows) : rows());
    }
  };
}

const lineCounts = new Map<string, string>();
function lineCount({ id, payload }: FileAction): string {
  if (payload.directory || payload.renameTo) return '';
  const known =
    lineCounts.get(id) ??
    (({ added, removed }) => `+${plainNumber(added)} -${plainNumber(removed)}`)(diffLines(payload.before, payload.after, 3, payload.left));
  lineCounts.set(id, known);
  return known;
}
function changesEntry(question: string, changes: FileAction[], idle: boolean): Entry {
  const open = changes.filter(change => change.status === 'completed');
  return {
    key: `changes-${question}`,
    stamp: JSON.stringify([idle, changes.map(change => [change.id, change.status])]),
    draw: () =>
      h(
        'section',
        { class: 'card flat stack near' },
        h(
          'div',
          { class: 'row' },
          h('strong', { class: 'grow' }, t('changes.title', { count: changes.length })),
          idle && open.length
            ? button({
                label: open.length > 1 ? t('changes.undoAll') : t('changes.undo'),
                icon: 'undo',
                kind: 'plain',
                small: true,
                tip: t('changes.undoHint'),
                onclick: () => undo(open)
              })
            : null
        ),
        h(
          'div',
          { class: 'list' },
          changes.map(change =>
            h(
              'div',
              { class: `list-row${change.status === 'reverted' ? ' off' : ''}` },
              icon(nameOf(change).icon, 'small'),
              h('button', { type: 'button', onclick: () => showDetails(change) }, h('span', { class: 'cut' }, nameOf(change).text)),
              h('span', { class: 'fine number' }, change.status === 'reverted' ? t('changes.undone') : lineCount(change))
            )
          )
        )
      )
  };
}
const planIcons = { done: 'done', in_progress: 'now' } as const;
const planClass = { done: ' done', in_progress: ' now' } as const;
const planText = { done: 'plan.done', in_progress: 'plan.now' } as const;
const has = <K extends string>(record: Record<K, unknown>, key: string): key is K => Object.hasOwn(record, key);
function planEntry(steps: PlanStep[]): Entry {
  const done = steps.filter(step => step.status === 'done').length;
  return {
    key: 'plan',
    stamp: JSON.stringify(steps),
    draw: () =>
      h(
        'section',
        { class: 'card flat' },
        fold(
          `plan-${openId()}`,
          [h('strong', null, t('plan.title')), h('span', { class: 'quiet' }, t('plan.progress', { done, total: steps.length }))],
          () =>
            h(
              'ol',
              { class: 'plan' },
              steps.map(({ text, status }) =>
                h(
                  'li',
                  { class: `plan-step${has(planClass, status) ? planClass[status] : ''}` },
                  icon(has(planIcons, status) ? planIcons[status] : 'todo', 'small'),
                  h('span', null, text),
                  h('span', { class: 'for-readers' }, t(has(planText, status) ? planText[status] : 'plan.todo'))
                )
              )
            ),
          { open: done < steps.length }
        )
      )
  };
}
function summaryEntry(): Entry {
  const read = () => {
    const summary = page.open?.compaction?.summary;
    if (summary) openDialog({ title: t('message.summaryTitle'), body: prose(summary) });
  };
  return {
    key: 'summarized',
    draw: () =>
      h(
        'div',
        { class: 'divider' },
        h('span', null, t('message.summarized')),
        button({ label: t('message.viewSummary'), kind: 'plain', small: true, onclick: read })
      )
  };
}

function entries(): Entry[] {
  const messages = page.open?.messages ?? [];
  const compaction = page.open?.compaction ?? null;
  const idle = !busy();
  const working = live()?.kind === 'run';
  const items = conversationItems(messages, { compaction });
  const changes = changesByQuestion(messages, page.open?.actions ?? [], !idle);
  const result: Entry[] = [];
  const newest = messages[lastQuestion(messages)]?.id;
  const summarizedUpTo = compaction ? messages.findIndex(message => message.id === compaction.from_id) : 0;
  const lastAnswer = items.findLast(item => item.type === 'answer');
  const last = items.at(-1);
  let question = '';
  const draw = (item: Item): Entry => {
    switch (item.type) {
      case 'question':
        return questionEntry(item, idle && messages.indexOf(item.message) >= summarizedUpTo);
      case 'author':
        return {
          key: item.id,
          draw: () => h('div', { class: 'author' }, icon('model', 'small'), item.model ? modelName(item.model) : t('message.assistant'))
        };
      case 'work':
        return workEntry(item, working && item === last);
      case 'answer':
        return answerEntry(item, item === lastAnswer && question === newest, idle);
      case 'summarized':
        return summaryEntry();
    }
  };
  const closeTurn = () => {
    const list = changes.get(question);
    if (list) result.push(changesEntry(question, list, idle));
  };
  for (const item of items) {
    if (item.type === 'question') {
      closeTurn();
      question = item.id;
    }
    result.push(draw(item));
  }
  closeTurn();
  const plan = currentPlan(messages);
  if (plan.length) result.push(planEntry(plan));
  return [...result, ...noticeEntries(idle && messages.at(-1)?.role === 'user')];
}
// What went wrong or has to be known. The buttons belong to the last problem, and only while there is something that can be sent again.
function noticeEntries(unanswered: boolean): Entry[] {
  const notices = live()?.notices ?? page.open?.lastRun?.notices ?? [];
  const offer = unanswered ? notices.findLastIndex(notice => notice.error) : -1;
  const plain = (notice: Notice) => note(notice.error ? 'bad' : '', notice.text);
  const list = [...notices, ...page.problems].map((notice, index): Entry => ({
    key: `notice-${index}`,
    stamp: JSON.stringify([notice, index === offer]),
    draw: () => (index === offer ? stoppedNote(notice) : plain(notice))
  }));
  if (unanswered && offer < 0) list.push({ key: 'unanswered', draw: () => stoppedNote({ text: t('message.unanswered'), error: false }) });
  return list;
}

// --- What is happening right now ---
function statusTitle({ stopping, waiting, kind, status }: Live): string {
  if (stopping) return t('live.stopping');
  if (waiting.size) return t('live.waiting', { count: waiting.size });
  return status || t(kind === 'compact' ? 'live.summarizing' : 'live.starting');
}
function statusFacts({ progress, turnCost }: Live): string {
  const request = progress
    ? [
        t('live.request', { round: progress.round }),
        t('live.input', { tokens: progress.inputTokens }),
        progress.outputTokens ? t('live.output', { tokens: progress.outputTokens }) : '',
        t('live.cost', { cost: money(progress.cost) })
      ]
    : [];
  return [...request, turnCost ? t('live.turnCost', { cost: money(turnCost) }) : ''].filter(Boolean).join(' - ');
}
// What it means that nothing has arrived for a while.
function silenceNote(run: Live, now: number): HTMLElement | null {
  const { why, ms } = silence(run, now);
  switch (why) {
    case 'lost':
      return note(
        'warn',
        t('live.lost', { company: company(), time: duration(ms) }),
        button({ label: t('action.stop'), small: true, onclick: stop })
      );
    case 'thinking':
      return h('p', { class: 'fine' }, t('live.thinking'));
    case 'waiting':
      return h('p', { class: 'fine' }, t('live.slow', { company: company() }));
    default:
      return null;
  }
}
function statusCard(run: Live): HTMLElement {
  const now = Date.now();
  const facts = statusFacts(run);
  return h(
    'div',
    { class: 'live' },
    h(
      'div',
      { class: 'live-head' },
      h('span', { class: `live-dot${run.waiting.size ? ' warn' : ''}` }),
      h('span', { class: 'cut' }, statusTitle(run)),
      h('span', { class: 'fine number' }, duration(now - run.startedAt))
    ),
    facts ? h('p', { class: 'fine number' }, facts) : null,
    silenceNote(run, now)
  );
}

export function thread(): HTMLElement {
  const start = h('div');
  const list = h('div', { class: 'thread' });
  const asks = h('div', { class: 'stack' });
  const draft = h('div', { class: 'message' });
  const thinking = h('div');
  const text = h('div', { class: 'prose writing' });
  const status = h('div');
  draft.append(thinking, text);
  const now = h('div', { class: 'stack far now' }, draft, asks, status);
  const inner = h('div', { class: 'reading' }, start, list, now);
  const scroller = h('div', { class: 'scroller', tabIndex: -1 }, inner);
  const latest = button({
    label: t('conversation.toLatest'),
    icon: 'down',
    small: true,
    class: 'to-latest',
    onclick: () => {
      follow = true;
      toEnd();
    }
  });
  // The screen readers hear the state of the task, not every word of an answer while it is being written.
  status.setAttribute('role', 'status');

  drawOn(['open', 'app', 'composer'], () => {
    const waiting = page.opening !== null && page.opening !== openId();
    const items = entries();
    const first = !items.length && !busy();
    show(
      start,
      waiting && !page.open
        ? [{ key: 'loading', draw: loading }]
        : first
          ? [{ key: 'welcome', stamp: JSON.stringify([mode(), project(), page.app.configured]), draw: welcome }]
          : []
    );
    show(list, items);
  });
  drawOn(['open', 'run'], () => {
    const run = live();
    const writing = run?.draft ?? '';
    const thoughts = run?.thinking.trim() ?? '';
    draft.hidden = !writing && !thoughts;
    text.hidden = !writing;
    writeMarkdown(text, writing);
    show(
      thinking,
      thoughts
        ? [
            {
              key: 'thinking',
              stamp: String(thoughts.length),
              draw: () =>
                fold('thinking-now', [icon('thinking', 'small'), t('message.thinking')], () => prose(thoughts), { class: 'thinking' })
            }
          ]
        : []
    );
    show(asks, decisions());
    writeOutputs();
    asks.hidden = !asks.childElementCount;
    status.replaceChildren(...(run ? [statusCard(run)] : []));
    now.hidden = !run;
  });

  // The conversation follows the newest text for as long as the user stays at the end of it.
  let follow = true;
  let shown: string | null = null;
  const toEnd = () => {
    scroller.scrollTop = scroller.scrollHeight;
  };
  const distance = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  const settle = () => {
    latest.hidden = distance() < 200 || !page.open;
  };
  scroller.addEventListener(
    'scroll',
    () => {
      if (distance() < 60) follow = true;
      else if (scroller.scrollTop < before) follow = false;
      before = scroller.scrollTop;
      settle();
    },
    { passive: true }
  );
  let before = 0;
  // Counted from the moment its messages are here, because an empty conversation has no end to go to.
  drawOn(['open'], () => {
    const id = page.open?.session.id ?? null;
    if (shown !== id) {
      shown = id;
      follow = true;
      if (id) toEnd();
      else scroller.scrollTop = 0;
    }
  });
  // The box to write in takes a part of the height, so the end also moves when that box grows.
  const sizes = new ResizeObserver(() => {
    if (follow && page.open && (live() || distance() < 200)) toEnd();
    settle();
  });
  sizes.observe(inner);
  sizes.observe(scroller);
  settle();
  return h('div', { class: 'conversation-area' }, scroller, latest);
}
