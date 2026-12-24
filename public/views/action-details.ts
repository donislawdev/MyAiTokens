// What a change, a command, or a request of the model is about: its name, and everything there is to know before deciding.
import { commandText, sameCommand, undo, useAsCheck } from '../actions/project.ts';
import { h, type IconName } from '../core/dom.ts';
import { assistant, busy, company, page } from '../core/page.ts';
import type { FileAction } from '../logic/turns.ts';
import { note } from '../parts/bits.ts';
import { codeBox, copy } from '../parts/code.ts';
import { button } from '../parts/button.ts';
import { openDialog, type Dialog } from '../parts/dialog.ts';
import { diffView } from '../parts/diff-view.ts';
import { t, type TextKey } from '../texts/index.ts';
import type { ActionView } from '../../src/page-data.ts';
import type { ActionOf, CommandPayload, FilePayload, PackageFinding } from '../../src/types.ts';

// A file in an added folder is written the way the model names it: @folder/path.
export const filePath = (payload: FilePayload, path = payload.path) => `${payload.folder ? `@${payload.folder}/` : ''}${path}`;

type NameKey = Extract<TextKey, `action.name.${string}`>;
function fileName(payload: FilePayload): [IconName, NameKey, string] {
  const path = filePath(payload);
  if (payload.directory === 'create') return ['folder-plus', 'action.name.folderCreate', path];
  if (payload.directory === 'remove') return ['trash', 'action.name.folderRemove', path];
  if (payload.copyOf) return ['copy', 'action.name.copy', `${filePath(payload, payload.copyOf)} > ${path}`];
  if (payload.renameTo) return ['file', 'action.name.move', `${path} > ${filePath(payload, payload.renameTo)}`];
  if (payload.after === null) return ['trash', 'action.name.delete', path];
  return payload.before === null ? ['plus', 'action.name.create', path] : ['pencil', 'action.name.edit', path];
}
interface Named {
  icon: IconName;
  text: string;
}
export function nameOf(action: ActionView): Named {
  switch (action.kind) {
    case 'file': {
      const [icon, key, what] = fileName(action.payload);
      const text = t(key, { what });
      return action.payload.revertOf ? { icon: 'undo', text: t('action.name.undo', { what }) } : { icon, text };
    }
    case 'command':
      return { icon: 'terminal', text: commandText(action.payload) };
    case 'web':
      return { icon: 'web', text: t('action.name.web') };
    case 'question':
      return { icon: 'question', text: t('action.name.question', { what: action.payload.question }) };
    case 'memory':
      return { icon: 'notes', text: t('action.name.notes') };
    case 'mcp':
      return { icon: 'plug', text: t('step.server', { what: `${action.payload.tool} (${action.payload.name})` }) };
    case 'folder': {
      const { payload } = action;
      if (payload.source === 'model') {
        return { icon: 'folder', text: t(payload.write ? 'action.name.folderWrite' : 'action.name.folder', { what: payload.path }) };
      }
      return {
        icon: 'folder',
        text: payload.folders.length
          ? t('action.name.folders', { what: payload.folders.map(folder => `@${folder.name}`).join(', ') })
          : t('activity.folderOnly')
      };
    }
  }
}

function packageText({ status, similarTo, reason }: PackageFinding): string {
  if (status !== 'suspicious') return t(`package.${status}`);
  return similarTo ? t('package.similar', { name: similarTo }) : t('package.suspicious', { reason: reason ?? '' });
}
const packageLevel = { used: 'good', popular: 'good', new: 'warn', source: 'warn', suspicious: 'bad' } as const;

function endOf({ timedOut, cancelled, code }: { timedOut?: boolean; cancelled?: boolean; code: unknown }): string {
  if (timedOut) return t('activity.timedOut');
  return cancelled ? t('activity.cancelled') : t('activity.exit', { code: String(code) });
}
// A finished command is stored as JSON with its exit code. When it could not start, only the reason is stored, as text.
interface CommandResult {
  output: string;
  end: string;
  failed: boolean;
}
function commandResult(result: string | null | undefined): CommandResult | null {
  if (!result) return null;
  try {
    const value = JSON.parse(result);
    if (typeof value?.output === 'string') {
      return { output: value.output, failed: value.timedOut || value.cancelled || value.code !== 0, end: endOf(value) };
    }
  } catch {
    /* Plain text is shown as it is. */
  }
  return { output: result, end: '', failed: true };
}

export const fileChange = ({ id, payload }: FileAction): HTMLElement => {
  if (payload.directory) return h('p', { class: 'quiet' }, t(payload.directory === 'create' ? 'diff.folderCreate' : 'diff.folderRemove'));
  if (payload.renameTo) return h('p', { class: 'quiet' }, t('diff.moveNote'));
  return diffView(id, payload);
};
const reasonText = (reason: string | undefined) => h('p', null, reason?.trim() ? t('ask.reason', { reason }) : t('ask.noReason'));

function commandParts({ payload, result: stored }: ActionOf<'command'>): Part[] {
  const { reason, background, repo, cwd, packages, note: more } = payload;
  const result = commandResult(stored);
  return [
    reasonText(reason),
    codeBox(commandText(payload), { wrap: true }),
    packages?.length
      ? h(
          'ul',
          { class: 'packages' },
          packages.map(item =>
            h('li', null, h('code', null, item.name), h('span', { class: packageLevel[item.status] }, packageText(item)))
          )
        )
      : null,
    more ? h('p', { class: 'quiet' }, more) : null,
    h('p', { class: 'fine' }, t(background ? 'ask.processNote' : 'ask.commandNote', { folder: cwd || repo })),
    result?.end ? h('p', { class: result.failed ? 'bad' : 'good' }, result.end) : null,
    result && codeBox(result.output || t('activity.outputNone'), { title: t('activity.output'), wrap: true })
  ];
}
function folderParts({ payload }: ActionOf<'folder'>): Part[] {
  if (payload.source === 'model') {
    return [
      reasonText(payload.reason),
      codeBox(payload.path, { wrap: true, copyable: false }),
      h('p', { class: 'fine' }, [t('ask.folderNote'), payload.write ? t('ask.folderWriteNote') : ''].join(' '))
    ];
  }
  if (!payload.folders.length) return [h('p', null, t('activity.folderOnly'))];
  return [
    h(
      'ul',
      { class: 'bullets' },
      payload.folders.map(folder =>
        h('li', null, `@${folder.name}: ${folder.path} (${folder.write ? t('project.readWrite') : t('project.readOnly')})`)
      )
    )
  ];
}
function questionParts({ payload, status, result }: ActionOf<'question'>): Part[] {
  const answer = status === 'completed' ? t('activity.answer', { answer: result ?? '' }) : t('activity.noAnswer');
  return [h('p', null, payload.question), status === 'pending' ? null : h('p', { class: 'quiet' }, answer)];
}
function notesParts({ payload }: ActionOf<'memory'>): Part[] {
  const line = (kind: 'added' | 'removed') => (text: string) => h('div', { class: `diff-plain ${kind}` }, text);
  return [
    h('div', { class: 'diff' }, h('div', { class: 'diff-lines' }, payload.add.map(line('added')), payload.remove.map(line('removed')))),
    h('p', { class: 'fine' }, t('ask.notesNote'))
  ];
}
function toolParts({ payload, status, result }: ActionOf<'mcp'>): Part[] {
  const { input, name } = payload;
  return [
    Object.keys(input).length
      ? codeBox(JSON.stringify(input, null, 2), { title: t('ask.toolInput'), wrap: true })
      : h('p', null, t('ask.toolNoInput')),
    status === 'pending' ? h('p', { class: 'fine' }, t('ask.toolNote', { server: name })) : null,
    result && status !== 'failed' ? codeBox(result, { title: t('ask.toolResult'), wrap: true }) : null
  ];
}
type Part = Node | null;
function parts(action: ActionView): Part[] {
  switch (action.kind) {
    case 'file':
      return [fileChange(action)];
    case 'command':
      return commandParts(action);
    case 'web':
      return [reasonText(action.payload.reason), h('p', { class: 'fine' }, t('ask.webNote', { company: company() }))];
    case 'folder':
      return folderParts(action);
    case 'question':
      return questionParts(action);
    case 'memory':
      return notesParts(action);
    case 'mcp':
      return toolParts(action);
  }
}
// What has to be known before a decision comes first.
function warnings({ payload, status }: ActionView): Part[] {
  if (status !== 'pending') return [];
  return [
    'careful' in payload && payload.careful ? note('warn', t('ask.careful', { what: payload.careful })) : null,
    'review' in payload && payload.review ? note('warn', t('ask.review', { reason: payload.review })) : null
  ];
}
export function details(action: ActionView): HTMLElement {
  const { status, kind, result } = action;
  const failed = status === 'failed' && kind !== 'command' && !!result;
  return h('div', { class: 'stack' }, warnings(action), parts(action), failed ? note('bad', result) : null);
}
// The command that runs by itself after changes in the project of the open conversation.
export const isCheck = (action: ActionView) =>
  action.kind === 'command' && sameCommand(page.app.settings.checkCommands[page.open?.session.repo ?? ''], action.payload);
function whatNext(action: ActionView): HTMLButtonElement[] {
  // The dialog closes first, because both ask something in a dialog of their own.
  const after = (work: () => unknown) => () => {
    dialog?.close();
    return work();
  };
  if (action.kind === 'command') {
    return [
      ...(['completed', 'failed'].includes(action.status) && !action.payload.background && !isCheck(action)
        ? [button({ label: t('activity.useAsCheck'), icon: 'done', onclick: after(() => useAsCheck(action)) })]
        : []),
      button({ label: t('action.copy'), icon: 'copy', onclick: () => copy(commandText(action.payload)) })
    ];
  }
  return action.kind === 'file' && action.status === 'completed' && !action.payload.revertOf && !busy()
    ? [button({ label: t('changes.undo'), icon: 'undo', onclick: after(() => undo([action])) })]
    : [];
}
let dialog: Dialog | null = null;
export function showDetails(action: ActionView) {
  dialog = openDialog({
    title: action.kind === 'command' ? t('activity.command') : nameOf(action).text,
    body: details(action),
    size: action.kind === 'file' ? 'wide' : undefined,
    foot: whatNext(action)
  });
}
function fileQuestion({ directory, copyOf, renameTo, before, after }: FilePayload) {
  if (directory) return directory === 'create' ? 'ask.folderCreate' : 'ask.folderRemove';
  if (copyOf) return 'ask.fileCopy';
  if (renameTo) return 'ask.fileMove';
  if (after === null) return 'ask.fileDelete';
  return before === null ? 'ask.fileCreate' : 'ask.file';
}
function commandQuestion({ check, background }: CommandPayload) {
  if (check) return 'ask.check';
  return background ? 'ask.process' : 'ask.command';
}
export function askTitle(action: ActionView): string {
  switch (action.kind) {
    case 'file':
      return t(fileQuestion(action.payload));
    case 'command':
      return t(commandQuestion(action.payload));
    case 'web':
      return t('ask.web');
    case 'folder':
      return t(action.payload.source === 'model' && action.payload.write ? 'ask.folderWrite' : 'ask.folder', { assistant: assistant() });
    case 'question':
      return t('ask.question', { assistant: assistant() });
    case 'memory':
      return t('ask.notes');
    case 'mcp':
      return t('ask.tool', { tool: action.payload.tool, server: action.payload.name });
  }
}
export const liveOutput = (id: string) => page.outputs.get(id) ?? '';
