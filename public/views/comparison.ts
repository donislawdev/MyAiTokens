// What the same requests would have cost with other models. Read only when somebody opens it.
import { get } from '../core/api.ts';
import { h } from '../core/dom.ts';
import { page } from '../core/page.ts';
import { comparedModels, type Compared } from '../logic/comparison.ts';
import { fold, label, loaded } from '../parts/bits.ts';
import { table } from '../parts/table.ts';
import { difference, money, t } from '../texts/index.ts';
import type { Comparison } from '../../src/page-data.ts';

const name = ({ name: text, used, ready }: Compared) =>
  h('div', { class: 'row wrap near' }, text, used ? label(t('compare.used'), 'good') : null, ready ? null : label(t('compare.noKey')));
function comparisonTable(data: Comparison, period: 'compare.recent' | 'compare.conversation'): HTMLElement {
  if (!data.requests) return h('p', { class: 'quiet' }, t('compare.empty'));
  return h(
    'div',
    { class: 'stack' },
    h('p', null, t(period, { count: data.requests, paid: money(data.paid) })),
    table(
      [{ name: t('usage.column.model') }, { name: t('compare.cost'), right: true }, { name: t('compare.change'), right: true }],
      comparedModels(page.app, data).map(item => [name(item), money(item.cost), difference(item.change)])
    ),
    h('p', { class: 'fine' }, t('compare.guide')),
    data.left ? h('p', { class: 'fine' }, t('compare.left', { count: data.left })) : null
  );
}
export const comparison = (url: string, period: 'compare.recent' | 'compare.conversation') =>
  fold(url, [t('compare.title')], () =>
    loaded(
      () => get<Comparison>(url),
      data => comparisonTable(data, period)
    )
  );
