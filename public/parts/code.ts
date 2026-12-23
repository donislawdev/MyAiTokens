// Code, output, and file contents, exactly as they are.
import { h } from '../core/dom.ts';
import { t } from '../texts/index.ts';
import { button } from './button.ts';
import { toast } from './toast.ts';

export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(t('state.copied'), { kind: 'good' });
  } catch {
    toast(t('state.copyFailed'), { kind: 'bad' });
  }
}
export function codeBox(
  text: string,
  { title = '', free = false, wrap = false, copyable = true }: { title?: string; free?: boolean; wrap?: boolean; copyable?: boolean } = {}
): HTMLElement {
  return h(
    'div',
    { class: `code-box${free ? ' free' : ''}${wrap ? ' wrap' : ''}` },
    title || copyable
      ? h(
          'div',
          { class: 'code-head' },
          h('span', { class: 'cut' }, title),
          copyable ? button({ label: t('action.copy'), icon: 'copy', small: true, kind: 'plain', onclick: () => copy(text) }) : null
        )
      : null,
    h('pre', { tabIndex: 0 }, revealed(text))
  );
}

// Characters that people cannot see (zero width, changed direction of the text, tags) are shown as marks, so that a file or a command
// cannot hide something or look different from what it does.
const invisible =
  /[\u{200B}-\u{200F}\u{2060}-\u{2064}\u{206A}-\u{206F}\u{180E}\u{034F}\u{115F}\u{1160}\u{3164}\u{FFA0}\u{FEFF}\u{202A}-\u{202E}\u{2066}-\u{2069}]|[\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;
export function revealed(text: string): (string | Node)[] {
  const parts: (string | Node)[] = [];
  let last = 0;
  for (const match of text.matchAll(invisible)) {
    const code = match[0].codePointAt(0)?.toString(16).toUpperCase().padStart(4, '0');
    parts.push(text.slice(last, match.index), h('span', { class: 'hidden-char', 'data-tip': t('diff.hidden') }, `U+${code}`));
    last = match.index + match[0].length;
  }
  return [...parts, text.slice(last)];
}
