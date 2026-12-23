// The bar above the conversation: its title, how full the model's window is, and the menu. Below it, in Code, the folders that may be used.
import { rename, summarize } from '../actions/conversations.ts';
import { removeFolder, switchFolder } from '../actions/project.ts';
import { changed, drawOn } from '../core/changes.ts';
import { h, showOne } from '../core/dom.ts';
import { assistant, busy, live, mode, model, openId, page, panelFits, project, summaryOf } from '../core/page.ts';
import { savePreference } from '../core/preferences.ts';
import { contextUse, modelInfo } from '../logic/models.ts';
import { baseName } from '../logic/paths.ts';
import { meter, note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { openDialog } from '../parts/dialog.ts';
import { menuButton } from '../parts/menu.ts';
import { compact, percent, t } from '../texts/index.ts';
import { openProjectDialog } from './project-dialog.ts';
import { conversationMenu } from './sidebar.ts';

const use = () => contextUse(modelInfo(page.app, model()), page.open?.contextTokens ?? 0, live()?.progress?.outputTokens);
function explainContext() {
  const { tokens, limit, assumed, share, level } = use();
  const id = openId();
  const summarized = !tokens;
  const dialog = openDialog({
    title: t('topbar.contextTitle'),
    size: 'narrow',
    body: h(
      'div',
      { class: 'stack' },
      summarized
        ? h('p', null, t('context.hintSummary'))
        : [
            h('p', { class: 'number' }, assumed ? t('context.titleAssumed', { tokens, limit }) : t('context.title', { tokens, limit })),
            meter(share, level, t('topbar.contextTitle')),
            h('p', { class: 'quiet' }, t('context.hint')),
            assumed ? h('p', { class: 'quiet' }, t('context.hintAssumed', { limit })) : null
          ]
    ),
    foot: [
      button({
        label: t('conversation.summarize'),
        icon: 'summary',
        kind: 'main',
        disabled: busy() || !id || summarized,
        onclick: () => {
          dialog.close();
          return id ? summarize(id) : undefined;
        }
      })
    ]
  });
}

export function topbar(): HTMLElement {
  const title = h('div', { class: 'topbar-title' });
  const context = h('div');
  const tools = h('div', { class: 'row' });
  drawOn(['open', 'app', 'run', 'layout'], () => {
    const id = openId();
    const session = id ? (summaryOf(id) ?? page.open?.session) : undefined;
    showOne(title, JSON.stringify([id, session?.title]), () =>
      session
        ? h(
            'button',
            { type: 'button', 'data-tip': t('conversation.rename'), onclick: () => rename(session.id) },
            h('h1', { class: 'topbar-name cut' }, session.title)
          )
        : h('h1', { class: 'topbar-name cut' }, t('conversation.untitled'))
    );
    const { tokens, writing, share, level } = use();
    const summarized = !tokens && !!page.open?.compaction;
    const name = t('context.label', { share: percent(share) });
    showOne(context, JSON.stringify([id, tokens, writing, summarized]), () =>
      !id || (!tokens && !summarized)
        ? null
        : // On a phone the title of the conversation needs the room more than this word does.
          h(
            'button',
            {
              type: 'button',
              class: 'context',
              'aria-label': summarized ? undefined : name,
              'data-tip': t('topbar.contextTitle'),
              onclick: explainContext
            },
            summarized
              ? h('span', null, t('context.labelSummary'))
              : [
                  h('span', { class: `number not-narrow ${level}` }, name),
                  h('span', { class: `number only-narrow ${level}` }, percent(share))
                ],
            summarized ? null : meter(share, level, compact(tokens))
          )
    );
    showOne(tools, JSON.stringify([id, session?.title, session?.pinned, busy(), page.panelOpen]), () =>
      h(
        'div',
        { class: 'row' },
        session
          ? menuButton(t('conversation.moreHere'), () => [
              {
                items: [
                  {
                    label: t('conversation.summarize'),
                    more: t('conversation.summarizeHint'),
                    icon: 'summary',
                    disabled: busy() || !page.open?.messages.length,
                    run: () => summarize(session.id)
                  }
                ]
              },
              ...conversationMenu(session.id, session.title, !!session.pinned)
            ])
          : null,
        button({
          label: page.panelOpen ? t('topbar.panelHide') : t('topbar.panelShow'),
          icon: 'panel',
          only: 'icon',
          kind: 'plain',
          pressed: page.panelOpen,
          onclick: togglePanel
        })
      )
    );
  });
  return h(
    'header',
    { class: 'topbar' },
    button({
      label: t('sidebar.show'),
      icon: 'menu',
      only: 'icon',
      kind: 'plain',
      class: 'only-narrow',
      onclick: () => {
        page.sidebarOpen = true;
        changed('layout');
      }
    }),
    title,
    context,
    tools
  );
}
export function togglePanel() {
  page.panelOpen = !page.panelOpen;
  if (panelFits.matches) savePreference('panelOpen', page.panelOpen);
  changed('layout', 'open', 'app', 'files', 'git');
}

export function projectBar(): HTMLElement {
  const box = h('div', { class: 'bar' });
  drawOn(['open', 'app', 'run'], () => {
    const folder = project();
    const session = page.open?.session;
    const name = assistant();
    const extra = mode() === 'code' ? (session?.folders ?? []) : [];
    showOne(box, JSON.stringify([mode(), folder, extra, busy(), session?.id, name]), () =>
      mode() !== 'code'
        ? null
        : h(
            'div',
            { class: 'project-bar' },
            button({
              label: folder ? baseName(folder) : t('project.choose'),
              icon: 'folder',
              small: true,
              tip: folder ? `${folder}\n${t('project.change')}` : t('project.chooseHint'),
              onclick: () => openProjectDialog()
            }),
            extra.map(item =>
              h(
                'span',
                { class: 'folder' },
                h('span', { class: 'cut', 'data-tip': item.path }, `@${item.name}`),
                button({
                  label: item.write ? t('project.readWrite') : t('project.readOnly'),
                  small: true,
                  kind: 'plain',
                  disabled: busy(),
                  tip: item.write
                    ? t('project.toReadOnly', { name: `@${item.name}` })
                    : t('project.toReadWrite', { name: `@${item.name}` }),
                  onclick: () => switchFolder(item, name)
                }),
                button({
                  label: t('project.removeFolder', { name: `@${item.name}` }),
                  icon: 'close',
                  only: 'icon',
                  small: true,
                  kind: 'plain',
                  disabled: busy(),
                  onclick: () => removeFolder(item)
                })
              )
            ),
            session && folder
              ? button({
                  label: t('project.addFolder'),
                  icon: 'folder-plus',
                  small: true,
                  kind: 'plain',
                  disabled: busy(),
                  tip: t('project.addFolderHint', { assistant: name }),
                  onclick: () => openProjectDialog({ add: true })
                })
              : null
          )
    );
  });
  return box;
}
// The connection to the app itself.
export function connectionBar(): HTMLElement {
  const box = h('div', { class: 'bar' });
  drawOn(['layout'], () =>
    showOne(box, String(page.connected), () =>
      page.connected ? null : note('warn', page.runs.size ? t('connection.lostRunning') : t('connection.lost'))
    )
  );
  return box;
}
