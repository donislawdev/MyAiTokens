// Opening a project for a new conversation in Code, or adding one more folder to the open conversation.
import { newConversation } from '../actions/conversations.ts';
import { addFolder } from '../actions/project.ts';
import { messageOf } from '../core/api.ts';
import { h, icon } from '../core/dom.ts';
import { assistant, page, project } from '../core/page.ts';
import { isTexts, readPreference, savePreference } from '../core/preferences.ts';
import { recentProjects } from '../logic/groups.ts';
import { baseName, pathParts } from '../logic/paths.ts';
import { note } from '../parts/bits.ts';
import { button } from '../parts/button.ts';
import { openDialog } from '../parts/dialog.ts';
import { toggle } from '../parts/field.ts';
import { t } from '../texts/index.ts';
import { FolderPicker } from './folder-picker.ts';

// Projects taken off the list of recent ones. Opening one again brings it back.
const hidden = () => readPreference('hiddenRecent', [], isTexts);
const hide = (folder: string) => savePreference('hiddenRecent', [...new Set([...hidden(), folder])].slice(-50));
const unhide = (folder: string) =>
  savePreference(
    'hiddenRecent',
    hidden().filter(item => item !== folder)
  );

export function openProjectDialog({ add = false }: { add?: boolean } = {}) {
  const problem = h('div');
  const recent = h('div', { class: 'stack' });
  const name = assistant();
  const current = project();
  let write = false;
  let target = '';
  const take = async (folder: string) => {
    if (!folder) return;
    problem.replaceChildren();
    try {
      if (add) {
        if (!(await addFolder(folder, write, name))) return;
      } else {
        unhide(folder);
        newConversation({ kind: 'code', folder });
      }
      dialog.close();
    } catch (error) {
      problem.replaceChildren(note('bad', messageOf(error)));
    }
  };
  const verb = (folder: string) => t(add ? 'open.add' : 'open.open', { name: folder ? baseName(folder) : '' });
  const yes = button({ label: verb(''), kind: 'main', disabled: true, onclick: () => take(target) });
  const picker = new FolderPicker(folder => {
    target = folder;
    yes.disabled = !folder;
    yes.lastElementChild?.replaceChildren(verb(folder));
    yes.dataset.tip = folder;
  }, take);

  const drawRecent = () => {
    // The project itself and the folders already added are not offered again.
    const used = add ? [current, ...(page.open?.session.folders ?? []).map(folder => folder.path)] : [];
    const list = recentProjects(page.app.sessions, [...hidden(), ...used]);
    recent.replaceChildren(
      ...(list.length
        ? [
            h('h3', null, t('open.recent')),
            h(
              'div',
              { class: 'recent' },
              list.map(folder =>
                h(
                  'div',
                  null,
                  h(
                    'button',
                    { type: 'button', onclick: () => take(folder), 'data-tip': folder },
                    h('strong', { class: 'cut' }, baseName(folder)),
                    h('span', { class: 'fine cut' }, folder)
                  ),
                  button({
                    label: t('open.forget', { name: baseName(folder) }),
                    icon: 'close',
                    only: 'icon',
                    kind: 'plain',
                    small: true,
                    onclick: () => {
                      hide(folder);
                      drawRecent();
                    }
                  })
                )
              )
            )
          ]
        : [])
    );
    recent.hidden = !list.length;
  };
  drawRecent();
  const dialog = openDialog({
    title: t(add ? 'open.titleFolder' : 'open.title'),
    body: h(
      'div',
      { class: 'stack far' },
      recent,
      h('div', { class: 'stack' }, h('h3', null, t('open.browse')), picker.node),
      add
        ? h(
            'div',
            { class: 'stack near' },
            toggle(t('open.write'), false, on => {
              write = on;
            }),
            h('p', { class: 'fine' }, t('open.writeHint', { assistant: name }))
          )
        : null,
      problem,
      h('p', { class: 'row fine' }, icon('shield', 'small'), t('open.note'))
    ),
    foot: [button({ label: t('action.cancel'), onclick: () => dialog.close() }), yes]
  });
  // It starts beside the current project, because the next one is often its neighbour.
  void picker.start(current ? (pathParts(current).at(-2)?.path ?? '') : '', add ? undefined : current);
  picker.focus();
}
