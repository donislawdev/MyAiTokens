// Draws text written by a model. The parser (logic/markdown.ts) returns data, and only the elements below can come out of it,
// so markup in the text stays text.
import { h, show } from '../core/dom.ts';
import { page } from '../core/page.ts';
import { hostOf, knownHosts, linkRisks } from '../logic/links.ts';
import { parseMarkdown, type Block, type Inline } from '../logic/markdown.ts';
import { t } from '../texts/index.ts';
import { codeBox } from './code.ts';
import { askConfirm } from './dialog.ts';

// A link that looks as if it could carry something out asks first (see logic/links.ts).
async function follow(address: string) {
  const risks = linkRisks(address, knownHosts(page.open?.messages ?? []));
  const text = h(
    'div',
    { class: 'stack' },
    h('p', null, t('link.why')),
    codeBox(address, { wrap: true, copyable: false }),
    h(
      'ul',
      { class: 'bullets' },
      risks.map(risk => h('li', null, t(`link.risk.${risk}`)))
    )
  );
  if (!risks.length || (await askConfirm({ title: t('link.title'), text, yes: t('link.open'), danger: true }))) {
    globalThis.open(address, '_blank', 'noopener,noreferrer');
  }
}
export function outside(text: string | Node, address: string): HTMLAnchorElement {
  const ask = (event: MouseEvent) => {
    if (event.button > 1) return;
    event.preventDefault();
    void follow(address);
  };
  // `auxclick` is the middle button, which would open a tab without asking.
  return h('a', { href: address, target: '_blank', rel: 'noopener noreferrer', 'data-tip': address, onclick: ask, onauxclick: ask }, text);
}

function inline(nodes: Inline[]): Node[] {
  return nodes.flatMap((node): Node[] => {
    if (node.type === 'text') return [document.createTextNode(node.text)];
    if (node.type !== 'link') return [h(node.type, null, node.text)];
    const host = hostOf(node.href);
    const seen = node.text.trim() === node.href || node.text.toLowerCase().includes(host.toLowerCase());
    // The real address of the site is always visible, because the text of a link can claim anything.
    return [outside(node.text, node.href), ...(seen ? [] : [h('span', { class: 'host' }, ` (${host})`)])];
  });
}
const lines = (rows: Inline[][]) => rows.flatMap((row, index) => (index ? [h('br'), ...inline(row)] : inline(row)));
const levels = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

function draw(block: Block): HTMLElement {
  switch (block.type) {
    case 'code':
      return codeBox(block.code, { title: block.lang, free: true });
    case 'heading':
      return h(levels[block.level - 1], null, inline(block.children));
    case 'paragraph':
      return h('p', null, lines(block.lines));
    case 'rule':
      return h('hr');
    case 'quote':
      return h('blockquote', null, block.blocks.map(draw));
    case 'list': {
      const items = block.items.map(item => h('li', null, lines(item.lines), item.blocks.map(draw)));
      return block.ordered ? h('ol', { start: block.start }, items) : h('ul', null, items);
    }
    case 'table': {
      const cell = (tag: 'th' | 'td') => (content: Inline[], column: number) =>
        h(tag, { class: block.align[column] === 'right' ? 'right' : undefined }, inline(content));
      return h(
        'div',
        { class: 'table-box' },
        h(
          'table',
          { class: 'table' },
          h('thead', null, h('tr', null, block.header.map(cell('th')))),
          h(
            'tbody',
            null,
            block.rows.map(row => h('tr', null, row.map(cell('td'))))
          )
        )
      );
    }
  }
}
// Blocks that did not change stay as they are, so an answer can grow without redrawing what is already read, selected, or scrolled.
export function writeMarkdown(box: Element, text: string) {
  show(
    box,
    parseMarkdown(text).map((block, index) => ({ key: String(index), stamp: JSON.stringify(block), draw: () => draw(block) }))
  );
}
export function prose(text: string, extra = ''): HTMLElement {
  const box = h('div', { class: `prose ${extra}` });
  writeMarkdown(box, text);
  return box;
}
