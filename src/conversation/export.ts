import { findProvider } from '../providers/registry.ts';
import type { ContentBlock, HistoryMessage, Session } from '../types.ts';

// Readable Markdown export of a conversation. Tool results and thinking are left out; the JSON export keeps everything.
const brief = (value: unknown) => JSON.stringify(value ?? {}).slice(0, 200);
// Every answer remembers the model that wrote it (see reasoningContext), except those from before that was saved.
const author = ({ ctx = '' }: HistoryMessage) => findProvider(ctx.split('|')[0])?.provider.assistant ?? 'Assistant';

function describe(block: ContentBlock): string {
  if (block.type === 'text') return block.text;
  if (block.type === 'attachment') return `_Attached ${block.kind}: ${block.name}_`;
  if (block.type === 'tool_use') return `> Tool \`${block.name}\`: ${brief(block.input)}`;
  if (block.type === 'server_tool_use') return `> ${block.name === 'web_fetch' ? 'Web page' : 'Web search'}: ${brief(block.input)}`;
  return '';
}

export function conversationMarkdown(
  { title, mode, repo, created }: Pick<Session, 'title' | 'mode' | 'repo' | 'created'>,
  messages: HistoryMessage[]
): string {
  const about = [mode === 'code' ? 'Code conversation' : 'Chat conversation', repo, `started ${created}`].filter(Boolean).join(' · ');
  const lines = [`# ${title}`, '', `_${about}_`, ''];
  for (const message of messages) {
    const parts = message.content.map(describe).filter(Boolean);
    if (!parts.length) continue;
    lines.push(`## ${message.role === 'user' ? 'You' : author(message)}`, '', parts.join('\n\n'), '');
  }
  return lines.join('\n');
}
