// Finds conversations whose title, tags, or visible message text contains the query. Upper and lower case do not matter.
import type { Store } from '../data/store.ts';
import type { SearchHit } from '../page-data.ts';
import type { ContentBlock } from '../types.ts';

export function searchConversations(store: Store, query: string): SearchHit[] {
  const needle = query.toLowerCase();
  const found = new Map<string, { matches: number; snippet: string }>();
  for (const row of store.messagesWith(needle)) {
    let blocks: ContentBlock[];
    try {
      blocks = JSON.parse(row.content);
    } catch {
      continue;
    }
    for (const block of blocks) {
      if (block.type !== 'text' || typeof block.text !== 'string') continue;
      const at = block.text.toLowerCase().indexOf(needle);
      if (at < 0) continue;
      const entry = found.get(row.session_id) || { matches: 0, snippet: '' };
      entry.matches++;
      if (!entry.snippet) {
        entry.snippet = `${at > 40 ? '…' : ''}${block.text.slice(Math.max(0, at - 40), at + needle.length + 80).replace(/\s+/g, ' ')}…`;
      }
      found.set(row.session_id, entry);
    }
  }
  return store
    .sessions()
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
