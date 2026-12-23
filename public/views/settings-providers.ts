// Settings: the providers and their keys. A key works as soon as it is connected, so nothing here waits for Save.
import { messageOf, post } from '../core/api.ts';
import { changed } from '../core/changes.ts';
import { h, icon } from '../core/dom.ts';
import { page } from '../core/page.ts';
import { refreshApp } from '../core/tasks.ts';
import { modelInfo } from '../logic/models.ts';
import { fold, label, note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { askConfirm } from '../parts/dialog.ts';
import { toggle } from '../parts/field.ts';
import { outside } from '../parts/markdown-view.ts';
import { toast } from '../parts/toast.ts';
import { country, day, t } from '../texts/index.ts';
import type { ProviderSummary } from '../../src/page-data.ts';
import type { DataUse, ModelInfo } from '../../src/types.ts';
import { away, section, type Form } from './settings-rows.ts';

const kept = ({ keptDays, keptModels }: DataUse) => !keptDays ? t('data.keptUnknown') : keptModels?.length ? t('data.keptModels', { models: keptModels.map(id => modelInfo(page.app, id).name).join(', '), days: keptDays }) : t('data.kept', { days: keptDays });
const dataFold = ({ id, company, dataUse }: ProviderSummary) => fold(`data-${id}`, [t('providers.data', { company })], () => h('div', { class: 'stack' },
  h('ul', { class: 'bullets' }, h('li', null, t(`data.training.${dataUse.training}`)), h('li', null, kept(dataUse)), dataUse.country ? h('li', null, t('data.country', { country: country(dataUse.country) })) : null),
  h('p', { class: 'fine' }, t('providers.dataChecked', { date: day(dataUse.checked) }), ' ', outside(t('providers.dataPage'), dataUse.page))));

// Whether a key can be saved on this computer. One from the environment is there after every start anyway.
const canSave = () => ['ready', 'unreadable'].includes(page.app.savedKeys.state);
const wherever = (saved: boolean) => t(saved && page.app.savedKeys.kind ? `providers.saved.${page.app.savedKeys.kind}` : 'providers.unsaved');
function savedKeysNote(): Node | null {
  const { state, kind } = page.app.savedKeys;
  if (state === 'opening') return note('warn', t('providers.opening'));
  if (state === 'unreadable') return note('warn', t('providers.unreadable'));
  return state === 'ready' ? null : note('', t(kind === 'linux' ? 'providers.noKeyring' : 'providers.noSafe'));
}

async function reload(form: Form) { await refreshApp(); changed('open', 'composer'); form.redraw(); }

function card(form: Form, provider: ProviderSummary): HTMLElement {
  const { id, assistant, company, configured, keySource, inEnvironment, hasWorkspace, workspaceId, keyPage, pricingPage } = provider, problem = h('div');
  const key = h('input', { class: 'input', id: `key-${id}`, type: 'password', autocomplete: 'off', spellcheck: false, maxLength: 500, placeholder: configured ? t('providers.keyReplace') : t('providers.keyPlaceholder'), 'aria-label': t('providers.key', { company }) });
  const workspace = hasWorkspace ? h('input', { class: 'input', autocomplete: 'off', spellcheck: false, maxLength: 200, value: workspaceId, 'aria-label': t('providers.workspace') }) : null;
  const connect = button({ label: configured ? t('providers.reconnect') : t('providers.connect'), kind: configured ? undefined : 'main', submit: true });
  // Hardly anybody needs it, and next to the key it looks like something that is missing.
  const more = workspace && fold(`workspace-${id}`, [t('providers.workspace')], () => h('div', { class: 'stack near' }, h('p', { class: 'fine' }, t('providers.workspaceHint')), workspace), { open: !!workspaceId });
  const fields = h('form', { class: 'provider-key' }, key, connect);
  // A key that is connected already is saved or forgotten at once. Otherwise the switch says what Connect does.
  let remember = canSave() && !inEnvironment ? !configured || keySource === 'safe' : undefined;
  const place = h('p', { class: 'fine' }, wherever(!!remember));
  const change = async (on: boolean) => {
    remember = on; place.replaceChildren(wherever(on));
    if (!configured) return;
    const { saved } = await post<{ saved: boolean }>('/api/connection/remember', { provider: id, remember: on }).catch(() => ({ saved: false }));
    if (!saved) toast(t(on ? 'providers.notSaved' : 'providers.notForgotten'), { kind: 'bad' });
    await reload(form);
  };
  // With a key in the field the button connects it. Without one it only asks the provider for its models again.
  key.addEventListener('input', () => connect.lastElementChild?.replaceChildren(key.value || !configured ? t('providers.connect') : t('providers.reconnect')));
  fields.addEventListener('submit', async event => {
    event.preventDefault();
    problem.replaceChildren();
    if (!key.value.trim() && !configured) { key.focus(); return; }
    connect.disabled = true; connect.setAttribute('aria-busy', 'true'); connect.lastElementChild?.replaceChildren(t('providers.checking'));
    try {
      const { models, saved } = await post<{ models: ModelInfo[]; saved: boolean | null }>('/api/connection', { provider: id, key: key.value.trim() || undefined, workspaceId: workspace?.value.trim(), remember });
      key.value = '';
      toast(t('providers.models', { count: models.length }), { kind: 'good' });
      if (saved === false) toast(t(remember ? 'providers.notSaved' : 'providers.notForgotten'), { kind: 'bad' });
      await reload(form);
    } catch (error) {
      problem.replaceChildren(note('bad', messageOf(error)));
      problem.scrollIntoView({ block: 'nearest' });
      connect.disabled = false; connect.removeAttribute('aria-busy'); connect.lastElementChild?.replaceChildren(key.value || !configured ? t('providers.connect') : t('providers.reconnect'));
    }
  });
  const disconnect = async () => {
    if (keySource === 'safe' && !await askConfirm({ title: t('providers.forgetTitle', { company }), text: t('providers.forgetText'), yes: t('providers.disconnect'), danger: true })) return;
    const { saved } = await post<{ saved: boolean }>('/api/disconnect', { provider: id });
    if (saved) toast(t(inEnvironment ? 'providers.disconnectedForNow' : 'providers.disconnected')); else toast(t('providers.notForgotten'), { kind: 'bad' });
    await reload(form);
  };
  return h('div', { class: 'card provider' },
    h('header', null, h('h4', null, assistant), h('span', { class: 'quiet grow' }, company), configured ? label(t('providers.connected'), 'good', 'done') : label(t('providers.notConnected'))),
    configured && remember === undefined ? h('p', { class: 'fine' }, t(keySource === 'environment' ? 'providers.fromEnvironment' : inEnvironment ? 'providers.insteadOfEnvironment' : 'providers.unsaved')) : null,
    fields, problem,
    remember === undefined ? null : h('div', { class: 'provider-saved' }, toggle(t('providers.remember'), remember, on => { void change(on); }), place),
    h('div', { class: 'row wrap' }, configured ? null : away(t('providers.getKey', { company }), keyPage, 'small'), h('span', { class: 'row grow fine' }, configured ? outside(t('providers.keys'), keyPage) : null, outside(t('providers.prices'), pricingPage)), configured ? button({ label: t('providers.disconnect'), kind: 'plain', small: true, onclick: disconnect }) : null),
    dataFold(provider), more);
}
const whatIsKey = () => fold('what-is-a-key', [t('providers.what')], () => h('ul', { class: 'bullets' }, (['1', '2', '3'] as const).map(part => h('li', null, t(`providers.what.${part}`)))), { open: !page.app.configured });
export const providersPage = (form: Form): Node[] => [section(t('settings.page.providers'), t('providers.intro'), whatIsKey(), savedKeysNote(), ...page.app.providers.map(provider => card(form, provider)), h('p', { class: 'row fine' }, icon('shield', 'small'), t('providers.private')))];
