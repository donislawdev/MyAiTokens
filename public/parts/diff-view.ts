// The comparison of a file before and after a change, and the text that Git prints for one.
import { h } from '../core/dom.ts';
import { diffLines, type DiffLine } from '../logic/diff.ts';
import { t } from '../texts/index.ts';
import { fold } from './bits.ts';
import { codeBox, revealed } from './code.ts';
import type { FilePayload } from '../../src/types.ts';

const longest = 1500;
const styles = { '+': ' added', '-': ' removed', ' ': '' };
const line = ({ type, text, oldNo, newNo }: DiffLine) =>
  h(
    'div',
    { class: `diff-line${styles[type]}` },
    h('span', null, oldNo ?? ''),
    h('span', null, newNo ?? ''),
    h('span', null, type.trim()),
    h('span', null, revealed(text))
  );
const gap = (text: string) => h('div', { class: 'diff-gap' }, text);

export function diffView(key: string, { before, after, left: around }: Pick<FilePayload, 'before' | 'after' | 'left'>): HTMLElement {
  const { hunks, added, removed, skippedAfter } = diffLines(before, after, 3, around);
  const rows: Node[] = [];
  let left = longest;
  for (const hunk of hunks) {
    if (left <= 0) break;
    if (hunk.skippedBefore > 0) rows.push(gap(t('diff.same', { count: hunk.skippedBefore })));
    rows.push(...hunk.lines.slice(0, left).map(line));
    left -= hunk.lines.length;
  }
  if (!hunks.length) rows.push(gap(t('diff.none')));
  else if (left < 0) rows.push(gap(t('diff.cut', { count: longest })));
  else if (skippedAfter > 0) rows.push(gap(t('diff.same', { count: skippedAfter })));
  const kind = before === null ? t('diff.new') : after === null ? t('diff.deleted') : '';
  return h(
    'div',
    { class: 'stack' },
    h(
      'div',
      { class: 'diff' },
      h('div', { class: 'code-head' }, h('span', null, [kind, t('diff.summary', { added, removed })].filter(Boolean).join(', '))),
      h('div', { class: 'diff-lines numbered', tabIndex: 0 }, rows)
    ),
    around
      ? h('p', { class: 'fine' }, t('diff.large'))
      : fold(`full-${key}`, [t('diff.full')], () =>
          h(
            'div',
            { class: 'sides' },
            codeBox(before ?? t('diff.noFile'), { title: t('diff.before'), copyable: before !== null }),
            codeBox(after ?? t('diff.gone'), { title: t('diff.after'), copyable: after !== null })
          )
        )
  );
}

// The lines of `git diff`, coloured by their first character.
export function gitView(text: string): HTMLElement {
  if (!text.trim()) return h('p', { class: 'quiet' }, t('git.noDifference'));
  const kindOf = (row: string) =>
    /^(diff |index |\+\+\+ |--- |new file|deleted file|similarity|rename )/.test(row)
      ? 'meta'
      : row.startsWith('@@')
        ? 'hunk'
        : row.startsWith('+')
          ? 'added'
          : row.startsWith('-')
            ? 'removed'
            : '';
  return h(
    'div',
    { class: 'diff' },
    h(
      'div',
      { class: 'diff-lines', tabIndex: 0 },
      text
        .replace(/\n$/, '')
        .split('\n')
        .map(row => h('div', { class: `diff-plain ${kindOf(row)}` }, revealed(row || ' ')))
    )
  );
}
