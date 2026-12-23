// Finds conversations whose title, tags, or visible message text contains the query. Upper and lower case do not matter.
import type { Store } from '../data/store.ts';
import type { SearchHit } from '../page-data.ts';
import type { ContentBlock } from '../types.ts';

// The visible texts of a saved message. One that cannot be read has none, so it never stops the search.
function textsOf(content: string): string[] {
  try {
    const blocks: ContentBlock[] = JSON.parse(content);
    return blocks.flatMap(block => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : []));
  } catch {
    return [];
  }
}
const around = (text: string, at: number, length: number) =>
  `${at > 40 ? '…' : ''}${text.slice(Math.max(0, at - 40), at + length + 80).replace(/\s+/g, ' ')}…`;

export function searchConversations(store: Store, query: string): SearchHit[] {
  const needle = query.toLowerCase();
  const found = new Map<string, { matches: number; snippet: string }>();
  for (const row of store.messages.containing(needle)) {
    for (const text of textsOf(row.content)) {
      const at = text.toLowerCase().indexOf(needle);
      if (at < 0) continue;
      const entry = found.get(row.session_id) ?? { matches: 0, snippet: around(text, at, needle.length) };
      entry.matches++;
      found.set(row.session_id, entry);
    }
  }
  return store.conversations
    .list()
    .filter(
      session => found.has(session.id) || session.title.toLowerCase().includes(needle) || session.tags.some(tag => tag.includes(needle))
    )
    .slice(0, 50)
    .map(session => ({
      id: session.id,
      title: session.title,
      mode: session.mode,
      matches: found.get(session.id)?.matches || 0,
      snippet: found.get(session.id)?.snippet || ''
    }));
}
