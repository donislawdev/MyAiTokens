// The message that is being written. Each conversation keeps its own, so switching to another one loses nothing.
// The text also survives a reload of the page. Attached files do not, because they can be large.
import { messageLimit, type Attachment } from '../logic/attachments.ts';
import { changed } from './changes.ts';

interface Draft { text: string; attachments: Attachment[]; editing: string | null }
const empty = (): Draft => ({ text: '', attachments: [], editing: null });
const drafts = new Map<string, Draft>(), storageName = 'drafts';
// `editing` is the id of an earlier message that this one will replace.
export let composer: Draft = empty();
let current = 'new';

try {
  for (const [id, text] of Object.entries(JSON.parse(sessionStorage.getItem(storageName) ?? '{}'))) if (typeof text === 'string') drafts.set(id, { ...empty(), text });
} catch { /* A page without storage starts with an empty box. */ }
composer = drafts.get(current) ?? composer;

function store() {
  const texts = [...drafts].filter(([, draft]) => draft.text && !draft.editing).map(([id, draft]) => [id, draft.text.slice(0, messageLimit)]);
  try { sessionStorage.setItem(storageName, JSON.stringify(Object.fromEntries(texts))); } catch { /* It stays until the page is closed. */ }
}
export function write(values: Partial<Draft>, quiet = false) {
  Object.assign(composer, values);
  drafts.set(current, composer); store();
  if (!quiet) changed('composer');
}
// Something ready-made is added to what is already written, never put in its place.
export const addText = (text: string) => { write({ text: composer.text.trim() ? `${composer.text.trimEnd()}\n\n${text}` : text }); };
export function clearComposer() { composer = empty(); drafts.delete(current); store(); changed('composer'); }
export function switchComposer(id: string | null) {
  current = id ?? 'new'; composer = drafts.get(current) ?? empty();
  changed('composer');
}
export function forgetDraft(id: string) { drafts.delete(id); store(); }
// A new conversation got its id: what was written for it now belongs to it.
export function keepComposerFor(id: string) { drafts.delete(current); current = id; drafts.set(id, composer); store(); }
