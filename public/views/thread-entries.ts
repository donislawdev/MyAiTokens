// The parts of a conversation, one entry for each: a question, an answer, the work between them, changed files, the plan, and problems.
import { edit, fork, resume, retry } from '../actions/conversations.ts';
import { undo } from '../actions/project.ts';
import { composer } from '../core/composer.ts';
import { h, icon, type Entry } from '../core/dom.ts';
import { busy, live, modelName, openId, page } from '../core/page.ts';
import { diffLines } from '../logic/diff.ts';
import { afterRefusal, providerOf } from '../logic/models.ts';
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
import { fold, note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { copy } from '../parts/code.ts';
import { openDialog } from '../parts/dialog.ts';
import { outside, prose } from '../parts/markdown-view.ts';
import { plainNumber, rich, t } from '../texts/index.ts';
import type { Notice } from '../../src/page-data.ts';
import type { StoredMessage } from '../../src/types.ts';
import { nameOf, showDetails } from './action-details.ts';
import { priceText } from './model-choice.ts';
import { stoppedNote } from './stopped-note.ts';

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
export function thoughts(key: string, model: string, text: string): HTMLElement {
  const title = t(providerOf(page.app, model)?.showsAllReasoning ? 'message.thinkingAll' : 'message.thinking');
  return fold(key, [icon('thinking', 'small'), title], () => prose(text), { class: 'thinking' });
}
function workNode(part: Work, running: boolean): HTMLElement {
  if ('thinking' in part) {
    return thoughts(`thinking-${part.id}`, part.model, part.thinking);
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

export function entries(): Entry[] {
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
