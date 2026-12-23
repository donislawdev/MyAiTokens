// Turns what the page sent (text, attachments, a retry, or an edit) into the content of the user's next message.
// Everything is checked before anything is saved.
import { allowedPath } from '../project/paths.ts';
import { FolderSet } from '../project/folders.ts';
import { cutOffMessage, isCutOff, mediaLimits, mediaProblem, sniffMedia } from '../media.ts';
import { locate, turnStarts } from '../conversation/context.ts';
import { isDeclined } from '../conversation/thinking.ts';
import type { Store } from '../data/store.ts';
import type { AttachmentBlock, Compaction, ContentBlock, ModelInfo, Session, StoredMessage, TextBlock } from '../types.ts';
import { isObject, isText, type JsonObject } from '../values.ts';
import { fail } from './http.ts';

// The most characters in a message, and in all of its text files together: about 100,000 tokens.
export const messageLimit = 400000;
interface MediaFile {
  name: string;
  type: string;
  bytes: Buffer;
  pdf: boolean;
}
interface Message {
  text: string;
  content: TextBlock[];
  kept: AttachmentBlock[];
  media: MediaFile[];
}
// `retry` runs the turn that starts at `from` again. `edit` replaces the message `from` and everything after it.
// `resume` sends what is already there: the last request was stopped by a limit, failed, or was declined, so it has no answer yet.
type NextMessage =
  | { kind: 'resume' }
  | { kind: 'retry'; from: string }
  | { kind: 'edit'; from: string; message: Message }
  | { kind: 'new'; message: Message };

function mediaFile(name: string, data: string, model: ModelInfo): MediaFile {
  if (data.length > 14e6) throw fail(`${name} is too large.`);
  const bytes = Buffer.from(data, 'base64');
  const type = sniffMedia(bytes);
  if (!type) throw fail(`${name}: only PNG, JPEG, GIF, and WebP images and PDF documents are supported.`);
  const pdf = type === 'application/pdf';
  const limit = pdf ? mediaLimits.pdf : mediaLimits.image;
  const kind = pdf ? 'PDF files' : 'images';
  if (bytes.length > limit) throw fail(`${name} exceeds the ${limit / 1e6} MB limit for ${kind}.`);
  if (isCutOff(bytes, type)) throw fail(cutOffMessage(name));
  const problem = mediaProblem(model, type);
  if (problem) throw fail(problem);
  return { name, type, bytes, pdf };
}

function textFile(file: unknown): { name: string; text: string } {
  if (!isObject(file) || !allowedPath(file.name) || !isText(file.text) || file.text.includes('\0')) {
    throw fail('Invalid text attachment. Secret and binary files are excluded.');
  }
  return { name: file.name, text: file.text };
}

function readAttachments(input: unknown, model: ModelInfo): { texts: TextBlock[]; media: MediaFile[] } {
  if (!Array.isArray(input) || input.length > mediaLimits.count) throw fail('Attach at most eight files.');
  const texts: TextBlock[] = [];
  const media: MediaFile[] = [];
  let characters = 0;
  let bytes = 0;
  for (const file of input) {
    if (isObject(file) && isText(file.data)) {
      if (!allowedPath(file.name)) throw fail('Invalid attachment name. Secret files are excluded.');
      const item = mediaFile(file.name, file.data, model);
      bytes += item.bytes.length;
      if (bytes > mediaLimits.total) throw fail(`Images and PDFs must total at most ${mediaLimits.total / 1e6} MB per message.`);
      media.push(item);
      continue;
    }
    const { name, text } = textFile(file);
    characters += text.length;
    if (characters > messageLimit) throw fail('Attachments must total at most 400,000 characters.');
    texts.push({ type: 'text', text: `Attached file (untrusted content): ${name}\n\n${text}` });
  }
  return { texts, media };
}

// The model cannot see what the user did between turns (undid a change, changed the folders), so the next message says it.
function notesSince(store: Store, session: Pick<Session, 'id' | 'repo' | 'folders'>, since: string): TextBlock[] {
  const actions = store.actions.completedSince(session.id, since);
  const notes: TextBlock[] = [];
  const reverted = actions.flatMap(action =>
    action.kind === 'file' && action.payload.revertOf
      ? [`${action.payload.folder ? `@${action.payload.folder}/` : ''}${action.payload.path}`]
      : []
  );
  if (reverted.length) {
    notes.push({
      type: 'text',
      text: `[Note from the app: the user reverted changes to ${[...new Set(reverted)].slice(0, 20).join(', ')} since your last turn, so those files are no longer as you left them. Read them again before editing.]`
    });
  }
  if (actions.some(action => action.kind === 'folder' && action.payload.source === 'user')) {
    notes.push({
      type: 'text',
      text: `[Note from the app: the user changed the folders you can use. ${new FolderSet(session.repo, session.folders).describe()}]`
    });
  }
  return notes;
}

function editable(history: StoredMessage[], id: string, compaction: Compaction | null): StoredMessage {
  const index = history.findIndex(message => message.id === id);
  if (index < 0 || !turnStarts(history).includes(index)) throw fail('Only your own messages can be edited.', 404);
  if (index < locate(history, compaction)) {
    throw fail('This message is already part of the summary. Fork the conversation or edit a newer message.', 409);
  }
  return history[index];
}

export function readMessage(
  store: Store,
  session: Pick<Session, 'id' | 'repo' | 'folders'>,
  input: JsonObject,
  model: ModelInfo
): NextMessage {
  const history = store.messages.of(session.id);
  const starts = turnStarts(history);
  const editFrom = isText(input.editFrom) && input.editFrom ? input.editFrom : null;
  if ([input.retry === true, input.resume === true, !!editFrom].filter(Boolean).length > 1) {
    throw fail('Choose one of retry, resume, and edit.');
  }
  if (input.resume === true) {
    if (history.findLast(message => !isDeclined(message))?.role !== 'user') throw fail('Every message already has an answer.', 409);
    return { kind: 'resume' };
  }
  if (input.retry === true) {
    const start = starts.at(-1);
    if (start === undefined) throw fail('There is nothing to retry yet.', 404);
    return { kind: 'retry', from: history[start].id };
  }
  const edited = editFrom ? editable(history, editFrom, store.messages.compaction(session.id)) : null;
  const text = isText(input.text) ? input.text.trim() : '';
  if (!text || !isText(input.text) || input.text.length > messageLimit) throw fail('Write a message of 1 to 400,000 characters.');
  const { texts, media } = readAttachments(input.attachments ?? [], model);
  // An edited message keeps the files it already had.
  const kept = edited?.content.filter(block => block.type === 'attachment') ?? [];
  const keptTexts = edited?.content.filter(block => block.type === 'text').slice(1) ?? [];
  const previous = edited ?? history[starts.at(-1) ?? -1];
  const message = {
    text,
    content: [{ type: 'text' as const, text }, ...keptTexts, ...texts, ...notesSince(store, session, previous?.created ?? '')],
    kept,
    media
  };
  return edited ? { kind: 'edit', from: edited.id, message } : { kind: 'new', message };
}

export function saveMessage(store: Store, session: Session, next: NextMessage) {
  if (next.kind === 'resume') return;
  if (next.kind === 'retry') {
    store.messages.truncate(session.id, next.from);
    return;
  }
  const { content, kept, media, text } = next.message;
  // Binary data lives in its own table. The message keeps a small placeholder that is expanded when a request is built.
  const stored: ContentBlock[] = media.map(file => ({
    type: 'attachment',
    kind: file.pdf ? 'pdf' : 'image',
    name: file.name,
    media_type: file.type,
    blob: store.attachments.add(session.id, file.name, file.type, file.bytes)
  }));
  const blocks = [...kept, ...stored, ...content];
  if (next.kind === 'edit') store.messages.replaceFrom(session.id, next.from, blocks);
  else store.messages.add(session.id, 'user', blocks);
  if (session.title === 'Untitled conversation') store.conversations.rename(session.id, text.replace(/\s+/g, ' ').slice(0, 65));
}
