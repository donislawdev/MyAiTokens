// A window above the page. It is built when it opens and gone when it closes. The browser keeps the focus inside it and gives it back.
import { h } from '../core/dom.ts';
import { t } from '../texts/index.ts';
import { button } from './button.ts';
import { rescueToasts } from './toast.ts';

interface Options {
  title: string;
  size?: 'narrow' | 'wide' | 'wide tall';
  body: Node;
  foot?: Node[];
  // Asked before the user closes it. `false` keeps it open.
  mayClose?: () => boolean | Promise<boolean>;
  onclose?: () => void;
  // Without a frame of its own: the body fills the dialog and scrolls by itself.
  bare?: boolean;
}
export interface Dialog {
  node: HTMLDialogElement;
  close: () => void;
}

let count = 0;
export function openDialog({ title, size, body, foot, mayClose, onclose, bare }: Options): Dialog {
  const id = `dialog-${++count}`;
  let asking = false;
  const close = () => {
    if (node.open) node.close();
  };
  const leave = async () => {
    if (asking) return;
    asking = true;
    try {
      if (!mayClose || (await mayClose())) close();
    } finally {
      asking = false;
    }
  };
  const node = h(
    'dialog',
    { class: `dialog ${size ?? ''}`, 'aria-labelledby': id },
    h(
      'header',
      { class: 'dialog-head' },
      h('h2', { id }, title),
      button({
        label: t('action.close'),
        icon: 'close',
        only: 'icon',
        kind: 'plain',
        onclick: () => {
          void leave();
        }
      })
    ),
    bare ? body : h('div', { class: 'dialog-body' }, body),
    foot?.length ? h('footer', { class: 'dialog-foot' }, foot) : null
  );
  // A click beside the dialog closes it, but not when the mouse was pressed inside, for example while selecting text.
  let outside = false;
  node.addEventListener('pointerdown', event => {
    outside = event.target === node;
  });
  node.addEventListener('click', event => {
    if (outside && event.target === node) void leave();
  });
  node.addEventListener('keydown', event => {
    // An open menu inside the dialog takes this Escape for itself.
    if (event.key !== 'Escape' || event.defaultPrevented || node.querySelector('.popup:popover-open')) return;
    event.preventDefault();
    void leave();
  });
  node.addEventListener('cancel', event => {
    if (event.target === node) {
      event.preventDefault();
      void leave();
    }
  });
  node.addEventListener('close', event => {
    if (event.target !== node) return;
    rescueToasts(node);
    node.remove();
    onclose?.();
  });
  document.body.append(node);
  node.showModal();
  return { node, close };
}

// Asks before something that cannot simply be undone. The button says what happens, not "OK".
export function askConfirm({
  title,
  text,
  yes,
  no = t('action.cancel'),
  danger = false
}: {
  title: string;
  text: string | Node;
  yes: string;
  no?: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise(resolve => {
    let agreed = false;
    const cancel = button({ label: no, onclick: () => dialog.close() });
    const dialog = openDialog({
      title,
      size: 'narrow',
      body: typeof text === 'string' ? h('p', null, text) : text,
      onclose: () => resolve(agreed),
      foot: [
        cancel,
        button({
          label: yes,
          kind: danger ? 'danger' : 'main',
          onclick: () => {
            agreed = true;
            dialog.close();
          }
        })
      ]
    });
    // The safe answer has the focus, so Enter does no harm.
    if (danger) cancel.focus();
    else dialog.node.querySelector<HTMLButtonElement>('.dialog-foot .main')?.focus();
  });
}

// Asks for one line of text. `check` returns what is wrong with it, or null. Resolves to null when the user cancels.
export function askText({
  title,
  label,
  hint,
  value = '',
  yes,
  maxLength,
  numeric,
  check = () => null
}: {
  title: string;
  label: string;
  hint?: string;
  value?: string;
  yes: string;
  maxLength?: number;
  numeric?: boolean;
  check?: (value: string) => string | null;
}): Promise<string | null> {
  return new Promise(resolve => {
    let answer: string | null = null;
    const input = h('input', {
      class: 'input',
      id: 'ask-text',
      value,
      maxLength: maxLength ?? 1000,
      autocomplete: 'off',
      inputMode: numeric ? 'decimal' : 'text',
      'aria-describedby': 'ask-text-hint'
    });
    const wrong = h('p', { class: 'bad', role: 'alert' });
    const form = h(
      'form',
      { class: 'stack' },
      h('label', { for: input.id }, label),
      input,
      hint ? h('p', { class: 'quiet', id: 'ask-text-hint' }, hint) : null,
      wrong
    );
    const save = () => {
      const problem = check(input.value.trim());
      if (problem) {
        wrong.textContent = problem;
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        return;
      }
      answer = input.value.trim();
      dialog.close();
    };
    form.addEventListener('submit', event => {
      event.preventDefault();
      save();
    });
    const dialog = openDialog({
      title,
      size: 'narrow',
      body: form,
      onclose: () => resolve(answer),
      foot: [button({ label: t('action.cancel'), onclick: () => dialog.close() }), button({ label: yes, kind: 'main', onclick: save })]
    });
    input.focus();
    input.select();
  });
}
