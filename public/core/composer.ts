// The message that is being written. Each conversation keeps its own, so switching to another one loses nothing.
// The text also survives a reload of the page. Attached files do not, because they can be large.
import { messageLimit, type Attachment } from '../logic/attachments.ts';
import { changed } from './changes.ts';

interface Draft {
  text: string;
  attachments: Attachment[];
  editing: string | null;
}
const empty = (): Draft => ({ text: '', attachments: [], editing: null });
const drafts = new Map<string, Draft>();
const storageName = 'drafts';
// `editing` is the id of an earlier message that this one will replace.
export let composer: Draft = empty();
let current = 'new';

try {
  for (const [id, text] of Object.entries(JSON.parse(sessionStorage.getItem(storageName) ?? '{}'))) {
    if (typeof text === 'string') drafts.set(id, { ...empty(), text });
  }
} catch {
  /* A page without storage starts with an empty box. */
}
composer = drafts.get(current) ?? composer;

function saveDrafts() {
  const texts = [...drafts]
    .filter(([, draft]) => draft.text && !draft.editing)
    .map(([id, draft]) => [id, draft.text.slice(0, messageLimit)]);
  try {
    sessionStorage.setItem(storageName, JSON.stringify(Object.fromEntries(texts)));
  } catch {
    /* It stays until the page is closed. */
  }
}
export function write(values: Partial<Draft>, quiet = false) {
  Object.assign(composer, values);
  drafts.set(current, composer);
  saveDrafts();
  if (!quiet) changed('composer');
}
// Something ready-made is added to what is already written, never put in its place.
export const addText = (text: string) => {
  write({ text: composer.text.trim() ? `${composer.text.trimEnd()}\n\n${text}` : text });
};
export function clearComposer() {
  composer = empty();
  drafts.delete(current);
  saveDrafts();
  changed('composer');
}
export function switchComposer(id: string | null) {
  current = id ?? 'new';
  composer = drafts.get(current) ?? empty();
  changed('composer');
}
export function forgetDraft(id: string) {
  drafts.delete(id);
  saveDrafts();
}
// A message leaves its box the moment it is sent, so what is typed from then on belongs to the next one. When it could not be sent, it goes
// back to that box, in front of what has been written there since.
export function takeMessage(): { message: Draft; putBack: () => void } {
  const box = composer;
  const message = { ...box };
  Object.assign(box, empty());
  saveDrafts();
  changed('composer');
  const putBack = () => {
    Object.assign(box, {
      text: [message.text, box.text].filter(text => text.trim()).join('\n\n'),
      attachments: [...message.attachments, ...box.attachments],
      editing: message.editing
    });
    saveDrafts();
    changed('composer');
  };
  return { message, putBack };
}
// A new conversation got its id: what was written for it now belongs to it, also when another one has been opened in the meantime.
export function keepComposerFor(id: string) {
  const box = current === 'new' ? composer : drafts.get('new');
  drafts.delete('new');
  if (box) drafts.set(id, box);
  if (current === 'new') current = id;
  saveDrafts();
}
