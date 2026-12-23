// Building the page. Text always goes in as text, never as HTML, so nothing that a model, a file, or a web page wrote can become markup.
type Child = Node | string | number | null | undefined | false;
type Attributes = { [name: `aria-${string}` | `data-${string}`]: string | number | boolean | undefined } & {
  class?: string;
  for?: string;
  role?: string;
};
type Properties<K extends keyof HTMLElementTagNameMap> = Partial<
  Omit<HTMLElementTagNameMap[K], 'children' | 'style' | 'dataset' | 'role' | 'list' | 'form'>
>;

// A property that the element has (`onclick`, `value`, `disabled`) is set; everything else becomes an attribute. `undefined` leaves it out.
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: (Properties<K> & Attributes) | null,
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined) continue;
    if (name === 'class') node.className = String(value);
    else if (name in node && !name.includes('-') && name !== 'role') Object.assign(node, { [name]: value });
    else node.setAttribute(name, String(value));
  }
  node.append(
    ...children
      .flat()
      .filter(child => child !== null && child !== undefined && child !== false)
      .map(child => (child instanceof Node ? child : String(child)))
  );
  return node;
}

export type IconName =
  | 'plus'
  | 'close'
  | 'check'
  | 'search'
  | 'chat'
  | 'code'
  | 'folder'
  | 'folder-plus'
  | 'file'
  | 'image'
  | 'pin'
  | 'pencil'
  | 'tag'
  | 'trash'
  | 'download'
  | 'upload'
  | 'settings'
  | 'more'
  | 'menu'
  | 'panel'
  | 'right'
  | 'down'
  | 'up'
  | 'stop'
  | 'attach'
  | 'template'
  | 'thinking'
  | 'shield'
  | 'web'
  | 'coins'
  | 'copy'
  | 'retry'
  | 'undo'
  | 'fork'
  | 'terminal'
  | 'info'
  | 'warning'
  | 'error'
  | 'done'
  | 'todo'
  | 'now'
  | 'busy'
  | 'question'
  | 'summary'
  | 'external'
  | 'home'
  | 'notes'
  | 'plan'
  | 'theme'
  | 'key'
  | 'model'
  | 'database'
  | 'git'
  | 'camera'
  | 'idea'
  | 'heart';
const svg = 'http://www.w3.org/2000/svg';
// An icon says nothing to a screen reader: the button or the text around it does.
export function icon(name: IconName, style = ''): SVGSVGElement {
  const picture = document.createElementNS(svg, 'svg');
  const use = document.createElementNS(svg, 'use');
  picture.setAttribute('class', `icon ${style}`.trim());
  picture.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#icon-${name}`);
  picture.append(use);
  return picture;
}
// The drawings are part of the page itself. Taken from their file one by one, each of them would appear a moment after its button.
export async function loadIcons() {
  const answer = await fetch('/icons.svg');
  const sheet = new DOMParser().parseFromString(await answer.text(), 'image/svg+xml').documentElement;
  for (const symbol of sheet.querySelectorAll('symbol')) symbol.id = `icon-${symbol.id}`;
  sheet.setAttribute('class', 'icons');
  sheet.setAttribute('aria-hidden', 'true');
  document.documentElement.append(document.importNode(sheet, true));
}

interface Kept {
  stamp: string;
  node: HTMLElement;
}
const lists = new WeakMap<Element, Map<string, Kept>>();
export interface Entry {
  key: string;
  stamp?: string;
  draw: () => HTMLElement;
}
// Shows `entries` in `box`. A node whose stamp has not changed stays where it is, with its focus, its scroll position, and the parts of it
// that the user opened. The stamp has to contain everything that the node shows.
const reachable = 'a[href], button, input, select, textarea, summary, [tabindex]';
export function show(box: Element, entries: Entry[]) {
  const before = lists.get(box) ?? new Map<string, Kept>();
  const after = new Map<string, Kept>();
  const [focusedKey, holder] = [...before].find(([, { node }]) => node.contains(document.activeElement)) ?? [];
  const position = holder
    ? [holder.node, ...holder.node.querySelectorAll(reachable)].findIndex(node => node === document.activeElement)
    : -1;
  for (const { key, stamp = '', draw } of entries) {
    const old = before.get(key);
    after.set(key, old?.stamp === stamp ? old : { stamp, node: draw() });
  }
  const nodes = [...after.values()].map(({ node }) => node);
  const stays = new Set(nodes);
  for (const { node } of before.values()) if (!stays.has(node)) node.remove();
  // Only what stands in the wrong place is moved, because moving a node takes the focus away from it.
  nodes.forEach((node, index) => {
    if (box.children[index] !== node) box.insertBefore(node, box.children[index] ?? null);
  });
  lists.set(box, after);
  // Someone who works with the keyboard stays on the same button when the part around it was drawn again.
  const drawn = focusedKey === undefined ? undefined : after.get(focusedKey)?.node;
  if (drawn && drawn !== holder?.node && position >= 0) {
    const target = [drawn, ...drawn.querySelectorAll(reachable)][position];
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }
}
// A single part that is drawn again only when something it shows has changed.
export const showOne = (box: Element, stamp: string, draw: () => HTMLElement | null) => {
  show(box, [{ key: 'one', stamp, draw: () => draw() ?? h('span', { hidden: true }) }]);
};

export const width = (node: HTMLElement, share: number) => {
  node.style.width = `${Math.max(0, Math.min(1, share)) * 100}%`;
};
export const height = (node: HTMLElement, share: number) => {
  node.style.height = `${Math.max(0, Math.min(1, share)) * 100}%`;
};
