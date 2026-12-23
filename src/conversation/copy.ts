// Writes a whole conversation at once: a copy of an existing one, or one read from a file. Either all of it is saved or nothing.
import type { Store } from '../data/store.ts';
import { repairToolHistory } from '../data/repair.ts';
import type { ContentBlock, Session } from '../types.ts';
import type { ImportedConversation } from './importer.ts';

// Copies a conversation up to and including one message, with its own copies of the attachments.
export function forkConversation(store: Store, id: string, lastMessageId: string): Session {
  const source = store.session(id);
  const messages = store.messages(id);
  const end = messages.findIndex(message => message.id === lastMessageId);
  if (!source || end < 0) throw new Error('Message not found.');
  return store.transaction(() => {
    const copy = store.createSession(source.mode, source.repo, {
      title: `${source.title} (fork)`.slice(0, 120),
      instructions: source.instructions
    });
    store.setTags(copy.id, source.tags);
    if (source.model) store.setModel(copy.id, source.model);
    if (source.folders.length) store.setFolders(copy.id, source.folders);
    const ids = new Map<string, string>();
    const blobs = new Map<string, string | null>();
    const copyBlock = <T extends ContentBlock>(block: T): T => {
      if (block.type !== 'attachment' || !block.blob) return block;
      if (!blobs.has(block.blob)) {
        const row = store.blob(block.blob);
        blobs.set(block.blob, row ? store.addBlob(copy.id, row.name, row.media_type, row.data) : null);
      }
      const blob = blobs.get(block.blob);
      return blob ? { ...block, blob } : block;
    };
    for (const message of messages.slice(0, end + 1)) {
      // A tool result can hold attachments too (an image that read_file showed to the model).
      const content = message.content.map((block): ContentBlock =>
        block.type === 'tool_result' && Array.isArray(block.content)
          ? { ...block, content: block.content.map(copyBlock) }
          : copyBlock(block)
      );
      ids.set(message.id, store.addMessage(copy.id, message.role, content, undefined, message.ctx || '').id);
    }
    const context = store.context(id);
    const compaction = store.compaction(id);
    if (context) store.requestContext(copy.id, context);
    const start = compaction && ids.get(compaction.from_id);
    if (compaction && start) store.saveCompaction(copy.id, compaction.summary, start);
    return store.session(copy.id) ?? copy;
  });
}

// Saves a conversation that validateImport has already checked and cleaned.
export function saveImport(
  store: Store,
  { title, mode, repo, tags, model, instructions, messages, compaction }: ImportedConversation
): Session {
  return store.transaction(() => {
    const session = store.createSession(mode, repo, { title, instructions });
    store.setTags(session.id, tags);
    if (model) store.setModel(session.id, model);
    const ids = messages.map(message => store.addMessage(session.id, message.role, message.content, message.created, message.ctx).id);
    if (compaction && ids[compaction.fromIndex]) store.saveCompaction(session.id, compaction.summary, ids[compaction.fromIndex]);
    repairToolHistory(store, [session.id]);
    return store.session(session.id) ?? session;
  });
}
