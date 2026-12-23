// Every tool call of the model needs a result after it, or no provider accepts the conversation. A call is left without one when the
// app stops while a tool runs. The missing results are added here, and they say that nobody knows how the action ended.
import type { ContentBlock, StoredMessage } from '../types.ts';
import type { Messages } from './messages.ts';

function missingResults(message: StoredMessage, next: StoredMessage | undefined): ContentBlock[] {
  if (message.role !== 'assistant') return [];
  const after = next?.role === 'user' ? next.content : [];
  const recorded = new Set(after.flatMap(block => (block.type === 'tool_result' ? [block.tool_use_id] : [])));
  return message.content
    .filter(block => block.type === 'tool_use')
    .filter(call => !recorded.has(call.id))
    .map(call => ({
      type: 'tool_result',
      tool_use_id: call.id,
      is_error: true,
      content:
        'The application stopped before this tool result was recorded. A previously approved action may already have run. Inspect the workspace before retrying; do not assume the action succeeded or failed.'
    }));
}

export function repairToolHistory(messages: Messages, conversations: string[]) {
  for (const id of conversations) {
    const all = messages.of(id);
    for (const [index, message] of all.entries()) {
      const next = all.at(index + 1);
      const missing = missingResults(message, next);
      if (!missing.length) continue;
      if (!next) messages.add(id, 'user', missing);
      else if (next.role === 'user') {
        next.content = [...missing, ...next.content];
        messages.setContent(next.id, next.content);
      }
    }
  }
}
