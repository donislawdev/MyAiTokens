// Writes a whole conversation at once: a copy of an existing one, or one read from a file. Either all of it is saved or nothing.
import type { Store } from '../data/store.ts';
import { repairToolHistory } from '../data/repair.ts';
import type { ContentBlock, Session } from '../types.ts';
import type { ImportedConversation } from './importer.ts';

// Copies a conversation up to and including one message, with its own copies of the attachments.
export function forkConversation(store: Store, id: string, lastMessageId: string): Session {
  const source = store.conversations.get(id);
  const messages = store.messages.of(id);
  const end = messages.findIndex(message => message.id === lastMessageId);
  if (!source || end < 0) throw new Error('Message not found.');
  return store.transaction(() => {
    const copy = store.conversations.create(source.mode, source.repo, {
      title: `${source.title} (fork)`.slice(0, 120),
      instructions: source.instructions
    });
    store.conversations.setTags(copy.id, source.tags);
    if (source.model) store.conversations.setModel(copy.id, source.model);
    if (source.folders.length) store.conversations.setFolders(copy.id, source.folders);
    const ids = new Map<string, string>();
    const blobs = new Map<string, string | null>();
    const copyBlock = <T extends ContentBlock>(block: T): T => {
      if (block.type !== 'attachment' || !block.blob) return block;
      if (!blobs.has(block.blob)) {
        const row = store.attachments.get(block.blob);
        blobs.set(block.blob, row ? store.attachments.add(copy.id, row.name, row.media_type, row.data) : null);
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
      ids.set(message.id, store.messages.add(copy.id, message.role, content, undefined, message.ctx || '').id);
    }
    const context = store.conversations.context(id);
    const compaction = store.messages.compaction(id);
    if (context) store.conversations.requestContext(copy.id, context);
    const start = compaction && ids.get(compaction.from_id);
    if (compaction && start) store.messages.saveCompaction(copy.id, compaction.summary, start);
    return store.conversations.get(copy.id) ?? copy;
  });
}

// Saves a conversation that validateImport has already checked and cleaned.
export function saveImport(
  store: Store,
  { title, mode, repo, tags, model, instructions, messages, compaction }: ImportedConversation
): Session {
  return store.transaction(() => {
    const session = store.conversations.create(mode, repo, { title, instructions });
    store.conversations.setTags(session.id, tags);
    if (model) store.conversations.setModel(session.id, model);
    const ids = messages.map(message => store.messages.add(session.id, message.role, message.content, message.created, message.ctx).id);
    if (compaction && ids[compaction.fromIndex]) store.messages.saveCompaction(session.id, compaction.summary, ids[compaction.fromIndex]);
    repairToolHistory(store.messages, [session.id]);
    return store.conversations.get(session.id) ?? session;
  });
}
