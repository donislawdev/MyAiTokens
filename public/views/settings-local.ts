// Settings: the programs that run models on this computer.
import { post } from '../core/api.ts';
import { h } from '../core/dom.ts';
import { page } from '../core/page.ts';
import { providerOf } from '../logic/models.ts';
import { label, note } from '../parts/bits.ts';
import { button, linkButton } from '../parts/button.ts';
import { outside } from '../parts/markdown-view.ts';
import { toast } from '../parts/toast.ts';
import { t } from '../texts/index.ts';
import type { LocalSummary } from '../../src/page-data.ts';
import type { ModelInfo } from '../../src/types.ts';
import { connectForm, reload } from './connect-form.ts';
import { numberRow, section, type Form } from './settings-rows.ts';

function state({ configured, company, local: { port, answers } }: LocalSummary, models: number): { badge: HTMLElement; text: Node } {
  if (!configured) {
    return { badge: label(t('local.notConnected')), text: h('p', { class: 'fine' }, t('local.startFirst', { company })) };
  }
  if (!answers) {
    return {
      badge: label(t('local.silent'), 'warn', 'warning'),
      text: note('warn', t('local.silentText', { company, port: String(port) }))
    };
  }
  return {
    badge: label(t('providers.connected'), 'good', 'done'),
    text: models ? h('p', { class: 'fine' }, t('local.count', { count: models })) : note('warn', t('local.noModels', { company }))
  };
}
function links({ configured, company, local }: LocalSummary, leave: () => Promise<void>): HTMLElement {
  return h(
    'div',
    { class: 'row wrap' },
    configured ? null : linkButton({ label: t('local.get', { company }), href: local.page, small: true }),
    h('span', { class: 'row grow fine' }, outside(t('local.findModels'), local.models)),
    configured ? button({ label: t('providers.disconnect'), kind: 'plain', small: true, onclick: leave }) : null
  );
}
function card(form: Form, provider: LocalSummary): HTMLElement {
  const { id, company, configured, local } = provider;
  const port = h('input', {
    class: 'input',
    id: `port-${id}`,
    inputMode: 'numeric',
    autocomplete: 'off',
    maxLength: 5,
    value: String(local.port),
    'aria-label': t('local.portOf', { company })
  });
  const { node, problem } = connectForm({
    fields: [h('label', { class: 'provider-port' }, h('span', null, t('local.port')), port)],
    main: !configured,
    verb: () => t(configured ? 'providers.reconnect' : 'providers.connect'),
    waiting: t('local.looking'),
    send: async () => {
      const { models } = await post<{ models: ModelInfo[] }>('/api/connection', { provider: id, port: Number(port.value.trim()) || 0 });
      if (models.length) toast(t('providers.models', { count: models.length }), { kind: 'good' });
      await reload(form);
    }
  });
  const leave = async () => {
    await post('/api/disconnect', { provider: id });
    toast(t('local.disconnected', { company }));
    await reload(form);
  };
  const { badge, text } = state(provider, page.app.models.filter(model => providerOf(page.app, model.id)?.id === id).length);
  return h(
    'div',
    { class: 'card provider' },
    h('header', null, h('h4', { class: 'grow' }, company), badge),
    text,
    node,
    problem,
    links(provider, leave)
  );
}
export function localSection(form: Form): HTMLElement {
  const programs = page.app.providers.filter(provider => !!provider.local);
  return section(
    t('local.title'),
    t('local.intro'),
    ...programs.map(provider => card(form, provider)),
    programs.some(({ configured }) => configured) ? numberRow(form, 'localRoom') : null
  );
}
