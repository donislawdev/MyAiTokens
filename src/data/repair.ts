// Every tool call of the model needs a result after it, or no provider accepts the conversation. A call is left without one when the
// app stops while a tool runs. The missing results are added here, and they say that nobody knows how the action ended.
import type { ContentBlock } from '../types.ts';
import type { Store } from './store.ts';

export function repairToolHistory(store: Store, conversations: string[]) {
  for (const id of conversations) {
    const messages = store.messages(id);
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index];
      if (message.role !== 'assistant') continue;
      const calls = message.content.filter(block => block.type === 'tool_use');
      if (!calls.length) continue;
      const next = messages[index + 1];
      const recorded = new Set(
        next?.role === 'user' ? next.content.filter(block => block.type === 'tool_result').map(block => block.tool_use_id) : []
      );
      const missing = calls
        .filter(call => !recorded.has(call.id))
        .map((call): ContentBlock => ({
          type: 'tool_result',
          tool_use_id: call.id,
          is_error: true,
          content:
            'The application stopped before this tool result was recorded. A previously approved action may already have run. Inspect the workspace before retrying; do not assume the action succeeded or failed.'
        }));
      if (!missing.length) continue;
      if (!next) store.addMessage(id, 'user', missing);
      else if (next.role === 'user') {
        next.content = [...missing, ...next.content];
        store.setContent(next.id, next.content);
      }
    }
  }
}
