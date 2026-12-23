// What a running task is doing right now, how long it has taken, and what it has cost so far.
import { stop } from '../actions/conversations.ts';
import { h } from '../core/dom.ts';
import { company } from '../core/page.ts';
import { silence, type Live } from '../logic/runs.ts';
import { note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { duration, money, t } from '../texts/index.ts';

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
export function statusCard(run: Live): HTMLElement {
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
