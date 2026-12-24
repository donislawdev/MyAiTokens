// What the user can do with a project: decide about changes and commands, undo changes, and choose which folders may be used.
import { messageOf, post } from '../core/api.ts';
import { openId, page } from '../core/page.ts';
import type { FileAction } from '../logic/turns.ts';
import { askConfirm } from '../parts/dialog.ts';
import { toast } from '../parts/toast.ts';
import { t } from '../texts/index.ts';
import type { ActionView } from '../../src/page-data.ts';
import type { Command, ExtraFolder } from '../../src/types.ts';
import { change } from './conversations.ts';
import { loadConversation, refreshApp } from './tasks.ts';

export const commandText = ({ executable, args }: Command) =>
  [executable, ...args.map(arg => (/^[\w@%+=:,./\\-]+$/.test(arg) ? arg : JSON.stringify(arg)))].join(' ');
export const sameCommand = (a: Command | undefined, b: Command) =>
  !!a && JSON.stringify([a.executable, ...a.args]) === JSON.stringify([b.executable, ...b.args]);

export const decide = (action: ActionView, approved: boolean, extra: { always?: boolean; all?: boolean; answer?: string } = {}) =>
  post(`/api/actions/${action.id}`, { approved, ...extra });
export async function alwaysAllow(action: ActionView) {
  if (action.kind !== 'command' && action.kind !== 'mcp') return;
  const texts =
    action.kind === 'mcp'
      ? alwaysToolTexts(action.payload.tool, action.payload.name)
      : { title: t('ask.alwaysTitle'), text: `${commandText(action.payload)}\n\n${t('ask.alwaysText')}`, yes: t('ask.alwaysYes') };
  if (await askConfirm({ ...texts, danger: true })) await decide(action, true, { always: true });
}
// Asked on the card of a call, and in Settings.
export const alwaysToolTexts = (tool: string, server: string) => ({
  title: t('ask.alwaysToolTitle', { tool, server }),
  text: t('ask.alwaysToolText'),
  yes: t('ask.alwaysYes')
});

// Undone from the newest to the oldest, because an older change to the same file only fits once the newer one is gone.
export async function undo(changes: FileAction[]) {
  if (
    !(await askConfirm({
      title: t('changes.undoTitle', { count: changes.length }),
      text: t('changes.undoText'),
      yes: changes.length > 1 ? t('changes.undoAll') : t('changes.undo')
    }))
  ) {
    return;
  }
  let done = 0;
  try {
    for (const { id } of [...changes].reverse()) {
      await post(`/api/actions/${id}/revert`);
      done++;
    }
    toast(t('changes.undoneNow', { count: done }), { kind: 'good' });
  } catch (error) {
    toast(done ? t('changes.undoStopped', { done, message: messageOf(error) }) : messageOf(error), { kind: 'bad' });
  }
  page.files = null;
  page.git = null;
  await reload();
}
export async function useAsCheck(action: ActionView) {
  if (!(await askConfirm({ title: t('activity.checkTitle'), text: t('activity.checkText'), yes: t('activity.checkYes') }))) return;
  await post('/api/checks', { actionId: action.id });
  await refreshApp();
  await reload();
  toast(t('activity.checkSaved'), { kind: 'good' });
}
export async function stopProcess(id: string) {
  await post(`/api/processes/${id}/stop`);
  await reload();
}
async function reload() {
  const id = openId();
  if (id) await loadConversation(id, { again: true });
}

// --- More folders for the open conversation ---
const folders = () => page.open?.session.folders ?? [];
const mayWrite = (path: string, assistant: string) =>
  askConfirm({ title: t('project.allowTitle'), text: t('project.allowText', { path, assistant }), yes: t('project.allow') });
async function setFolders(next: ExtraFolder[]) {
  const id = openId();
  if (id) await change(id, { folders: next });
}
export async function switchFolder(folder: ExtraFolder, assistant: string) {
  if (!folder.write && !(await mayWrite(folder.path, assistant))) return;
  await setFolders(folders().map(item => (item.path === folder.path ? { ...item, write: !item.write } : item)));
}
export const removeFolder = (folder: ExtraFolder) => setFolders(folders().filter(item => item.path !== folder.path));
export async function addFolder(path: string, write: boolean, assistant: string): Promise<boolean> {
  if (write && !(await mayWrite(path, assistant))) return false;
  await setFolders([...folders(), { name: '', path, write }]);
  toast(t('project.folderAdded', { assistant, name: folders().at(-1)?.name ?? '' }), { kind: 'good' });
  return true;
}
