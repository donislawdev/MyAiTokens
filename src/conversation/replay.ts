// The part of a saved conversation that a new turn starts from, in a form the chosen model accepts. A conversation can go on with a model of
// another provider, and what one provider wrote for itself (its reasoning, its web results) means nothing to the next.
import type { Store } from '../data/store.ts';
import { mediaProblem } from '../media.ts';
import type { ProviderDefinition } from '../providers/contract.ts';
import { findProvider } from '../providers/registry.ts';
import type { ContentBlock, HistoryMessage, ModelInfo } from '../types.ts';
import { buildHistory, describeBlock } from './context.ts';
import { pruneOldResults } from './old-results.ts';
import { dropEarlierThinking, isThinkingBlock, replayMessages, writtenBy } from './thinking.ts';

type Provider = Pick<ProviderDefinition, 'id' | 'reasoningScope'>;

// An answer of another provider keeps what everyone understands: its text and its calls of this app's tools. Reasoning goes. Web results
// become a line of text that names them.
function translate(message: HistoryMessage, provider: Provider): HistoryMessage {
  if (message.role !== 'assistant') return message;
  // Answers from before the writer was saved belong to the first provider, the only one there was.
  const foreign = findProvider(writtenBy(message))?.provider.id !== provider.id;
  const content = message.content.flatMap((block): ContentBlock[] => {
    const native = 'native' in block ? block.native : undefined;
    if (native ? native.provider === provider.id : !foreign) return [block];
    if (isThinkingBlock(block) || block.type === 'server_tool_use') return [];
    if (block.type === 'text') return [{ type: 'text', text: block.text }];
    if (block.type === 'tool_use') return [{ type: 'tool_use', id: block.id, name: block.name, input: block.input }];
    const text = describeBlock(block);
    return text ? [{ type: 'text', text }] : [];
  });
  return { ...message, content };
}

// Puts a note in the place of every image and PDF that the model cannot read, because the API would refuse the whole conversation.
function leaveOutMedia(history: HistoryMessage[], model: ModelInfo): number {
  let count = 0;
  const readable = <T extends ContentBlock>(block: T) => {
    if ((block.type !== 'image' && block.type !== 'document') || !mediaProblem(model, block.source.media_type)) return block;
    count++;
    return {
      type: 'text' as const,
      text: `[${block.type === 'document' ? 'A PDF file' : 'An image'} was here. The current model cannot read it, so it was left out.]`
    };
  };
  history.forEach((message, index) => {
    if (message.role !== 'user') return;
    const before = count;
    const content = message.content.map((block): ContentBlock =>
      block.type === 'tool_result' && Array.isArray(block.content) ? { ...block, content: block.content.map(readable) } : readable(block)
    );
    if (count > before) history[index] = { ...message, content };
  });
  return count;
}

interface StartOptions {
  provider: Provider;
  model: ModelInfo;
  shorten: boolean;
}
// `next` is a message that is not saved yet. `leftOut` counts the images and PDFs that the model cannot read.
export function startingHistory(
  store: Pick<Store, 'messages' | 'attachments'>,
  sessionId: string,
  { provider, model, shorten }: StartOptions,
  next?: ContentBlock[]
): { history: HistoryMessage[]; leftOut: number } {
  const bound = provider.reasoningScope === 'conversation';
  const history = replayMessages(
    buildHistory(store, sessionId, bound).map(message =>
      translate({ role: message.role, content: message.content, id: message.id, ctx: message.ctx }, provider)
    )
  );
  if (next) history.push({ role: 'user', content: next });
  // Reasoning that is signed together with the results in front of it does not survive when they are shortened.
  if (shorten && pruneOldResults(history) && bound) dropEarlierThinking(history);
  return { history, leftOut: leaveOutMedia(history, model) };
}
