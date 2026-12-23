// Things that float above the page: menus, hints, messages. While a dialog is open, the browser ignores clicks on everything outside it,
// so they have to be put inside the topmost dialog.
export function topLayer(near?: Element | null): Element {
  return near?.closest('dialog') ?? [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
}

// Puts `box` below `anchor`, or above it when there is more room, and keeps it inside the window.
export function place(box: HTMLElement, anchor: Element, { gap = 4, center = false } = {}) {
  const at = anchor.getBoundingClientRect();
  const { width, height } = box.getBoundingClientRect();
  const edge = 8;
  const below = innerHeight - at.bottom - gap - edge;
  const above = at.top - gap - edge;
  const up = height > below && above > below;
  const left = center ? at.left + at.width / 2 - width / 2 : at.left;
  box.style.left = `${Math.max(edge, Math.min(left, innerWidth - width - edge))}px`;
  // Fixed to the side of the anchor, so a list that gets shorter while the user types stays next to it.
  box.style.top = up ? 'auto' : `${Math.min(at.bottom + gap, innerHeight - edge - Math.min(height, below))}px`;
  box.style.bottom = up ? `${innerHeight - at.top + gap}px` : 'auto';
  box.style.maxHeight = `${Math.max(120, up ? above : below)}px`;
}
