// Settings: the MCP servers, their tools, and what each tool may do. Everything here works at once.
import { alwaysToolTexts } from '../actions/project.ts';
import { refreshApp } from '../actions/tasks.ts';
import { get, messageOf, post } from '../core/api.ts';
import { h } from '../core/dom.ts';
import { writeCommandLine } from '../logic/command-line.ts';
import { fold, label, loaded, note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { codeBox } from '../parts/code.ts';
import { askConfirm } from '../parts/dialog.ts';
import { toggle } from '../parts/field.ts';
import { toast } from '../parts/toast.ts';
import { compact, t } from '../texts/index.ts';
import type { McpServersView, McpServerView, McpToolView } from '../../src/page-data.ts';
import { openServerDialog } from './server-dialog.ts';
import { section } from './settings-rows.ts';

const commandOf = ({ command }: McpServerView) => writeCommandLine([command.executable, ...command.args]);
// Draws the list as the server has it now. The control that the user has just used is drawn again too, so the keyboard goes back to it.
type Draw = (view: McpServersView, from?: string) => void;
interface Page {
  view: McpServersView;
  draw: Draw;
}
// Whatever is changed, the answer is the whole list. An older answer never replaces a newer one.
type Answer = McpServersView & { forgotten?: boolean };
let latest = 0;
async function change({ view, draw }: Page, from: string, address: string, body: object = {}): Promise<Answer | null> {
  const turn = ++latest;
  try {
    const next = await post<Answer>(`/api/servers/${address}`, body);
    if (turn === latest) draw(next, from);
    // The change itself is done, so this is not its failure.
    await refreshApp().catch(error => toast(messageOf(error), { kind: 'bad' }));
    return next;
  } catch (error) {
    toast(messageOf(error), { kind: 'bad' });
    // A server that did not start says so on its card.
    const now = await get<McpServersView>('/api/servers').catch(() => view);
    if (turn === latest) draw(now, from);
    return null;
  }
}
const withId = <T extends HTMLElement>(node: T, id: string): T => {
  node.id = id;
  return node;
};

// --- One tool ---
const shortText = 240;
function toolText({ description, parameters }: McpToolView, key: string): Node[] {
  if (!description) return [h('p', { class: 'fine' }, t('servers.tool.noText'))];
  const cut = description.length > shortText;
  return [
    h('p', { class: 'fine' }, cut ? `${description.slice(0, shortText).trimEnd()}…` : description),
    ...(cut ? [fold(key, [t('servers.tool.whole')], () => codeBox(description, { wrap: true }))] : []),
    ...(parameters.length ? [h('p', { class: 'fine' }, t('servers.tool.parameters', { names: parameters.join(', ') }))] : [])
  ];
}
function toolRow(page: Page, server: McpServerView, tool: McpToolView): HTMLElement {
  const { name, on, always, news, warning, problem, tokens, offered } = tool;
  const address = `${server.id}/tool`;
  const [ids, idsAlways] = [`on-${offered}`, `always-${offered}`];
  const tone = news === 'changed' ? 'warn' : 'link';
  const allow = async (yes: boolean) => {
    const sure = !yes || (await askConfirm({ ...alwaysToolTexts(name, server.name), danger: true }));
    if (sure) await change(page, idsAlways, address, { names: [name], always: yes });
    else page.draw(page.view, idsAlways);
  };
  return h(
    'li',
    { class: 'tool' },
    h(
      'div',
      { class: 'row wrap' },
      toggle(name, on, yes => void change(page, ids, address, { names: [name], on: yes }), { id: ids, disabled: !!problem && !on }),
      news ? label(t(`servers.tool.${news}`), tone) : null,
      h('span', { class: 'fine' }, t('servers.tool.tokens', { tokens: compact(tokens) }))
    ),
    h(
      'div',
      { class: 'tool-text' },
      toolText(tool, `text-${offered}`),
      problem ? h('p', { class: 'bad' }, t('servers.tool.problem', { reason: problem })) : null,
      warning ? note('warn', warning) : null,
      on ? toggle(t('servers.tool.always'), !!always, yes => void allow(yes), { id: idsAlways }) : null
    )
  );
}

// --- One server ---
function state({ on, state: now, failure }: McpServerView): HTMLElement {
  if (!on) return label(t('servers.state.off'));
  if (now === 'running') return label(t('servers.state.running'), 'good', 'done');
  if (now === 'starting') return label(t('servers.state.starting'), 'link', 'busy');
  return failure ? label(t('servers.state.failed'), 'warn', 'warning') : label(t('servers.state.stopped'));
}
function toolList(page: Page, server: McpServerView, open: boolean): HTMLElement {
  const { id, tools } = server;
  const used = tools.filter(tool => tool.on);
  // What is wrong with a tool has to be read first, so those are switched on one by one.
  const ready = tools.filter(tool => !tool.on && !tool.problem && !tool.warning && tool.news !== 'changed');
  const all = (key: 'servers.allOn' | 'servers.allOff', list: McpToolView[], yes: boolean) => {
    const name = `${yes ? 'all' : 'none'}-${id}`;
    const names = list.map(tool => tool.name);
    const onclick = () => change(page, name, `${id}/tool`, { names, on: yes });
    return withId(button({ label: t(key), small: true, disabled: !list.length, onclick }), name);
  };
  const tokens = compact(used.reduce((sum, tool) => sum + tool.tokens, 0));
  const title = t(used.length ? 'servers.tools' : 'servers.toolsNone', { on: used.length, count: tools.length, tokens });
  const draw = () =>
    h(
      'div',
      { class: 'stack' },
      h('div', { class: 'row wrap' }, all('servers.allOn', ready, true), all('servers.allOff', used, false)),
      h(
        'ul',
        { class: 'tools' },
        tools.map(tool => toolRow(page, server, tool))
      )
    );
  return fold(`tools-${id}`, [title], draw, { open });
}
function card(page: Page, server: McpServerView, open: boolean): HTMLElement {
  const { id, name, on, failure, tools, more, state: now } = server;
  const changed = tools.filter(tool => tool.news).length;
  const [ids, start] = [`server-${id}`, `start-${id}`];
  const remove = async () => {
    const texts = { title: t('servers.removeTitle', { name }), text: t('servers.removeText'), yes: t('servers.remove') };
    if (!(await askConfirm({ ...texts, danger: true }))) return;
    const answer = await change(page, 'add-server', `${id}/remove`);
    if (answer) toast(t('servers.removed', { name }));
    if (answer?.forgotten === false) toast(t('servers.notForgotten', { name }), { kind: 'bad' });
  };
  return h(
    'div',
    { class: 'card provider' },
    h(
      'header',
      null,
      h('h4', { class: 'grow cut' }, name),
      state(server),
      toggle(t('servers.on'), on, yes => void change(page, ids, `${id}/turn`, { on: yes }), { id: ids })
    ),
    h('code', { class: 'server-command' }, commandOf(server)),
    failure ? note('warn', failure) : null,
    on && changed ? note('warn', t('servers.look', { count: changed })) : null,
    more ? h('p', { class: 'fine' }, t('servers.more', { count: tools.length })) : null,
    toolList(page, server, open),
    h(
      'div',
      { class: 'row wrap end' },
      on
        ? withId(
            button({
              label: t(now === 'running' ? 'servers.restart' : 'servers.start'),
              icon: 'retry',
              kind: 'plain',
              small: true,
              tip: t('servers.startHint'),
              onclick: () => change(page, start, `${id}/start`)
            }),
            start
          )
        : null,
      button({
        label: t('servers.edit'),
        kind: 'plain',
        small: true,
        onclick: () => openServerDialog({ server, done: view => page.draw(view, ids) })
      }),
      button({ label: t('servers.remove'), kind: 'plain', small: true, onclick: remove })
    )
  );
}

const whatIsMcp = (open: boolean) =>
  fold(
    'what-is-mcp',
    [t('servers.what')],
    () =>
      h(
        'ul',
        { class: 'bullets' },
        (['1', '2', '3'] as const).map(part => h('li', null, t(`servers.what.${part}`)))
      ),
    { open }
  );
function list(first: McpServersView): HTMLElement {
  const box = h('div', { class: 'stack' });
  let known = new Set(first.servers.map(({ id }) => id));
  // The servers whose tools the user has to look at. Their lists stay open while the user goes through them.
  const toRead = new Set<string>();
  const draw: Draw = (view, from) => {
    const { servers, toolsOn, mostToolsOn } = view;
    const added = servers.find(({ id }) => !known.has(id));
    const page = { view, draw };
    const tokens = servers
      .flatMap(({ on, tools }) => (on ? tools.filter(tool => tool.on) : []))
      .reduce((sum, tool) => sum + tool.tokens, 0);
    for (const { id, on, tools } of servers) {
      const undecided = on && (tools.some(tool => tool.news) || !tools.some(tool => tool.on));
      if (undecided || !known.has(id)) toRead.add(id);
    }
    box.replaceChildren(
      whatIsMcp(!servers.length),
      ...servers.map(server => card(page, server, toRead.has(server.id))),
      h(
        'p',
        { class: 'fine' },
        servers.length ? t('servers.total', { on: toolsOn, most: mostToolsOn, tokens: compact(tokens) }) : t('servers.none')
      ),
      withId(
        button({
          label: t('servers.add'),
          icon: 'plus',
          kind: servers.length ? undefined : 'main',
          onclick: () => openServerDialog({ view, done: draw })
        }),
        'add-server'
      )
    );
    known = new Set(servers.map(({ id }) => id));
    const next = document.getElementById(added ? `server-${added.id}` : (from ?? ''));
    if (document.activeElement === document.body) next?.focus({ preventScroll: !added });
  };
  draw(first);
  return box;
}
export const serversPage = (): Node[] => [
  section(
    t('settings.page.servers'),
    t('servers.intro'),
    loaded(() => get<McpServersView>('/api/servers'), list)
  )
];
