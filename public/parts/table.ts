// A table with named columns. It scrolls sideways in a window that is too narrow for it.
import { h } from '../core/dom.ts';

export type Cell = Node | string;
export const table = (columns: { name: string; right?: boolean }[], rows: Cell[][]) =>
  h(
    'div',
    { class: 'table-box', tabIndex: 0 },
    h(
      'table',
      { class: 'table' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          columns.map(({ name, right }) => h('th', { scope: 'col', class: right ? 'right' : '' }, name))
        )
      ),
      h(
        'tbody',
        null,
        rows.map(cells =>
          h(
            'tr',
            null,
            cells.map((cell, at) => h('td', { class: columns[at].right ? 'right' : '' }, cell))
          )
        )
      )
    )
  );
