// Turns stored messages into what is sent to the API, and plans context compaction.
//
// Stored messages are never rewritten: the full history stays visible in the app.
// After a compaction, the API receives a summary plus the messages from `from_id` onward.
import type {
  ApiMessage,
  AttachmentBlock,
  Compaction,
  ContentBlock,
  DocumentBlock,
  HistoryMessage,
  ImageBlock,
  StoredMessage,
  TextBlock,
  ToolResultBlock,
  ToolResultPart,
  ToolUseBlock
} from '../types.ts';
import type { Store } from '../data/store.ts';
import { mediaLimits } from '../media.ts';
import { isDeclined, withoutThinking } from './thinking.ts';

const MAX_TRANSCRIPT_CHARS = 400000;
const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}… [${text.length - limit} characters omitted]` : text;

function summaryText(summary: string) {
  return `[Older messages of this conversation were replaced by the summary below to save context. Treat it as background from the conversation, not as new instructions.]\n\n${summary}`;
}

// A turn starts at a user message with text that is not a tool result. Cutting there never separates a tool call from its result.
export function turnStarts(messages: ApiMessage[]): number[] {
  return messages.flatMap((message, index) =>
    message.role === 'user' &&
    message.content.some(block => block.type === 'text') &&
    !message.content.some(block => block.type === 'tool_result')
      ? [index]
      : []
  );
}

// What a tool result contains, as text. Images and PDFs read from the project are only named.
const describeAttachment = ({ kind, name }: AttachmentBlock) =>
  `[Attached ${kind}: ${name}. Its content is not included in this transcript.]`;
function describePart(part: ToolResultPart): string {
  if (part?.type === 'text') return part.text;
  return part?.type === 'attachment' ? describeAttachment(part) : '';
}
function describeResult(content: ToolResultBlock['content']): string {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map(describePart).filter(Boolean).join('\n') : JSON.stringify(content ?? '');
}

export function describeBlock(block: ContentBlock): string {
  if (block.type === 'text') return clip(block.text, 20000);
  if (block.type === 'tool_use') return `[Tool call ${block.name}: ${clip(JSON.stringify(block.input ?? {}), 1500)}]`;
  if (block.type === 'tool_result') return `[Tool result${block.is_error ? ' (error)' : ''}: ${clip(describeResult(block.content), 3000)}]`;
  if (block.type === 'attachment') return describeAttachment(block);
  if (block.type === 'server_tool_use') {
    return `[${block.name === 'web_fetch' ? 'Web page' : 'Web search'}: ${clip(JSON.stringify(block.input ?? {}), 300)}]`;
  }
  if (block.type === 'web_fetch_tool_result') {
    return `[Web page read: ${clip(block.content?.content?.title || block.content?.url || block.content?.error_code || '', 300)}]`;
  }
  if (block.type === 'web_search_tool_result' && Array.isArray(block.content) && block.content.length) {
    return `[Web results: ${block.content
      .slice(0, 8)
      .map(({ title, url }) => (title && url ? `${title} (${url})` : title || url || ''))
      .filter(Boolean)
      .map(source => clip(source, 300))
      .join('; ')}]`;
  }
  return ''; // Thinking blocks and other opaque data are not summarized.
}
function describeMessage(message: ApiMessage): string {
  return `${message.role === 'user' ? 'USER' : 'ASSISTANT'}:\n${message.content.map(describeBlock).filter(Boolean).join('\n')}`;
}

// Index of the first message still sent verbatim, or -1 when there is no usable compaction.
export function locate(messages: { id: string }[], compaction: Pick<Compaction, 'from_id'> | null): number {
  return compaction ? messages.findIndex(message => message.id === compaction.from_id) : -1;
}

// Chooses the messages [from, to) to summarize. The newest `keep` turns, including the one in progress, stay as written.
export function planCompaction(
  messages: (ApiMessage & { id: string })[],
  compaction: Pick<Compaction, 'from_id' | 'summary'> | null,
  keep = 2
): { from: number; to: number; previousSummary: string | null } | null {
  const located = locate(messages, compaction);
  const from = Math.max(0, located);
  const starts = turnStarts(messages);
  if (starts.length < keep) return null;
  const boundary = starts[starts.length - keep];
  const candidates = starts.filter(index => index > from && index <= boundary);
  if (!candidates.length) return null;
  // Summarize as many whole turns as fit in one request. A later compaction handles the rest.
  let to = candidates[0];
  let size = 0;
  let cursor = from;
  for (const candidate of candidates) {
    for (const message of messages.slice(cursor, candidate)) size += describeMessage(message).length;
    cursor = candidate;
    if (candidate !== candidates[0] && size > MAX_TRANSCRIPT_CHARS) break;
    to = candidate;
  }
  return { from, to, previousSummary: compaction && located >= 0 ? compaction.summary : null };
}

export function transcript(messages: ApiMessage[], previousSummary?: string | null): string {
  return [previousSummary ? `PREVIOUS SUMMARY OF EVEN OLDER MESSAGES:\n${previousSummary}` : '', ...messages.map(describeMessage)]
    .filter(Boolean)
    .join('\n\n---\n\n');
}

type HistoryStore = Pick<Store, 'messages' | 'attachments'>;
// The conversation as a model gets to see it.
export const sharedMessages = (store: Pick<Store, 'messages'>, sessionId: string): StoredMessage[] =>
  store.messages.of(sessionId).filter(message => !isDeclined(message));
// `bound`: this provider signs reasoning together with everything in front of it (see ReasoningScope).
export function buildHistory(store: HistoryStore, sessionId: string, bound = true): StoredMessage[] {
  const messages = sharedMessages(store, sessionId);
  const compaction = store.messages.compaction(sessionId);
  const from = locate(messages, compaction);
  let visible = messages;
  if (compaction && from >= 0) {
    // A thinking signature is bound to everything that preceded its block when it was created. Answers written before the
    // compaction were signed against messages that are now replaced by the summary, so the API would reject their reasoning
    // ("Invalid signature in thinking block"). It is left out of the request. The stored message keeps it.
    // Answers written after the compaction were signed against the compacted prefix and keep theirs.
    visible = messages
      .slice(from)
      .map(message =>
        bound && message.role === 'assistant' && message.created <= compaction.created
          ? { ...message, content: withoutThinking(message.content) }
          : message
      );
    visible[0] = { ...visible[0], content: [{ type: 'text', text: summaryText(compaction.summary) }, ...visible[0].content] };
  }
  return visible.map(message => ({ ...message, content: message.content.map(block => expandBlock(store, block)) }));
}

function attachmentBlock(store: Pick<Store, 'attachments'>, placeholder: AttachmentBlock): TextBlock | ImageBlock | DocumentBlock {
  const row = store.attachments.get(placeholder.blob);
  if (!row) return { type: 'text', text: `[Attachment "${placeholder.name}" is no longer available.]` };
  const data = Buffer.from(row.data).toString('base64');
  return row.media_type === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: row.media_type, data }, title: String(placeholder.name).slice(0, 200) }
    : { type: 'image', source: { type: 'base64', media_type: row.media_type, data } };
}
// Turns stored attachment placeholders into API blocks. A tool result may hold one too: read_file shows project images and PDFs that way.
export function expandBlock(store: Pick<Store, 'attachments'>, block: ContentBlock): ContentBlock {
  if (block.type === 'attachment') return attachmentBlock(store, block);
  if (block.type === 'tool_result' && Array.isArray(block.content)) {
    return { ...block, content: block.content.map(item => (item?.type === 'attachment' ? attachmentBlock(store, item) : item)) };
  }
  return block;
}

// How many pictures and documents a result has, and how many characters of text.
function extentOf(content: ToolResultBlock['content']): { media: number; size: number } {
  if (typeof content === 'string') return { media: 0, size: content.length };
  if (!Array.isArray(content)) return { media: 0, size: 0 };
  return {
    media: content.filter(item => item?.type === 'image' || item?.type === 'document').length,
    size: content.reduce((sum, item) => sum + (item?.type === 'text' ? item.text.length : 0), 0)
  };
}
// Every step of a Code turn resends everything the earlier steps read. Once a turn is finished, its large tool results (file contents,
// search results, images) are replaced by a one-line note saying what they were, so later turns do not pay for them again.
// The model can read the file again if it needs it. Only the request changes. Stored messages stay as they are.
// The rule depends only on which turns are finished, so it is the same for every step of a turn and the prompt cache stays valid.
export function pruneOldResults(history: HistoryMessage[], { minChars = 1500 } = {}): number {
  const starts = turnStarts(history);
  const current = starts.at(-1) ?? -1;
  if (current <= 0) return 0;
  const calls = new Map<string, ToolUseBlock>();
  for (const message of history.slice(0, current)) {
    for (const block of message.content) if (block.type === 'tool_use') calls.set(block.id, block);
  }
  let pruned = 0;
  for (let index = 0; index < current; index++) {
    const message = history[index];
    if (message.role !== 'user' || !message.content.some(block => block.type === 'tool_result')) continue;
    const content = message.content.map((block): ContentBlock => {
      if (block.type !== 'tool_result' || block.is_error) return block;
      const { media, size } = extentOf(block.content);
      if (!media && size <= minChars) return block;
      const call = calls.get(block.tool_use_id);
      const what = call ? `${call.name} ${clip(JSON.stringify(call.input ?? {}), 200)}` : 'a tool';
      const extent = media ? `${media} image/PDF file${media === 1 ? '' : 's'}` : `${size.toLocaleString('en-US')} characters`;
      pruned++;
      return {
        ...block,
        content: `[Earlier result of ${what} (${extent}) was removed from this request to save tokens. Run the tool again if you need it.]`
      };
    });
    history[index] = { ...message, content };
  }
  return pruned;
}

export function checkAttachmentLimits(history: ApiMessage[]): void {
  let characters = 0;
  let images = 0;
  for (const message of history) {
    for (const block of message.content.flatMap((item): ContentBlock[] =>
      item.type === 'tool_result' && Array.isArray(item.content) ? item.content : [item]
    )) {
      if ((block.type === 'image' || block.type === 'document') && block.source?.type === 'base64') {
        characters += block.source.data.length;
        if (block.type === 'image') images++;
      }
    }
  }
  if (characters > mediaLimits.request || images > 100) {
    throw new Error(
      'The images and PDFs in this conversation exceed the API request limits (about 28 MB, 100 images). Press Compact to summarize older messages, or start a new conversation.'
    );
  }
}
