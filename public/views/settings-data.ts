// Settings: what the app keeps about projects, the saved prompts, and the look of the page and its data on this computer.
import { commandText } from '../actions/project.ts';
import { refreshApp } from '../actions/tasks.ts';
import { get, post, remove } from '../core/api.ts';
import { useNotifications, wantsNotifications } from '../core/attention.ts';
import { appName, author, projectPage } from '../core/brand.ts';
import { h } from '../core/dom.ts';
import { page } from '../core/page.ts';
import { currentTheme, themes, useTheme } from '../core/theme.ts';
import { baseName } from '../logic/paths.ts';
import { textLimits } from '../logic/settings-form.ts';
import { loaded, note } from '../parts/bits.ts';
import { button, linkButton } from '../parts/button.ts';
import { codeBox } from '../parts/code.ts';
import { askConfirm } from '../parts/dialog.ts';
import { pictures, setting, toggle } from '../parts/field.ts';
import { chooser } from '../parts/menu.ts';
import { toast } from '../parts/toast.ts';
import { fileSize, t } from '../texts/index.ts';
import type { StorageView } from '../../src/page-data.ts';
import type { Command } from '../../src/types.ts';
import { donateLink, gitHubLink } from './project-links.ts';
import { flagRow, problemText, rowsOf, section, type Form } from './settings-rows.ts';

// --- Notes, checks, and allowed commands of the projects ---
let notesOf = '';
function notes(form: Form): HTMLElement {
  const { edits } = form;
  const saved = edits.get('projectNotes');
  const projects = [
    ...new Set([
      ...Object.keys(saved),
      ...page.app.sessions.flatMap(session => (session.mode === 'code' && session.repo ? [session.repo] : []))
    ])
  ];
  if (!projects.length) return section(t('code.notes'), t('code.notesText'), h('p', { class: 'quiet' }, t('code.notesNone')));
  if (!projects.includes(notesOf)) notesOf = projects.find(folder => folder === page.open?.session.repo) ?? projects[0];
  const text = h('textarea', {
    class: 'input area',
    rows: 6,
    placeholder: t('code.notesPlaceholder'),
    value: saved[notesOf] ?? '',
    spellcheck: false
  });
  text.addEventListener('input', () => {
    const { [notesOf]: before, ...others } = edits.get('projectNotes');
    // An empty text means that the project has no notes, which is the same as not being listed.
    edits.set('projectNotes', text.value.trim() || before === undefined ? { ...edits.get('projectNotes'), [notesOf]: text.value } : others);
    const problem = edits.problems().get('projectNotes');
    row.showError(problem ? problemText(problem) : '');
    form.touched();
  });
  const row = setting({ name: t('code.notesLabel'), control: text, tall: true });
  form.rows.set('projectNotes', row);
  const which = chooser({
    label: t('code.notesProject'),
    text: baseName(notesOf),
    value: notesOf,
    wide: true,
    groups: () => [{ choices: projects.map(folder => ({ value: folder, label: baseName(folder), more: folder })) }],
    onpick: folder => {
      notesOf = folder;
      form.redraw();
    }
  });
  return section(
    t('code.notes'),
    t('code.notesText'),
    h('div', null, setting({ name: t('code.notesProject'), control: which }).node, row.node)
  );
}
// These two are removed at once, because the server keeps them apart from the settings.
function commands(
  form: Form,
  list: { folder: string; command: Command }[],
  none: string,
  forget: (folder: string, command: Command) => Promise<unknown>
): HTMLElement {
  if (!list.length) return h('p', { class: 'quiet' }, none);
  return h(
    'div',
    { class: 'list' },
    list.map(({ folder, command }) =>
      h(
        'div',
        { class: 'list-row' },
        h(
          'div',
          { class: 'grow' },
          h('div', { class: 'mono cut', 'data-tip': commandText(command) }, commandText(command)),
          h('div', { class: 'fine cut', 'data-tip': folder }, baseName(folder))
        ),
        button({
          label: t('action.remove'),
          small: true,
          onclick: async () => {
            await forget(folder, command);
            await refreshApp();
            form.redraw();
          }
        })
      )
    )
  );
}
export function projectData(form: Form): Node[] {
  const { checkCommands, commandRules } = page.app.settings;
  return [
    notes(form),
    section(
      t('code.checks'),
      t('code.checksText'),
      commands(
        form,
        Object.entries(checkCommands).map(([folder, command]) => ({ folder, command })),
        t('code.checksNone'),
        folder => post('/api/checks', { remove: folder })
      )
    ),
    section(
      t('code.rules'),
      t('code.rulesText'),
      commands(
        form,
        Object.entries(commandRules).flatMap(([folder, list]) => list.map(command => ({ folder, command }))),
        t('code.rulesNone'),
        (repo, { executable, args }) => post('/api/rules/remove', { repo, executable, args })
      )
    )
  ];
}

// --- Saved prompts ---
export function promptsPage(form: Form): Node[] {
  const { edits } = form;
  const list = edits.get('templates');
  const full = list.length >= textLimits.templates;
  const problem = h('div');
  const save = (next: typeof list) => {
    edits.set('templates', next);
    if (!edits.problems().has('templates')) problem.replaceChildren();
    form.touched();
  };
  const change = (at: number, values: Partial<(typeof list)[number]>) =>
    save(edits.get('templates').map((item, index) => (index === at ? { ...item, ...values } : item)));
  const card = ({ name, text }: (typeof list)[number], at: number) => {
    const title = h('input', {
      class: 'input grow',
      value: name,
      maxLength: textLimits.templateName,
      placeholder: t('prompts.name'),
      'aria-label': t('prompts.name')
    });
    const body = h('textarea', {
      class: 'input area',
      value: text,
      rows: 4,
      maxLength: textLimits.templateText,
      placeholder: t('prompts.body'),
      'aria-label': t('prompts.body')
    });
    title.addEventListener('input', () => change(at, { name: title.value }));
    body.addEventListener('input', () => change(at, { text: body.value }));
    return h(
      'div',
      { class: 'card flat stack' },
      h(
        'div',
        { class: 'row' },
        title,
        button({
          label: t('action.remove'),
          icon: 'trash',
          only: 'icon',
          kind: 'plain',
          onclick: () => {
            save(edits.get('templates').filter((_, index) => index !== at));
            form.redraw();
          }
        })
      ),
      body
    );
  };
  form.rows.set('templates', { node: problem, showError: text => problem.replaceChildren(...(text ? [note('bad', text)] : [])) });
  const node = section(
    t('prompts.section'),
    t('prompts.text'),
    list.length ? null : h('p', { class: 'quiet' }, t('prompts.none')),
    ...list.map((item, index) => card(item, index)),
    problem,
    h(
      'div',
      { class: 'row' },
      button({
        label: t('prompts.add'),
        icon: 'plus',
        disabled: full,
        onclick: () => {
          save([...edits.get('templates'), { name: '', text: '' }]);
          form.redraw();
        }
      }),
      full ? h('p', { class: 'fine' }, t('prompts.limit')) : null
    )
  );
  return [node];
}

// --- The look, notifications, and storage ---
const themePicture = () => h('span', { class: 'theme-picture', 'aria-hidden': true }, h('span'), h('span', null, h('i'), h('i')));
const look = () =>
  section(
    t('app.look'),
    '',
    pictures(
      t('app.look'),
      themes.map(value => ({ value, label: t(`theme.${value}`), picture: themePicture() })),
      currentTheme(),
      useTheme
    )
  );
function notifications(form: Form): HTMLElement {
  const problem = h('div');
  const change = async (on: boolean) => {
    const obstacle = await useNotifications(on);
    if (!obstacle) return problem.replaceChildren();
    form.redraw();
    toast(t(obstacle === 'missing' ? 'app.notifyMissing' : 'app.notifyBlocked'), { kind: 'bad' });
  };
  return section(t('app.notify'), t('app.notifyHint'), toggle(t('app.notifyLabel'), wantsNotifications(), change), problem);
}
function storage(form: Form): HTMLElement {
  const draw = ({ file, databaseBytes, attachments, sessions }: StorageView) =>
    h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'tiles' },
        h('div', { class: 'tile' }, h('strong', null, fileSize(databaseBytes)), h('span', { class: 'quiet' }, t('app.storageSize'))),
        h(
          'div',
          { class: 'tile' },
          h('strong', null, fileSize(attachments.bytes)),
          h('span', { class: 'quiet' }, t('app.storageFiles', { count: attachments.count }))
        )
      ),
      codeBox(file, { title: t('app.storageFile'), wrap: true }),
      sessions.length
        ? h(
            'div',
            { class: 'list' },
            sessions.map(({ id, title, count, bytes }) =>
              h(
                'div',
                { class: 'list-row' },
                h(
                  'div',
                  { class: 'grow' },
                  h('div', { class: 'cut' }, title),
                  h('div', { class: 'fine' }, t('app.storageRow', { count, size: fileSize(bytes) }))
                ),
                button({
                  label: t('app.storageRemove'),
                  small: true,
                  disabled: page.runs.has(id),
                  onclick: async () => {
                    if (
                      !(await askConfirm({
                        title: t('app.storageRemoveTitle', { count }),
                        text: t('app.storageRemoveText', { title }),
                        yes: t('app.storageRemove'),
                        danger: true
                      }))
                    ) {
                      return;
                    }
                    await remove(`/api/sessions/${id}/attachments`);
                    toast(t('app.storageRemoved'), { kind: 'good' });
                    form.redraw();
                  }
                })
              )
            )
          )
        : null,
      h(
        'div',
        { class: 'row wrap' },
        button({
          label: t('app.storageShrink'),
          icon: 'database',
          onclick: async () => {
            const after = await post<StorageView>('/api/storage/shrink');
            toast(t('app.storageShrunk', { size: fileSize(after.databaseBytes) }), { kind: 'good' });
            form.redraw();
          }
        }),
        h('p', { class: 'fine' }, t('app.storageShrinkHint'))
      )
    );
  return section(
    t('app.storage'),
    t('app.storageText'),
    loaded(() => get<StorageView>('/api/storage'), draw)
  );
}
const about = () =>
  section(
    t('app.about'),
    '',
    h(
      'div',
      { class: 'row about' },
      h('img', { src: '/icon.svg', alt: '' }),
      h(
        'div',
        { class: 'grow' },
        h('strong', null, `${appName} ${page.app.version}`),
        h('p', { class: 'quiet' }, t('app.author', { author })),
        h('p', { class: 'quiet' }, t('app.licence'))
      )
    ),
    h(
      'div',
      { class: 'row wrap' },
      gitHubLink(),
      donateLink(),
      linkButton({ label: t('app.report'), href: `${projectPage}/issues/new/choose` })
    )
  );
export const appPage = (form: Form): Node[] => [
  look(),
  notifications(form),
  section(t('app.start'), '', rowsOf(flagRow(form, 'openAtStart'))),
  storage(form),
  about()
];
