// What the user can do with conversations. Everything that cannot be undone asks first.
import { download, get, messageOf, patch, post, remove } from '../core/api.ts';
import { changed } from '../core/changes.ts';
import { h } from '../core/dom.ts';
import { clearComposer, composer, forgetDraft, keepComposerFor, switchComposer, takeMessage, write } from '../core/composer.ts';
import { busy, keyMissing, live, mode, model, openId, page, panelFits, panelWanted, project, summaryOf, titleOf } from '../core/page.ts';
import { windows } from '../core/windows.ts';
import type { Attachment } from '../logic/attachments.ts';
import { newLive } from '../logic/runs.ts';
import { providerOf } from '../logic/models.ts';
import { discarded, lastQuestion } from '../logic/turns.ts';
import { codeBox } from '../parts/code.ts';
import { askConfirm, askText, openDialog } from '../parts/dialog.ts';
import { toast } from '../parts/toast.ts';
import { money, t } from '../texts/index.ts';
import type { Mode, Session, StoredMessage, WayOut } from '../../src/types.ts';
import { loadConversation, refreshApp, started, startTicker } from './tasks.ts';

// --- Which one is open. The address of the page names it, so a reload, a bookmark, and the Back button lead to it. ---
const addressOf = (id: string | null) => (id ? `#/${id}` : '#/');
export const idInAddress = () => /^#\/([a-f0-9-]{8,})$/.exec(location.hash)?.[1] ?? null;
const go = (id: string | null) => {
  if (location.hash !== addressOf(id)) history.pushState(null, '', addressOf(id));
};

export async function openConversation(id: string) {
  if (id === openId() && !page.opening) {
    page.sidebarOpen = false;
    changed('layout');
    return;
  }
  try {
    await loadConversation(id);
    go(id);
    page.sidebarOpen = false;
    changed('layout');
  } catch (error) {
    toast(messageOf(error), { kind: 'bad' });
  }
}
export function newConversation({ kind = mode(), folder = kind === 'code' ? project() : '' }: { kind?: Mode; folder?: string } = {}) {
  page.open = null;
  page.opening = null;
  page.problems = [];
  page.files = null;
  page.git = null;
  page.sidebarOpen = false;
  page.next = { mode: kind, project: folder || page.next.project, instructions: '' };
  switchComposer(null);
  go(null);
  changed('open', 'app', 'run', 'layout', 'files', 'git');
  focusPrompt();
}
export const focusPrompt = () => requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('#prompt')?.focus());

export async function rename(id: string) {
  const title = await askText({
    title: t('conversation.renameTitle'),
    label: t('conversation.renameLabel'),
    value: summaryOf(id)?.title ?? '',
    yes: t('conversation.save'),
    maxLength: 120
  });
  if (title) await change(id, { title });
}
export const pin = (id: string, pinned: boolean) => change(id, { pinned });
export async function editTags(id: string) {
  const text = await askText({
    title: t('conversation.tagsTitle'),
    label: t('conversation.tagsLabel'),
    hint: t('conversation.tagsHint'),
    value: summaryOf(id)?.tags.join(', ') ?? '',
    yes: t('conversation.save')
  });
  if (text !== null) {
    await change(id, {
      tags: text
        .split(',')
        .map(tag => tag.trim())
        .filter(Boolean)
    });
  }
}
export async function change(id: string, values: object) {
  const session = await patch<Session>(`/api/sessions/${id}`, values);
  if (page.open?.session.id === id) page.open.session = session;
  await refreshApp();
  changed('open');
}
export async function deleteConversation(id: string) {
  if (page.runs.has(id)) {
    toast(t('conversation.deleteBusy'), { kind: 'bad' });
    return;
  }
  if (
    !(await askConfirm({
      title: t('conversation.deleteTitle'),
      text: t('conversation.deleteText', { title: titleOf(id) }),
      yes: t('conversation.delete'),
      danger: true
    }))
  ) {
    return;
  }
  await remove(`/api/sessions/${id}`);
  forgetDraft(id);
  if (id === openId()) newConversation({});
  await refreshApp();
}
export const exportConversation = (id: string, format: 'json' | 'markdown') =>
  download(`/api/sessions/${id}/export${format === 'markdown' ? '?format=markdown' : ''}`);
export async function importConversation(file: File) {
  if (file.size > 30e6) throw new Error(t('conversation.importTooLarge'));
  let data: unknown;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error(t('conversation.importNotJson'));
  }
  if (typeof data !== 'object' || data === null) throw new Error(t('conversation.importNotJson'));
  const session = await post<Session>('/api/import', data);
  await refreshApp();
  await openConversation(session.id);
  toast(t('conversation.imported'), { kind: 'good' });
  if (session.instructions) {
    openDialog({
      title: t('import.instructionsTitle'),
      body: h('div', { class: 'stack' }, h('p', null, t('import.instructionsText')), codeBox(session.instructions, { wrap: true }))
    });
  }
}
// The server answers when the summary is written. Meanwhile the conversation looks like any other that is at work.
export async function summarize(id: string) {
  if (page.runs.has(id)) return;
  begin(id, 'compact');
  try {
    const { summarized, cost } = await post<{ summarized: number; cost: number }>(`/api/sessions/${id}/compact`);
    toast(t('conversation.summarized', { count: summarized, cost: money(cost) }), { kind: 'good' });
  } finally {
    page.runs.delete(id);
    changed('run');
    await catchUpWith(id);
  }
}
async function catchUpWith(id: string) {
  await refreshApp();
  if (id === openId()) await loadConversation(id, { again: true });
}

// --- Messages ---
function begin(id: string, kind: string) {
  page.runs.set(id, { ...newLive(kind), sending: true });
  startTicker();
  changed('run', 'app', 'open');
}
export const send = () => (composer.text.trim() ? start(false) : undefined);
export async function retry() {
  const index = lastQuestion(page.open?.messages ?? []);
  if (busy() || index < 0 || !(await mayDiscard(index, true))) return;
  await start(true);
}
// Without a key nothing can be sent. The window that opens instead says why it is there.
export function askForKey() {
  windows.key(providerOf(page.app, model())?.id);
  toast(t('composer.keyFirst'), { icon: 'key' });
}
async function start(again: boolean) {
  if (busy()) return;
  if (keyMissing()) {
    askForKey();
    return;
  }
  if (mode() === 'code' && !project()) {
    windows.project();
    return;
  }
  const { editing } = composer;
  const replaced = editing && !again ? (page.open?.messages ?? []).findIndex(message => message.id === editing) : -1;
  if (replaced >= 0 && !(await mayDiscard(replaced, false))) return;
  // Locks the box at once, so a second Enter cannot start a second turn.
  page.sending = true;
  page.problems = [];
  changed('run', 'open');
  let taken = again ? null : takeMessage();
  let id = openId();
  try {
    id ??= await create();
    await launch(
      id,
      taken
        ? {
            text: taken.message.text.trim(),
            attachments: taken.message.attachments.map(sentFile),
            ...(replaced >= 0 ? { editFrom: editing } : {})
          }
        : { retry: true }
    );
    taken = null;
    await catchUpWith(id);
  } catch (error) {
    taken?.putBack();
    neverStarted(id, error);
  } finally {
    page.sending = false;
    changed('run', 'open', 'app');
  }
}
const sentFile = ({ name, kind, text, dataUrl }: Attachment) =>
  kind === 'text' ? { name, text } : { name, data: dataUrl?.slice(dataUrl.indexOf(',') + 1) };
async function create(): Promise<string> {
  const { mode: kind, project: repo, instructions } = page.next;
  const { id } = await post<Session>('/api/sessions', { mode: kind, repo, instructions: instructions.trim() || undefined });
  keepComposerFor(id);
  page.next.instructions = '';
  await loadConversation(id);
  go(id);
  // The first conversation of all brings its details along.
  if (panelFits.matches && !page.panelOpen && panelWanted(true)) {
    page.panelOpen = true;
    changed('layout');
  }
  return id;
}
async function launch(id: string, message: object) {
  begin(id, 'run');
  await post(`/api/sessions/${id}/run`, { detach: true, ...message });
  started(id);
}
function neverStarted(id: string | null, error: unknown) {
  if (id && page.runs.get(id)?.sending) page.runs.delete(id);
  page.problems = [{ text: messageOf(error), error: true }];
}
// Sends the request that a limit stopped or that failed. Everything that the conversation already has stays, so there is nothing to ask.
export async function resume({ model, maxTokens }: Pick<WayOut, 'model' | 'maxTokens'> = {}) {
  const id = openId();
  if (!id || busy()) return;
  if (keyMissing()) {
    askForKey();
    return;
  }
  page.sending = true;
  page.problems = [];
  changed('run', 'open');
  try {
    if (model) await change(id, { model });
    await launch(id, { resume: true, maxTokens });
    await catchUpWith(id);
  } catch (error) {
    neverStarted(id, error);
  } finally {
    page.sending = false;
    changed('run', 'open', 'app');
  }
}
// Says what a retry or an edit throws away, when there is something to say.
async function mayDiscard(index: number, keepFirst: boolean): Promise<boolean> {
  const { messages, actions } = discarded(page.open?.messages ?? [], page.open?.actions ?? [], index, keepFirst);
  const parts = [
    keepFirst || !messages ? '' : t('message.discardMessages', { count: messages }),
    actions ? t('message.discardActions', { count: actions }) : ''
  ].filter(Boolean);
  return (
    !parts.length || askConfirm({ title: t('message.discardTitle'), text: parts.join('\n\n'), yes: t('message.discard'), danger: true })
  );
}
export function edit(message: StoredMessage) {
  const text = message.content.find(block => block.type === 'text');
  write({ text: text?.text ?? '', editing: message.id, attachments: [] });
  changed('open');
  focusPrompt();
}
export function cancelEdit() {
  clearComposer();
  changed('open');
  focusPrompt();
}
export async function fork(message: StoredMessage) {
  const copy = await post<Session>(`/api/sessions/${openId()}/fork`, { messageId: message.id });
  await refreshApp();
  await openConversation(copy.id);
  toast(t('conversation.forked'), { kind: 'good' });
}
export async function stop() {
  const id = openId();
  const running = live();
  if (!id || !running) return;
  running.stopping = true;
  changed('run');
  if (!running.sending) await post(`/api/sessions/${id}/stop`);
}
export const loadFile = async (path: string) =>
  (await get<{ text: string }>(`/api/sessions/${openId()}/file?path=${encodeURIComponent(path)}`)).text;
