// The conversation: what was said, what was done, and what is happening right now.
import { drawOn } from '../core/changes.ts';
import { h, show, type Entry } from '../core/dom.ts';
import { busy, live, mode, model, openId, page, project, serverTools } from '../core/page.ts';
import { loading } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { writeMarkdown } from '../parts/markdown-view.ts';
import { t } from '../texts/index.ts';
import { decisions, writeOutputs } from './approval.ts';
import { statusCard } from './live-status.ts';
import { entries, thoughts } from './thread-entries.ts';
import { welcome } from './welcome.ts';

// The conversation follows the newest text for as long as the user stays at the end of it. Returns the button that goes there.
function followNewest(scroller: HTMLElement, inner: HTMLElement): HTMLElement {
  let follow = true;
  let shown: string | null = null;
  let before = 0;
  let running = false;
  const toEnd = () => {
    scroller.scrollTop = scroller.scrollHeight;
  };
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
    // A fast model ends together with its last words, which can fill more than one screen.
    const ended = running && !live();
    running = !!live();
    if (follow && page.open && (running || ended || distance() < 200)) toEnd();
    settle();
  });
  sizes.observe(inner);
  sizes.observe(scroller);
  settle();
  return latest;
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
  // The screen readers hear the state of the task, not every word of an answer while it is being written.
  status.setAttribute('role', 'status');

  drawOn(['open', 'app', 'composer'], () => {
    const waiting = page.opening !== null && page.opening !== openId();
    const items = entries();
    const first = !items.length && !busy();
    const instead: Entry[] = [];
    if (waiting && !page.open) instead.push({ key: 'loading', draw: loading });
    else if (first)
      instead.push({ key: 'welcome', stamp: JSON.stringify([mode(), project(), page.app.configured, !!serverTools()]), draw: welcome });
    show(start, instead);
    show(list, items);
  });
  drawOn(['open', 'run'], () => {
    const run = live();
    const writing = run?.draft ?? '';
    const reasoning = run?.thinking.trim() ?? '';
    draft.hidden = !writing && !reasoning;
    text.hidden = !writing;
    writeMarkdown(text, writing);
    show(
      thinking,
      reasoning ? [{ key: 'thinking', stamp: String(reasoning.length), draw: () => thoughts('thinking-now', model(), reasoning) }] : []
    );
    show(asks, decisions());
    writeOutputs();
    asks.hidden = !asks.childElementCount;
    status.replaceChildren(...(run ? [statusCard(run)] : []));
    now.hidden = !run;
  });

  return h('div', { class: 'conversation-area' }, scroller, followNewest(scroller, inner));
}
