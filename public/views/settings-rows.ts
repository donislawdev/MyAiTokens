// The rows that the pages of Settings are made of. Each one shows a setting, writes what the user changes into the edits, and can say what is wrong.
import { h, icon } from '../core/dom.ts';
import { numberRules, type Edits, type NumberSetting, type SettingProblem } from '../logic/settings-form.ts';
import { chooser, searchFrom, type Choice } from '../parts/menu.ts';
import { setting, toggle, type SettingRow } from '../parts/field.ts';
import { t } from '../texts/index.ts';
import type { Settings } from '../../src/types.ts';

export interface Form {
  edits: Edits;
  // Called after every change, so the footer of the window can offer to save it.
  touched: () => void;
  // Draws the open page again, for a change that other rows depend on.
  redraw: () => void;
  // The rows on the screen, to show a problem next to its field.
  rows: Map<keyof Settings, SettingRow>;
}
export const section = (title: string, text: string, ...parts: (Node | null)[]) => h('section', null, h('header', null, h('h3', null, title), text ? h('p', { class: 'quiet' }, text) : null), parts);
// A way out of the app that is as easy to find as any other button.
export const away = (label: string, href: string, kind = '') => h('a', { class: `button ${kind}`, href, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), h('span', null, label));
export const rowsOf = (...rows: (Node | null)[]) => h('div', null, rows);

type Flag = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];
const add = (form: Form, key: keyof Settings, row: SettingRow) => { form.rows.set(key, row); return row.node; };

export function problemText(problem: SettingProblem): string {
  if (problem.kind === 'prices') return t('settings.errorPrices');
  if (problem.kind === 'template') return t('settings.errorTemplate');
  if (problem.kind === 'long') return t('settings.errorLong', { max: problem.max });
  return t(problem.kind === 'whole' ? 'settings.errorWhole' : 'settings.errorRange', { min: problem.min, max: problem.max });
}
// The message under a field goes away as soon as the value is right. It appears when the user leaves the field, not while they type.
function check(form: Form, key: keyof Settings, appear: boolean) {
  const problem = form.edits.problems().get(key);
  if (appear || !problem) form.rows.get(key)?.showError(problem ? problemText(problem) : '');
}
export function numberRow(form: Form, key: NumberSetting): HTMLElement {
  const { unit } = numberRules[key], input = h('input', { class: 'input', inputMode: 'decimal', autocomplete: 'off', value: form.edits.numberText(key) });
  input.addEventListener('input', () => { form.edits.setNumber(key, input.value); check(form, key, false); form.touched(); });
  input.addEventListener('blur', () => check(form, key, true));
  return add(form, key, setting({ name: t(`setting.${key}.label`), hint: t(`setting.${key}.hint`), control: h('span', { class: 'unit' }, input, t(`unit.${unit}`)), input }));
}
export function flagRow(form: Form, key: Flag): HTMLElement {
  const control = toggle('', form.edits.get(key), on => { form.edits.set(key, on); form.touched(); }, { labelledBy: `flag-${key}` });
  const row = setting({ name: t(`setting.${key}.label`), hint: t(`setting.${key}.hint`), control });
  const name = row.node.querySelector('.setting-name');
  if (name) name.id = `flag-${key}`;
  return add(form, key, row);
}
type Chosen = 'cacheMode' | 'webCareful' | 'thinkingLevel' | 'model' | 'summaryModel' | 'exploreModel';
interface ChoiceOptions<T extends string> { value: T; text: string; groups: () => { label?: string; choices: Choice<T>[] }[]; onpick: (value: T) => unknown; foot?: { label: string; more?: string; run: () => unknown }; hint?: string }
export function choiceRow<T extends string>(form: Form, key: Chosen, { value, text, groups, onpick, foot, hint = '' }: ChoiceOptions<T>): HTMLElement {
  const label = t(`setting.${key}.label`), count = groups().reduce((sum, group) => sum + group.choices.length, 0);
  const control = chooser({ label, text, value, wide: true, groups, foot, search: searchFrom(count), none: t('model.none'), onpick: picked => { onpick(picked); form.touched(); form.redraw(); } });
  return add(form, key, setting({ name: label, hint: [t(`setting.${key}.hint`), hint].filter(Boolean).join(' '), control }));
}
