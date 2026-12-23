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
import type { FilePayload, PackageFinding } from '../../src/types.ts';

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
export interface Named { icon: IconName; text: string }
export function nameOf(action: ActionView): Named {
  switch (action.kind) {
    case 'file': {
      const [icon, key, what] = fileName(action.payload), text = t(key, { what });
      return action.payload.revertOf ? { icon: 'undo', text: t('action.name.undo', { what }) } : { icon, text };
    }
    case 'command': return { icon: 'terminal', text: commandText(action.payload) };
    case 'web': return { icon: 'web', text: t('action.name.web') };
    case 'question': return { icon: 'question', text: t('action.name.question', { what: action.payload.question }) };
    case 'memory': return { icon: 'notes', text: t('action.name.notes') };
    case 'folder': {
      const { payload } = action;
      if (payload.source === 'model') return { icon: 'folder', text: t(payload.write ? 'action.name.folderWrite' : 'action.name.folder', { what: payload.path }) };
      return { icon: 'folder', text: payload.folders.length ? t('action.name.folders', { what: payload.folders.map(folder => `@${folder.name}`).join(', ') }) : t('activity.folderOnly') };
    }
  }
}

const packageText = ({ status, similarTo, reason }: PackageFinding) =>
  status !== 'suspicious' ? t(`package.${status}`) : similarTo ? t('package.similar', { name: similarTo }) : t('package.suspicious', { reason: reason ?? '' });
const packageLevel = { used: 'good', popular: 'good', new: 'warn', source: 'warn', suspicious: 'bad' } as const;

// A finished command is stored as JSON with its exit code. When it could not start, only the reason is stored, as text.
export interface CommandResult { output: string; end: string; failed: boolean }
export function commandResult(result: string | null | undefined): CommandResult | null {
  if (!result) return null;
  try {
    const value = JSON.parse(result);
    if (typeof value?.output === 'string') return {
      output: value.output, failed: value.timedOut || value.cancelled || value.code !== 0,
      end: value.timedOut ? t('activity.timedOut') : value.cancelled ? t('activity.cancelled') : t('activity.exit', { code: String(value.code) })
    };
  } catch { /* Plain text is shown as it is. */ }
  return { output: result, end: '', failed: true };
}

export const fileChange = ({ id, payload }: FileAction): HTMLElement => {
  if (payload.directory) return h('p', { class: 'quiet' }, t(payload.directory === 'create' ? 'diff.folderCreate' : 'diff.folderRemove'));
  if (payload.renameTo) return h('p', { class: 'quiet' }, t('diff.moveNote'));
  return diffView(id, payload);
};
const reasonText = (reason: string | undefined) => h('p', null, reason?.trim() ? t('ask.reason', { reason }) : t('ask.noReason'));

export function details(action: ActionView): HTMLElement {
  const { payload } = action, waiting = action.status === 'pending', parts: (Node | null)[] = [];
  if (waiting && 'careful' in payload && payload.careful) parts.push(note('warn', t('ask.careful', { what: payload.careful })));
  if (waiting && 'review' in payload && payload.review) parts.push(note('warn', t('ask.review', { reason: payload.review })));
  switch (action.kind) {
    case 'file': parts.push(fileChange(action)); break;
    case 'command': {
      const { reason, background, repo, cwd, packages, note: more } = action.payload, result = commandResult(action.result);
      parts.push(reasonText(reason), codeBox(commandText(action.payload), { wrap: true }));
      if (packages?.length) parts.push(h('ul', { class: 'packages' }, packages.map(item => h('li', null, h('code', null, item.name), h('span', { class: packageLevel[item.status] }, packageText(item))))));
      if (more) parts.push(h('p', { class: 'quiet' }, more));
      parts.push(h('p', { class: 'fine' }, t(background ? 'ask.processNote' : 'ask.commandNote', { folder: cwd || repo })));
      if (result) parts.push(result.end ? h('p', { class: result.failed ? 'bad' : 'good' }, result.end) : null, codeBox(result.output || t('activity.outputNone'), { title: t('activity.output'), wrap: true }));
      break;
    }
    case 'web': parts.push(reasonText(action.payload.reason), h('p', { class: 'fine' }, t('ask.webNote', { company: company() }))); break;
    case 'folder':
      if (action.payload.source === 'user') parts.push(h('ul', { class: 'bullets' }, action.payload.folders.map(folder => h('li', null, `@${folder.name}: ${folder.path} (${folder.write ? t('project.readWrite') : t('project.readOnly')})`))), action.payload.folders.length ? null : h('p', null, t('activity.folderOnly')));
      else parts.push(reasonText(action.payload.reason), codeBox(action.payload.path, { wrap: true, copyable: false }), h('p', { class: 'fine' }, [t('ask.folderNote'), action.payload.write ? t('ask.folderWriteNote') : ''].join(' ')));
      break;
    case 'question':
      parts.push(h('p', null, action.payload.question));
      if (!waiting) parts.push(h('p', { class: 'quiet' }, action.status === 'completed' ? t('activity.answer', { answer: action.result ?? '' }) : t('activity.noAnswer')));
      break;
    case 'memory':
      parts.push(h('div', { class: 'diff' }, h('div', { class: 'diff-lines' }, [...action.payload.add.map(text => ['added', text]), ...action.payload.remove.map(text => ['removed', text])].map(([kind, text]) => h('div', { class: `diff-plain ${kind}` }, text)))),
        h('p', { class: 'fine' }, t('ask.notesNote')));
  }
  if (action.status === 'failed' && action.kind !== 'command' && action.result) parts.push(note('bad', action.result));
  return h('div', { class: 'stack' }, parts);
}
// The command that runs by itself after changes in the project of the open conversation.
export const isCheck = (action: ActionView) => action.kind === 'command' && sameCommand(page.app.settings.checkCommands[page.open?.session.repo ?? ''], action.payload);
function whatNext(action: ActionView): HTMLButtonElement[] {
  // The dialog closes first, because both ask something in a dialog of their own.
  const after = (work: () => unknown) => () => { dialog?.close(); return work(); };
  if (action.kind === 'command') return [
    ...(['completed', 'failed'].includes(action.status) && !action.payload.background && !isCheck(action) ? [button({ label: t('activity.useAsCheck'), icon: 'done', onclick: after(() => useAsCheck(action)) })] : []),
    button({ label: t('action.copy'), icon: 'copy', onclick: () => copy(commandText(action.payload)) })
  ];
  return action.kind === 'file' && action.status === 'completed' && !action.payload.revertOf && !busy() ? [button({ label: t('changes.undo'), icon: 'undo', onclick: after(() => undo([action])) })] : [];
}
let dialog: Dialog | null = null;
export function showDetails(action: ActionView) {
  dialog = openDialog({ title: action.kind === 'command' ? t('activity.command') : nameOf(action).text, body: details(action), size: action.kind === 'file' ? 'wide' : undefined, foot: whatNext(action) });
}
export const askTitle = (action: ActionView): string => {
  switch (action.kind) {
    case 'file': {
      const { directory, copyOf, renameTo, before, after } = action.payload;
      return directory ? t(directory === 'create' ? 'ask.folderCreate' : 'ask.folderRemove') : copyOf ? t('ask.fileCopy') : renameTo ? t('ask.fileMove') : after === null ? t('ask.fileDelete') : before === null ? t('ask.fileCreate') : t('ask.file');
    }
    case 'command': return action.payload.check ? t('ask.check') : action.payload.background ? t('ask.process') : t('ask.command');
    case 'web': return t('ask.web');
    case 'folder': return t(action.payload.source === 'model' && action.payload.write ? 'ask.folderWrite' : 'ask.folder', { assistant: assistant() });
    case 'question': return t('ask.question', { assistant: assistant() });
    case 'memory': return t('ask.notes');
  }
};
export const liveOutput = (id: string) => page.outputs.get(id) ?? '';
