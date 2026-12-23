// What the conversation shows when a task ended without an answer.
import { resume } from '../actions/conversations.ts';
import { h } from '../core/dom.ts';
import { modelName } from '../core/page.ts';
import { note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { mostMoney, t } from '../texts/index.ts';
import type { Notice } from '../../src/page-data.ts';
import type { WayOut } from '../../src/types.ts';
import { openSettings } from './settings.ts';

export function stoppedNote({ text, error, ways = [] }: Notice): HTMLElement {
  const label = ({ model, maxTokens, cost }: WayOut) => {
    const most = { cost: mostMoney(cost) };
    return model ? t('ways.model', { ...most, model: modelName(model) }) : t(maxTokens ? 'ways.shorter' : 'ways.goOn', most);
  };
  const tip = ({ model, maxTokens }: WayOut) =>
    model ? t('ways.modelHint') : maxTokens ? t('ways.shorterHint', { count: maxTokens }) : t('ways.goOnHint');
  const buttons = ways.length
    ? [
        ...ways.map((way, index) =>
          button({ label: label(way), kind: index ? undefined : 'main', small: true, tip: tip(way), onclick: () => resume(way) })
        ),
        button({ label: t('ways.limits'), kind: 'plain', small: true, onclick: () => openSettings('spending') })
      ]
    : [button({ label: t('message.tryAgain'), icon: 'retry', small: true, tip: t('message.tryAgainHint'), onclick: () => resume() })];
  return note(error ? 'bad' : '', h('div', { class: 'stack' }, h('p', null, text), h('div', { class: 'row wrap' }, buttons)));
}
