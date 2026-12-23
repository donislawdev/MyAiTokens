// Parts of an answer that several APIs write in the same form.
import type { WebSearchResult } from '../types.ts';
import { asObjects, isObject, isText, type JsonObject } from '../values.ts';

// The arguments of a tool call. Null for a call that was cut off. A tool without parameters can be called with nothing at all.
export function readArguments(written: string): JsonObject | null {
  if (!written.trim()) return {};
  try {
    const input: unknown = JSON.parse(written);
    return isObject(input) ? input : null;
  } catch {
    return null;
  }
}

// The addresses an answer names in its text. Some APIs number them and send the number as the title.
export const citations = (messages: JsonObject[]): WebSearchResult[] =>
  messages
    .flatMap(message => asObjects(message.content))
    .flatMap(part => asObjects(part.annotations))
    .flatMap(({ type, url, title }) =>
      type === 'url_citation' && isText(url)
        ? [{ type: 'web_search_result', url, ...(isText(title) && !/^\d*$/.test(title) ? { title } : {}) }]
        : []
    );

// An address that is only cited belongs to a search too, so the screen can show it as a source. It goes to the last one.
export function addCited(searches: WebSearchResult[][], cited: WebSearchResult[]) {
  const listed = new Set(searches.flat().map(({ url }) => url));
  const last = searches.at(-1);
  for (const source of cited) {
    if (last && !listed.has(source.url)) {
      last.push(source);
      listed.add(source.url);
    }
  }
}
