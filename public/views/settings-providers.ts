// Settings: the providers and their keys. A key works as soon as it is connected, so nothing here waits for Save.
import { messageOf, post } from '../core/api.ts';
import { changed } from '../core/changes.ts';
import { h, icon } from '../core/dom.ts';
import { page } from '../core/page.ts';
import { refreshApp } from '../core/tasks.ts';
import { modelInfo } from '../logic/models.ts';
import { fold, label, note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { outside } from '../parts/markdown-view.ts';
import { toast } from '../parts/toast.ts';
import { country, day, t } from '../texts/index.ts';
import type { ProviderSummary } from '../../src/page-data.ts';
import type { DataUse, ModelInfo } from '../../src/types.ts';
import { section, type Form } from './settings-rows.ts';

const kept = ({ keptDays, keptModels }: DataUse) => !keptDays ? t('data.keptUnknown') : keptModels?.length ? t('data.keptModels', { models: keptModels.map(id => modelInfo(page.app, id).name).join(', '), days: keptDays }) : t('data.kept', { days: keptDays });
const dataFold = ({ id, company, dataUse }: ProviderSummary) => fold(`data-${id}`, [t('providers.data', { company })], () => h('div', { class: 'stack' },
  h('ul', { class: 'bullets' }, h('li', null, t(`data.training.${dataUse.training}`)), h('li', null, kept(dataUse)), dataUse.country ? h('li', null, t('data.country', { country: country(dataUse.country) })) : null),
  h('p', { class: 'fine' }, t('providers.dataChecked', { date: day(dataUse.checked) }), ' ', outside(t('providers.dataPage'), dataUse.page))));

async function reload(form: Form) { await refreshApp(); changed('open', 'composer'); form.redraw(); }

function card(form: Form, provider: ProviderSummary): HTMLElement {
  const { id, assistant, company, configured, keySource, hasWorkspace, workspaceId, keyPage, pricingPage } = provider, problem = h('div');
  const key = h('input', { class: 'input', type: 'password', autocomplete: 'off', spellcheck: false, maxLength: 500, placeholder: configured ? t('providers.keyReplace') : t('providers.keyPlaceholder'), 'aria-label': t('providers.key', { company }) });
  const workspace = hasWorkspace ? h('input', { class: 'input', autocomplete: 'off', spellcheck: false, maxLength: 200, value: workspaceId, placeholder: t('providers.workspace'), 'aria-label': t('providers.workspace') }) : null;
  const connect = button({ label: configured ? t('providers.reconnect') : t('providers.connect'), kind: configured ? undefined : 'main', submit: true });
  const fields = h('form', { class: 'provider-key' }, key, workspace, connect);
  // With a key in the field the button connects it. Without one it only asks the provider for its models again.
  key.addEventListener('input', () => connect.lastElementChild?.replaceChildren(key.value || !configured ? t('providers.connect') : t('providers.reconnect')));
  fields.addEventListener('submit', async event => {
    event.preventDefault();
    problem.replaceChildren();
    if (!key.value.trim() && !configured) { key.focus(); return; }
    connect.disabled = true; connect.setAttribute('aria-busy', 'true'); connect.lastElementChild?.replaceChildren(t('providers.checking'));
    try {
      const { models } = await post<{ models: ModelInfo[] }>('/api/connection', { provider: id, key: key.value.trim() || undefined, workspaceId: workspace?.value.trim() });
      key.value = '';
      toast(t('providers.models', { count: models.length }), { kind: 'good' });
      await reload(form);
    } catch (error) {
      problem.replaceChildren(note('bad', messageOf(error)));
      problem.scrollIntoView({ block: 'nearest' });
      connect.disabled = false; connect.removeAttribute('aria-busy'); connect.lastElementChild?.replaceChildren(key.value || !configured ? t('providers.connect') : t('providers.reconnect'));
    }
  });
  const disconnect = async () => { await post('/api/disconnect', { provider: id }); toast(t('providers.disconnected')); await reload(form); };
  return h('div', { class: 'card provider' },
    h('header', null, h('h4', null, assistant), h('span', { class: 'quiet grow' }, company), configured ? label(t('providers.connected'), 'good', 'done') : label(t('providers.notConnected'))),
    configured ? h('p', { class: 'fine' }, t(keySource === 'environment' ? 'providers.fromEnvironment' : 'providers.fromMemory')) : null,
    fields, problem,
    h('div', { class: 'row wrap' }, h('span', { class: 'row grow fine' }, outside(t('providers.getKey'), keyPage), outside(t('providers.prices'), pricingPage)), configured ? button({ label: t('providers.disconnect'), kind: 'plain', small: true, onclick: disconnect }) : null),
    dataFold(provider));
}
export const providersPage = (form: Form): Node[] => [section(t('settings.page.providers'), t('providers.intro'), ...page.app.providers.map(provider => card(form, provider)), h('p', { class: 'row fine' }, icon('shield', 'small'), t('providers.private')))];
