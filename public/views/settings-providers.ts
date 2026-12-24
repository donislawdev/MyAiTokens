// Settings: the providers and their keys. A key works as soon as it is connected, so nothing here waits for Save.
import { post } from '../core/api.ts';
import { h, icon } from '../core/dom.ts';
import { page } from '../core/page.ts';
import { modelInfo } from '../logic/models.ts';
import { fold, label, note } from '../parts/bits.ts';
import { button, linkButton } from '../parts/button.ts';
import { askConfirm } from '../parts/dialog.ts';
import { toggle } from '../parts/field.ts';
import { outside } from '../parts/markdown-view.ts';
import { toast } from '../parts/toast.ts';
import { country, day, t } from '../texts/index.ts';
import type { OnlineSummary } from '../../src/page-data.ts';
import type { DataUse, ModelInfo } from '../../src/types.ts';
import { connectForm, reload } from './connect-form.ts';
import { localSection } from './settings-local.ts';
import { section, type Form } from './settings-rows.ts';

function kept({ keptDays, keptModels }: DataUse): string {
  if (!keptDays) return t('data.keptUnknown');
  return keptModels?.length
    ? t('data.keptModels', { models: keptModels.map(id => modelInfo(page.app, id).name).join(', '), days: keptDays })
    : t('data.kept', { days: keptDays });
}
const dataFold = ({ id, company, dataUse }: OnlineSummary) =>
  fold(`data-${id}`, [t('providers.data', { company })], () =>
    h(
      'div',
      { class: 'stack' },
      h(
        'ul',
        { class: 'bullets' },
        h('li', null, t(`data.training.${dataUse.training}`)),
        h('li', null, kept(dataUse)),
        dataUse.country ? h('li', null, t('data.country', { country: country(dataUse.country) })) : null
      ),
      h(
        'p',
        { class: 'fine' },
        t('providers.dataChecked', { date: day(dataUse.checked) }),
        ' ',
        outside(t('providers.dataPage'), dataUse.page)
      )
    )
  );

// Whether a key can be saved on this computer. One from the environment is there after every start anyway.
const canSave = () => ['ready', 'unreadable'].includes(page.app.savedKeys.state);
const wherever = (saved: boolean) =>
  t(saved && page.app.savedKeys.kind ? `providers.saved.${page.app.savedKeys.kind}` : 'providers.unsaved');
function savedKeysNote(): Node | null {
  const { state, kind } = page.app.savedKeys;
  if (state === 'opening') return note('warn', t('providers.opening'));
  if (state === 'unreadable') return note('warn', t('providers.unreadable'));
  return state === 'ready' ? null : note('', t(kind === 'linux' ? 'providers.noKeyring' : 'providers.noSafe'));
}

// `saved` is what the switch says. After it was moved, `provider` is only as new as the last answer of the server.
async function disconnect(form: Form, { id, company, keySource, inEnvironment }: OnlineSummary, saved: boolean) {
  if (
    (saved || keySource === 'safe') &&
    !(await askConfirm({
      title: t('providers.forgetTitle', { company }),
      text: t('providers.forgetText'),
      yes: t('providers.disconnect'),
      danger: true
    }))
  ) {
    return;
  }
  const { saved: forgotten } = await post<{ saved: boolean }>('/api/disconnect', { provider: id });
  if (forgotten) toast(t(inEnvironment ? 'providers.disconnectedForNow' : 'providers.disconnected'));
  else toast(t('providers.notForgotten'), { kind: 'bad' });
  await reload(form);
}
// Where the key comes from, when there is nothing to choose about saving it.
function origin({ keySource, inEnvironment }: OnlineSummary): HTMLElement {
  const elsewhere = inEnvironment ? 'providers.insteadOfEnvironment' : 'providers.unsaved';
  return h('p', { class: 'fine' }, t(keySource === 'environment' ? 'providers.fromEnvironment' : elsewhere));
}
function links(provider: OnlineSummary, leave: () => Promise<void>): HTMLElement {
  const { configured, company, keyPage, pricingPage } = provider;
  return h(
    'div',
    { class: 'row wrap' },
    configured ? null : linkButton({ label: t('providers.getKey', { company }), href: keyPage, small: true }),
    h(
      'span',
      { class: 'row grow fine' },
      configured ? outside(t('providers.keys'), keyPage) : null,
      outside(t('providers.prices'), pricingPage)
    ),
    configured ? button({ label: t('providers.disconnect'), kind: 'plain', small: true, onclick: leave }) : null
  );
}
const keyField = ({ id, company, configured }: OnlineSummary) =>
  h('input', {
    class: 'input',
    id: `key-${id}`,
    type: 'password',
    autocomplete: 'off',
    spellcheck: false,
    maxLength: 500,
    placeholder: t(configured ? 'providers.keyReplace' : 'providers.keyPlaceholder'),
    'aria-label': t('providers.key', { company })
  });
const workspaceField = (value: string) =>
  h('input', {
    class: 'input',
    autocomplete: 'off',
    spellcheck: false,
    maxLength: 200,
    value,
    'aria-label': t('providers.workspace')
  });
function card(form: Form, provider: OnlineSummary): HTMLElement {
  const { id, assistant, company, configured, keySource, inEnvironment, hasWorkspace, workspaceId } = provider;
  const key = keyField(provider);
  const workspace = hasWorkspace ? workspaceField(workspaceId) : null;
  // Hardly anybody needs it, and next to the key it looks like something that is missing.
  const more =
    workspace &&
    fold(
      `workspace-${id}`,
      [t('providers.workspace')],
      () => h('div', { class: 'stack near' }, h('p', { class: 'fine' }, t('providers.workspaceHint')), workspace),
      { open: !!workspaceId }
    );
  // A key that is connected already is saved or forgotten at once. Otherwise the switch says what Connect does.
  let remember = canSave() && !inEnvironment ? !configured || keySource === 'safe' : undefined;
  const place = h('p', { class: 'fine' }, wherever(!!remember));
  const warnUnless = (saved: boolean | null, wanted: boolean | undefined) => {
    if (saved === false) toast(t(wanted ? 'providers.notSaved' : 'providers.notForgotten'), { kind: 'bad' });
  };
  const change = async (on: boolean) => {
    remember = on;
    place.replaceChildren(wherever(on));
    if (!configured) return;
    const { saved } = await post<{ saved: boolean }>('/api/connection/remember', { provider: id, remember: on }).catch(() => ({
      saved: false
    }));
    warnUnless(saved, on);
    await reload(form);
  };
  const { node, problem, rename } = connectForm({
    fields: [key],
    main: !configured,
    // With a key in the field the button connects it. Without one it only asks the provider for its models again.
    verb: () => t(configured && !key.value ? 'providers.reconnect' : 'providers.connect'),
    waiting: t('providers.checking'),
    send: () => {
      if (key.value.trim() || configured) return send();
      key.focus();
      return false;
    }
  });
  const send = async () => {
    // The switch can be moved while the provider is still answering.
    const wanted = remember;
    const { models, saved } = await post<{ models: ModelInfo[]; saved: boolean | null }>('/api/connection', {
      provider: id,
      key: key.value.trim() || undefined,
      workspaceId: workspace?.value.trim(),
      remember: wanted
    });
    key.value = '';
    toast(t('providers.models', { count: models.length }), { kind: 'good' });
    warnUnless(saved, wanted);
    await reload(form);
  };
  key.addEventListener('input', rename);
  return h(
    'div',
    { class: 'card provider' },
    h(
      'header',
      null,
      h('h4', null, assistant),
      h('span', { class: 'quiet grow' }, company),
      configured ? label(t('providers.connected'), 'good', 'done') : label(t('providers.notConnected'))
    ),
    configured && remember === undefined ? origin(provider) : null,
    node,
    problem,
    remember === undefined
      ? null
      : h(
          'div',
          { class: 'provider-saved' },
          toggle(t('providers.remember'), remember, on => {
            void change(on);
          }),
          place
        ),
    links(provider, () => disconnect(form, provider, !!remember)),
    dataFold(provider),
    more
  );
}
const whatIsKey = () =>
  fold(
    'what-is-a-key',
    [t('providers.what')],
    () =>
      h(
        'ul',
        { class: 'bullets' },
        (['1', '2', '3'] as const).map(part => h('li', null, t(`providers.what.${part}`)))
      ),
    { open: !page.app.configured }
  );
export const providersPage = (form: Form): Node[] => [
  section(
    t('settings.page.providers'),
    t('providers.intro'),
    whatIsKey(),
    savedKeysNote(),
    ...page.app.providers.flatMap(provider => (provider.local ? [] : [card(form, provider)])),
    h('p', { class: 'row fine' }, icon('shield', 'small'), t('providers.private'))
  ),
  localSection(form)
];
