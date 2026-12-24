// The settings window: a menu of pages on the left, one page on the right. Changes wait until the user saves them, and closing asks first.
import { saveSettings } from '../actions/choices.ts';
import { drawOn } from '../core/changes.ts';
import { h, type IconName } from '../core/dom.ts';
import { page } from '../core/page.ts';
import { modelInfo, priceOf } from '../logic/models.ts';
import { Edits } from '../logic/settings-form.ts';
import { fold, note, tabs } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { askConfirm, openDialog, type Dialog } from '../parts/dialog.ts';
import { codeBox } from '../parts/code.ts';
import { setting } from '../parts/field.ts';
import { chooser, searchFrom, type Choice } from '../parts/menu.ts';
import { toast } from '../parts/toast.ts';
import { t } from '../texts/index.ts';
import type { CacheMode, Settings } from '../../src/types.ts';
import { askModel, modelChoices, modelLabel, priceText, thinkingChoices, thinkingName, thinkingNote } from './model-choice.ts';
import { appPage, projectData, promptsPage } from './settings-data.ts';
import { providersPage } from './settings-providers.ts';
import { serversPage } from './settings-servers.ts';
import { choiceRow, flagRow, numberRow, problemText, rowsOf, section, type Form } from './settings-rows.ts';

// --- Models ---
type ModelSetting = 'model' | 'summaryModel' | 'exploreModel';
function modelRow(form: Form, key: ModelSetting, usual?: Choice<string>): HTMLElement {
  const value = form.edits.get(key);
  const pick = (id: string) => form.edits.set(key, id);
  const other = async () => {
    const id = await askModel();
    if (id) {
      pick(id);
      form.touched();
      form.redraw();
    }
  };
  return choiceRow(form, key, {
    value,
    text: value ? modelLabel(value) : (usual?.label ?? ''),
    onpick: pick,
    foot: { label: t('models.other'), more: t('models.otherHint'), run: other },
    groups: () => [...(usual ? [{ choices: [usual] }] : []), ...modelChoices({ also: value })]
  });
}
let pricesOf = '';
function prices(form: Form): HTMLElement {
  const { edits } = form;
  pricesOf ||= edits.get('model');
  const model = pricesOf;
  const name = modelInfo(page.app, model).name;
  const texts = edits.priceTexts(model);
  const known = priceOf({ ...page.app, settings: { ...page.app.settings, priceOverrides: {} } }, model);
  const field = (part: 'input' | 'output') => {
    const input = h('input', {
      class: 'input',
      inputMode: 'decimal',
      autocomplete: 'off',
      value: texts[part],
      placeholder: known ? String(known[part]) : ''
    });
    input.addEventListener('input', () => {
      texts[part] = input.value;
      edits.setPrice(model, { ...texts });
      if (!edits.problems().has('priceOverrides')) last.showError('');
      form.touched();
    });
    return { input, control: h('span', { class: 'unit' }, input, t('unit.usd')) };
  };
  const own = edits.get('priceOverrides');
  const choose = (id: string) => {
    pricesOf = id;
    form.redraw();
  };
  const groups = () =>
    modelChoices({ also: model, all: true }).map(group => ({
      ...group,
      choices: group.choices.map(choice => (Object.hasOwn(own, choice.value) ? { ...choice, side: t('models.pricesOwn') } : choice))
    }));
  const which = chooser({
    label: t('models.pricesFor'),
    text: name,
    value: model,
    wide: true,
    groups,
    search: searchFrom(99),
    none: t('model.none'),
    foot: {
      label: t('models.other'),
      more: t('models.otherHint'),
      run: async () => {
        const id = await askModel();
        if (id) choose(id);
      }
    },
    onpick: choose
  });
  const first = setting({
    name: t('setting.priceInput.label'),
    hint: known
      ? t('setting.priceInput.hint', { model: name, price: priceText(model) })
      : t('setting.priceInput.hintUnknown', { model: name }),
    ...field('input')
  });
  const last = setting({ name: t('setting.priceOutput.label'), hint: t('setting.priceOutput.hint'), ...field('output') });
  form.rows.set('priceOverrides', last);
  return section(
    t('models.prices'),
    t('models.pricesText'),
    rowsOf(setting({ name: t('models.pricesFor'), control: which }).node, first.node, last.node)
  );
}
function modelsPage(form: Form): Node[] {
  const { edits } = form;
  const model = edits.get('model');
  const level = edits.get('thinkingLevel');
  const instructions = h('textarea', { class: 'input area', rows: 6, value: edits.get('systemPrompt') });
  const usual = setting({ name: t('setting.systemPrompt.label'), hint: t('setting.systemPrompt.hint'), control: instructions, tall: true });
  form.rows.set('systemPrompt', usual);
  instructions.addEventListener('input', () => {
    edits.set('systemPrompt', instructions.value);
    const problem = edits.problems().get('systemPrompt');
    usual.showError(problem ? problemText(problem) : '');
    form.touched();
  });
  return [
    section(
      t('models.defaults'),
      '',
      rowsOf(
        modelRow(form, 'model'),
        choiceRow(form, 'thinkingLevel', {
          value: level,
          text: thinkingName(model, level),
          groups: () => [{ choices: thinkingChoices(model) }],
          onpick: value => edits.set('thinkingLevel', value),
          hint: thinkingNote(model)
        }),
        usual.node
      )
    ),
    section(
      t('models.helpers'),
      '',
      rowsOf(
        modelRow(form, 'summaryModel', { value: '', label: t('models.same') }),
        modelRow(form, 'exploreModel', { value: '', label: t('models.cheapest'), more: t('models.cheapestIs') })
      )
    ),
    prices(form)
  ];
}

// --- The pages that are only rows ---
const spendingPage = (form: Form): Node[] => [
  section(
    t('spending.limits'),
    t('spending.limitsText'),
    rowsOf(
      ...(['budget', 'externalSpend', 'budgetAlert', 'dailyLimit', 'monthlyLimit', 'sessionLimit'] as const).map(key =>
        numberRow(form, key)
      )
    )
  ),
  section(
    t('spending.turn'),
    t('spending.turnText'),
    rowsOf(...(['turnLimit', 'maxRounds', 'maxTokens', 'webMaxUses'] as const).map(key => numberRow(form, key)))
  )
];
const cacheModes: CacheMode[] = ['5m', '1h', 'off'];
const contextPage = (form: Form): Node[] => [
  section(
    t('cache.title'),
    t('cache.text'),
    rowsOf(
      choiceRow(form, 'cacheMode', {
        value: form.edits.get('cacheMode'),
        text: t(`cacheMode.${form.edits.get('cacheMode')}`),
        groups: () => [
          { choices: cacheModes.map(value => ({ value, label: t(`cacheMode.${value}`), more: t(`cacheMode.about.${value}`) })) }
        ],
        onpick: value => form.edits.set('cacheMode', value)
      })
    )
  ),
  section(
    t('context.section'),
    '',
    rowsOf(numberRow(form, 'compactAt'), numberRow(form, 'compactKeep'), numberRow(form, 'trimTurnAt'), flagRow(form, 'pruneResults'))
  )
];
const codePage = (form: Form): Node[] => [
  section(
    t('code.section'),
    '',
    rowsOf(
      flagRow(form, 'projectInstructions'),
      flagRow(form, 'projectMap'),
      numberRow(form, 'commandTimeout'),
      numberRow(form, 'approvalTimeout')
    )
  ),
  ...projectData(form)
];
const careful: Settings['webCareful'][] = ['commands', 'all', 'off'];
const safetyPage = (form: Form): Node[] => [
  section(
    t('safety.section'),
    '',
    rowsOf(
      choiceRow(form, 'webCareful', {
        value: form.edits.get('webCareful'),
        text: t(`webCareful.${form.edits.get('webCareful')}`),
        groups: () => [
          { choices: careful.map(value => ({ value, label: t(`webCareful.${value}`), more: t(`webCareful.about.${value}`) })) }
        ],
        onpick: value => form.edits.set('webCareful', value)
      }),
      flagRow(form, 'offlineAuto'),
      flagRow(form, 'blockInstallScripts')
    )
  ),
  section(
    t('safety.rules'),
    t('safety.rulesText'),
    fold('safety-rules', [t('safety.rulesShow')], () => codeBox(page.app.safetyPrompt, { wrap: true }))
  )
];

type SettingsPage = 'providers' | 'model' | 'spending' | 'context' | 'code' | 'servers' | 'safety' | 'prompts' | 'app';
// `atOnce`: what is done on this page works right away, so there is nothing to save.
const pages: Record<SettingsPage, { icon: IconName; draw: (form: Form) => Node[]; settings: (keyof Settings)[]; atOnce?: true }> = {
  providers: { icon: 'key', draw: providersPage, settings: ['localRoom'], atOnce: true },
  model: { icon: 'model', draw: modelsPage, settings: ['systemPrompt', 'priceOverrides'] },
  spending: {
    icon: 'coins',
    draw: spendingPage,
    settings: [
      'budget',
      'externalSpend',
      'budgetAlert',
      'dailyLimit',
      'monthlyLimit',
      'sessionLimit',
      'turnLimit',
      'maxRounds',
      'maxTokens',
      'webMaxUses'
    ]
  },
  context: { icon: 'summary', draw: contextPage, settings: ['compactAt', 'compactKeep', 'trimTurnAt'] },
  code: { icon: 'code', draw: codePage, settings: ['commandTimeout', 'approvalTimeout', 'projectNotes'] },
  servers: { icon: 'plug', draw: serversPage, settings: [], atOnce: true },
  safety: { icon: 'shield', draw: safetyPage, settings: [] },
  prompts: { icon: 'template', draw: promptsPage, settings: ['templates'] },
  app: { icon: 'theme', draw: appPage, settings: ['openAtStart'] }
};
const names = Object.keys(pages) as SettingsPage[];

let current: { dialog: Dialog; go: (name: SettingsPage) => void; refresh: () => void } | null = null;
let last: SettingsPage = 'providers';
const askDiscard = () =>
  askConfirm({
    title: t('settings.discardTitle'),
    text: t('settings.discardText'),
    yes: t('settings.discard'),
    no: t('settings.keep'),
    danger: true
  });
// `provider`: whose key the user has to enter now.
export function openSettings(start?: SettingsPage, provider = '') {
  if (current) {
    if (start) current.go(start);
    return;
  }
  const edits = new Edits(() => page.app.settings);
  const menu = h('div');
  const content = h('div', { class: 'settings-page', id: 'settings-page', role: 'tabpanel', tabIndex: -1 });
  const state = h('div', { class: 'grow', role: 'status' });
  const save = button({ label: t('settings.save'), kind: 'main', onclick: () => store() });
  const form: Form = { edits, rows: new Map(), touched: () => refresh(), redraw: () => draw(true) };
  let name = start ?? last;

  function refresh() {
    const locked = edits.changed && edits.waitsForTasks && page.runs.size > 0;
    save.disabled = !edits.changed || locked;
    save.hidden = !edits.changed && !!pages[name].atOnce;
    const quiet = (text: string) => h('p', { class: 'quiet' }, text);
    state.replaceChildren();
    if (locked) state.append(note('warn', t('settings.locked')));
    else if (edits.changed) state.append(quiet(t('settings.unsaved')));
    else if (save.hidden) state.append(quiet(t('settings.atOnce')));
  }
  function draw(again = false) {
    const at = content.scrollTop;
    form.rows.clear();
    content.setAttribute('aria-label', t(`settings.page.${name}`));
    content.replaceChildren(...pages[name].draw(form));
    content.scrollTop = again ? at : 0;
    refresh();
  }
  function go(next: SettingsPage) {
    const focused = menu.contains(document.activeElement);
    name = next;
    last = next;
    menu.replaceChildren(
      tabs(
        t('settings.title'),
        names.map(value => ({ value, label: t(`settings.page.${value}`) })),
        name,
        go,
        {
          panel: content.id,
          class: 'settings-menu',
          vertical: true,
          icons: Object.fromEntries(names.map(value => [value, pages[value].icon]))
        }
      )
    );
    // On a phone the pages are in one row that scrolls sideways, and the open one can be at its far end.
    const chosen = menu.querySelector<HTMLElement>('[aria-selected="true"]');
    chosen?.scrollIntoView({ block: 'nearest', inline: 'center' });
    if (focused) chosen?.focus({ preventScroll: true });
    draw();
  }
  async function store() {
    const problems = edits.problems();
    if (problems.size) {
      // The first field with a problem comes into view, on whichever page it is.
      const [[key]] = problems;
      const where = names.find(item => pages[item].settings.includes(key));
      if (where && !pages[name].settings.includes(key)) go(where);
      if (key === 'priceOverrides') {
        pricesOf = edits.brokenPrice ?? pricesOf;
        draw(true);
      }
      for (const [field, problem] of problems) form.rows.get(field)?.showError(problemText(problem));
      const row = form.rows.get(key)?.node;
      row?.scrollIntoView({ block: 'center' });
      row?.querySelector<HTMLElement>('input, textarea')?.focus({ preventScroll: true });
      toast(t('settings.invalid'), { kind: 'bad' });
      return;
    }
    await saveSettings(edits.toSave());
    edits.clear();
    draw(true);
    toast(t('settings.saved'), { kind: 'good' });
  }
  pricesOf = '';
  menu.className = 'contents';
  const dialog = openDialog({
    title: t('settings.title'),
    size: 'wide tall',
    bare: true,
    body: h('div', { class: 'settings' }, menu, content),
    foot: [state, save],
    mayClose: async () => !edits.changed || (await askDiscard()),
    onclose: () => {
      current = null;
    }
  });
  current = { dialog, go, refresh };
  go(name);
  if (provider) content.querySelector<HTMLElement>(`#key-${provider}, #port-${provider}`)?.focus();
}
// A task that starts or ends decides whether everything can be saved.
export const watchSettings = () => drawOn(['run', 'app'], () => current?.refresh());
