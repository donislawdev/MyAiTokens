// The hint for a button or a value: anything with data-tip. It appears under the pointer and also when the keyboard reaches the button.
import { h } from '../core/dom.ts';
import { place, topLayer } from './layer.ts';

const tip = h('div', { class: 'tooltip', popover: 'manual', role: 'tooltip', id: 'tooltip' });
let timer: ReturnType<typeof setTimeout> | undefined;
let current: Element | null = null;

// A button that is drawn again or goes away takes its hint along, although no pointer left it.
const gone = new MutationObserver(() => {
  if (current && !current.isConnected) hide();
});
function hide() {
  gone.disconnect();
  clearTimeout(timer);
  current?.removeAttribute('aria-describedby');
  current = null;
  if (tip.matches(':popover-open')) tip.hidePopover();
}
function showFor(target: Element, delay: number) {
  if (target === current) return;
  hide();
  current = target;
  gone.observe(document.body, { childList: true, subtree: true });
  timer = setTimeout(() => {
    const text = (target as HTMLElement).dataset.tip;
    // Not while its own menu is open, because the hint would cover it.
    if (!text || !target.isConnected || target.getAttribute('aria-expanded') === 'true') return;
    tip.textContent = text;
    topLayer(target).append(tip);
    if (target.getAttribute('aria-label') !== text) target.setAttribute('aria-describedby', tip.id);
    tip.showPopover();
    place(tip, target, { center: true });
  }, delay);
}
const owner = (event: Event) => (event.target instanceof Element ? event.target.closest('[data-tip]') : null);
export function startTooltips() {
  document.addEventListener('pointerover', event => {
    const target = owner(event);
    if (!target) hide();
    else if (event.pointerType !== 'touch') showFor(target, 500);
  });
  document.addEventListener('focusin', event => {
    const target = owner(event);
    if (target?.matches(':focus-visible')) showFor(target, 300);
    else hide();
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener(
    'keydown',
    event => {
      if (event.key === 'Escape') hide();
    },
    true
  );
  document.addEventListener('scroll', hide, true);
}
