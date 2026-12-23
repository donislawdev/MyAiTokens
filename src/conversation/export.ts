import { findProvider } from '../providers/registry.ts';
import type { HistoryMessage, Session } from '../types.ts';

// Readable Markdown export of a conversation. Tool results and thinking are left out; the JSON export keeps everything.
const brief = (value: unknown) => JSON.stringify(value ?? {}).slice(0, 200);
// Every answer remembers the model that wrote it (see reasoningContext), except those from before that was saved.
const author = ({ ctx = '' }: HistoryMessage) => findProvider(ctx.split('|')[0])?.provider.assistant ?? 'Assistant';

export function conversationMarkdown(session: Pick<Session, 'title' | 'mode' | 'repo' | 'created'>, messages: HistoryMessage[]): string {
  const lines = [
    `# ${session.title}`,
    '',
    `_${session.mode === 'code' ? 'Code' : 'Chat'} conversation${session.repo ? ` · ${session.repo}` : ''} · started ${session.created}_`,
    ''
  ];
  for (const message of messages) {
    const parts: string[] = [];
    for (const block of message.content) {
      if (block.type === 'text') parts.push(block.text);
      else if (block.type === 'attachment') parts.push(`_Attached ${block.kind}: ${block.name}_`);
      else if (block.type === 'tool_use') parts.push(`> Tool \`${block.name}\`: ${brief(block.input)}`);
      else if (block.type === 'server_tool_use') {
        parts.push(`> ${block.name === 'web_fetch' ? 'Web page' : 'Web search'}: ${brief(block.input)}`);
      }
    }
    if (!parts.length) continue;
    lines.push(`## ${message.role === 'user' ? 'You' : author(message)}`, '', parts.join('\n\n'), '');
  }
  return lines.join('\n');
}
