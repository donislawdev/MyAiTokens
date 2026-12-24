// Things to fill in, switch, or choose from, and the row that a setting stands in.
import { h, icon, type IconName } from '../core/dom.ts';

// `h` with a label that is not visible, because the field already says what it is for.
export function searchField(label: string, oninput: (value: string) => void, value = ''): HTMLElement {
  const input = h('input', {
    class: 'input',
    type: 'search',
    placeholder: label,
    'aria-label': label,
    value,
    autocomplete: 'off',
    spellcheck: false
  });
  input.addEventListener('input', () => oninput(input.value));
  // Escape empties the field first. Only an empty one lets it through, for example to close the dialog.
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      event.stopPropagation();
      input.value = '';
      oninput('');
    }
  });
  return h('label', { class: 'search' }, icon('search'), input);
}

export function toggle(
  label: string,
  checked: boolean,
  onchange: (on: boolean) => void,
  { labelledBy = '', disabled = false, id = '' } = {}
): HTMLElement {
  const input = h('input', {
    type: 'checkbox',
    role: 'switch',
    id: id || undefined,
    checked,
    disabled,
    'aria-labelledby': labelledBy || undefined
  });
  input.addEventListener('change', () => onchange(input.checked));
  return h('label', { class: 'switch' }, input, h('span', { class: 'switch-track' }), label ? h('span', null, label) : null);
}

// A few choices side by side. The arrow keys move between them, as in any group of radio buttons.
function radios<T extends string>(
  node: HTMLElement,
  buttons: HTMLButtonElement[],
  values: readonly T[],
  value: T,
  onpick: (value: T) => void
) {
  const pick = (index: number, focus = false) => {
    buttons.forEach((item, at) => {
      item.setAttribute('aria-checked', String(at === index));
      item.tabIndex = at === index ? 0 : -1;
    });
    if (focus) buttons[index].focus();
  };
  pick(Math.max(0, values.indexOf(value)));
  buttons.forEach((item, index) =>
    item.addEventListener('click', () => {
      pick(index);
      onpick(values[index]);
    })
  );
  node.addEventListener('keydown', event => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    if (!by || at < 0) return;
    event.preventDefault();
    const next = (at + by + buttons.length) % buttons.length;
    pick(next, true);
    onpick(values[next]);
  });
  return node;
}
interface Segment<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
}
export function segments<T extends string>(label: string, choices: Segment<T>[], value: T, onpick: (value: T) => void): HTMLElement {
  const buttons = choices.map(choice => h('button', { type: 'button', role: 'radio' }, choice.icon && icon(choice.icon), choice.label));
  return radios(
    h('div', { class: 'segments', role: 'radiogroup', 'aria-label': label }, buttons),
    buttons,
    choices.map(choice => choice.value),
    value,
    onpick
  );
}
// The same with pictures instead of a bar.
export function pictures<T extends string>(
  label: string,
  choices: { value: T; label: string; picture: Node }[],
  value: T,
  onpick: (value: T) => void
): HTMLElement {
  const buttons = choices.map(choice =>
    h('button', { type: 'button', role: 'radio', class: 'theme', 'data-theme': choice.value }, choice.picture, choice.label)
  );
  return radios(
    h('div', { class: 'themes', role: 'radiogroup', 'aria-label': label }, buttons),
    buttons,
    choices.map(choice => choice.value),
    value,
    onpick
  );
}

// A setting: name, control, what it does, and what is wrong with the value. `connect` ties the texts to the control for screen readers.
let serial = 0;
export interface SettingRow {
  node: HTMLElement;
  showError: (text: string) => void;
}
export function setting({
  name,
  hint,
  control,
  input = control,
  tall = false
}: {
  name: string;
  hint?: string | Node;
  control: HTMLElement;
  input?: HTMLElement;
  tall?: boolean;
}): SettingRow {
  const id = `setting-${++serial}`;
  const error = h('p', { class: 'setting-error', id: `${id}-error`, hidden: true });
  const native = input.matches('input, textarea');
  if (native) {
    input.id = id;
    input.setAttribute('aria-describedby', `${id}-hint ${id}-error`);
  }
  const title = native ? h('label', { class: 'setting-name', for: id }, name) : h('span', { class: 'setting-name', id }, name);
  const node = h(
    'div',
    { class: `setting${tall ? ' tall' : ''}` },
    title,
    control,
    hint ? h('p', { class: 'setting-hint', id: `${id}-hint` }, hint) : null,
    error
  );
  return {
    node,
    showError: text => {
      error.textContent = text;
      error.hidden = !text;
      if (text) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  };
}
