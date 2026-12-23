// What was spent: the totals, the last 30 days, each model, and each request.
import { refreshApp } from '../actions/tasks.ts';
import { get, post, download } from '../core/api.ts';
import { h, height } from '../core/dom.ts';
import { page } from '../core/page.ts';
import { budgetUse, modelInfo } from '../logic/models.ts';
import { readNumber } from '../logic/settings-form.ts';
import { budgetTime, rowKind } from '../logic/usage.ts';
import { fold, loaded, meter } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { askText, openDialog } from '../parts/dialog.ts';
import { table, type Cell } from '../parts/table.ts';
import { toast } from '../parts/toast.ts';
import { compact, dateTime, day, money, percent, plainNumber, t, wholeMoney } from '../texts/index.ts';
import type { UsageDay, UsageStats, UsageTotals } from '../../src/page-data.ts';
import type { UsageRow } from '../../src/types.ts';
import { comparison } from './comparison.ts';
import { openSettings } from './settings.ts';

const tile = (value: string, name: string, more = '') =>
  h(
    'div',
    { class: 'card tile' },
    h('span', { class: 'quiet' }, name),
    h('strong', null, value),
    more ? h('span', { class: 'fine' }, more) : null
  );
const requests = (count: number) => t('usage.requests', { count });

// Before anything was spent, an amount that is "left" would look like money that somebody has here.
export function budgetTexts(): { title: string; about: string } {
  const { spent, left, total } = budgetUse(page.app);
  return spent > 0
    ? {
        title: t('budget.left', { amount: wholeMoney(left) }),
        about: t('budget.of', { spent: wholeMoney(spent), total: wholeMoney(total) })
      }
    : { title: t('budget.limit', { total: wholeMoney(total) }), about: t('budget.fresh') };
}

function paceText(left: number, stats: UsageStats): string {
  const pace = stats.pace ?? 0;
  const time = budgetTime(left, stats);
  const amount = pace < 0.01 ? money(pace) : wholeMoney(pace);
  if (time.kind === 'empty') return '';
  if (time.kind === 'early' || time.kind === 'idle') return t(`usage.pace.${time.kind}`);
  return time.kind === 'days' ? t('usage.pace.days', { amount, count: time.days }) : t(`usage.pace.${time.kind}`, { amount });
}
function monthText({ month, monthEnd }: UsageStats): string {
  const { monthlyLimit } = page.app.settings;
  if (monthEnd === null) return requests(month.requests);
  return monthlyLimit > 0 && monthEnd > monthlyLimit
    ? t('usage.monthOver', { cost: wholeMoney(monthEnd), limit: wholeMoney(monthlyLimit) })
    : t('usage.monthEnd', { cost: wholeMoney(monthEnd) });
}
function tiles(stats: UsageStats): HTMLElement {
  const { total, week, month, compaction, pending } = stats;
  const { left, share, level } = budgetUse(page.app);
  const { title, about } = budgetTexts();
  const { externalSpend } = page.app.settings;
  const pace = paceText(left, stats);
  return h(
    'div',
    { class: 'stack' },
    h(
      'div',
      { class: 'card stack near' },
      h('span', { class: `budget-left ${level}` }, title),
      meter(share, level, about),
      h('span', { class: 'fine' }, about),
      externalSpend > 0 ? h('span', { class: 'fine' }, t('budget.elsewhere', { amount: wholeMoney(externalSpend) })) : null,
      pace ? h('span', { class: 'fine' }, pace) : null
    ),
    h(
      'div',
      { class: 'tiles' },
      tile(money(total.cost), t('usage.total'), requests(total.requests)),
      tile(money(month.cost), t('usage.month'), monthText(stats)),
      tile(money(week.cost), t('usage.week'), requests(week.requests)),
      total.saved
        ? tile(
            money(total.saved),
            t('usage.saved'),
            t('usage.savedHint', { share: percent(total.inputTokens ? total.cacheRead / total.inputTokens : 0) })
          )
        : null,
      total.thinkingTokens ? tile(compact(total.thinkingTokens), t('usage.thinking'), t('usage.thinkingHint')) : null,
      compaction.requests ? tile(money(compaction.cost), t('usage.summaries'), requests(compaction.requests)) : null,
      pending.requests ? tile(money(pending.cost), t('usage.open'), t('usage.openPart', { count: pending.requests })) : null
    )
  );
}

// One bar for each day. The part that no provider has confirmed stands on top of the rest, in its own colour.
function days(list: UsageDay[]): HTMLElement {
  const whole = ({ cost, estimated }: UsageDay) => cost + estimated;
  const most = Math.max(...list.map(whole));
  const unsure = list.some(entry => entry.estimated > 0);
  if (!most) return h('section', { class: 'stack' }, h('h3', null, t('usage.days')), h('p', { class: 'quiet' }, t('usage.quiet')));
  const about = (entry: UsageDay) => {
    const said = { date: day(entry.date), cost: money(whole(entry)), requests: requests(entry.requests) };
    return entry.estimated ? t('usage.dayOpen', { ...said, open: money(entry.estimated) }) : t('usage.dayOf', said);
  };
  const bar = (entry: UsageDay) => {
    const open = h('span', { class: 'open-cost', hidden: !entry.estimated });
    const settled = h('span', { hidden: !entry.cost });
    height(open, entry.estimated / most);
    height(settled, entry.cost / most);
    return h('div', { class: 'day', 'data-tip': about(entry) }, open, settled);
  };
  const busiest = t('usage.busiest', { cost: money(most) });
  const mark = (extra: string, text: string) => h('span', null, h('span', { class: `legend-mark ${extra}` }), text);
  return h(
    'section',
    { class: 'stack' },
    h('header', { class: 'row wrap' }, h('h3', { class: 'grow' }, t('usage.days')), h('span', { class: 'fine' }, busiest)),
    h(
      'div',
      { class: 'stack near' },
      h('div', { class: 'days', role: 'img', 'aria-label': `${t('usage.days')}. ${busiest}` }, list.map(bar)),
      h(
        'div',
        { class: 'legend fine' },
        h('span', null, day(list[0].date)),
        unsure ? h('span', { class: 'row wrap' }, mark('', t('usage.settled')), mark('open-cost', t('usage.open'))) : null,
        h('span', null, day(list.at(-1)!.date))
      )
    ),
    fold('usage-days', [t('usage.table')], () =>
      table(
        [
          { name: t('usage.column.date') },
          { name: t('usage.column.requests'), right: true },
          { name: t('usage.settled'), right: true },
          { name: t('usage.open'), right: true }
        ],
        list
          .filter(whole)
          .reverse()
          .map(entry => [day(entry.date), plainNumber(entry.requests), money(entry.cost), money(entry.estimated)])
      )
    )
  );
}

const models = (byModel: Record<string, UsageTotals>) =>
  h(
    'section',
    { class: 'stack' },
    h('h3', null, t('usage.models')),
    table(
      [
        { name: t('usage.column.model') },
        { name: t('usage.column.requests'), right: true },
        { name: t('usage.column.tokens'), right: true },
        { name: t('usage.column.saved'), right: true },
        { name: t('usage.column.cost'), right: true }
      ],
      Object.entries(byModel)
        .sort(([, a], [, b]) => b.cost - a.cost)
        .map(([id, item]) => [
          modelInfo(page.app, id).name,
          plainNumber(item.requests),
          t('usage.tokens', { input: compact(item.inputTokens), output: compact(item.outputTokens) }),
          money(item.saved),
          money(item.cost)
        ])
    )
  );

function tokensOf({ tokens }: UsageRow): Cell {
  const read = tokens.cache_read_input_tokens ?? 0;
  const written = tokens.cache_creation_input_tokens ?? 0;
  const thinking = tokens.output_tokens_details?.thinking_tokens ?? 0;
  const text = t('usage.tokens', {
    input: compact((tokens.input_tokens ?? 0) + read + written),
    output: compact(tokens.output_tokens ?? 0)
  });
  return read + written + thinking
    ? h(
        'span',
        { 'data-tip': t('usage.tokensMore', { thinking: compact(thinking), read: compact(read), written: compact(written) }) },
        text
      )
    : text;
}
function ledger(rows: UsageRow[], redraw: () => void): HTMLElement {
  const correct = async ({ id, cost }: UsageRow) => {
    const text = await askText({
      title: t('usage.correctTitle'),
      label: t('usage.correctLabel'),
      hint: t('usage.correctHint'),
      value: String(Number(cost.toFixed(6))),
      numeric: true,
      yes: t('conversation.save'),
      check: value => {
        const amount = readNumber(value);
        return amount !== null && amount >= 0 && amount <= 10000 ? null : t('usage.correctInvalid');
      }
    });
    if (text === null) return;
    await post(`/api/usage/${id}`, { cost: readNumber(text) });
    await refreshApp();
    toast(t('usage.corrected'), { kind: 'good' });
    redraw();
  };
  const status = (row: UsageRow) =>
    h(
      'div',
      { class: 'stack near' },
      h('span', null, t(`usage.kind.${rowKind(row)}`)),
      row.estimated ? button({ label: t('usage.correct'), small: true, onclick: () => correct(row) }) : null
    );
  return h(
    'section',
    { class: 'stack' },
    h('h3', null, t('usage.ledger')),
    h('p', { class: 'quiet' }, t('usage.ledgerText')),
    rows.length
      ? table(
          [
            { name: t('usage.column.date') },
            { name: t('usage.column.model') },
            { name: t('usage.column.tokens'), right: true },
            { name: t('usage.column.kind') },
            { name: t('usage.column.cost'), right: true }
          ],
          rows.map(row => [dateTime(row.created), modelInfo(page.app, row.model).name, tokensOf(row), status(row), money(row.cost)])
        )
      : h('p', { class: 'quiet' }, t('usage.none'))
  );
}

export function openSpending() {
  const box = h('div');
  const file = button({ label: t('usage.export'), icon: 'download', disabled: true, onclick: () => download('/api/usage/export.csv') });
  const load = () => Promise.all([get<UsageStats>('/api/usage/stats'), get<UsageRow[]>('/api/usage')]);
  const redraw = () =>
    box.replaceChildren(
      loaded(load, ([stats, rows]) => {
        file.disabled = !rows.length;
        return h(
          'div',
          { class: 'stack far' },
          tiles(stats),
          days(stats.days),
          Object.keys(stats.byModel).length ? models(stats.byModel) : null,
          comparison('/api/usage/comparison', 'compare.recent'),
          ledger(rows, redraw)
        );
      })
    );
  redraw();
  const dialog = openDialog({
    title: t('usage.title'),
    size: 'wide tall',
    body: box,
    foot: [
      button({
        label: t('usage.limits'),
        icon: 'settings',
        kind: 'plain',
        onclick: () => {
          dialog.close();
          openSettings('spending');
        }
      }),
      file
    ]
  });
}
