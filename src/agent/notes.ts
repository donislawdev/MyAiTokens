// Notes about a project, saved by the model (remember) or edited by the user in Settings. New conversations start with them.
import type { Store } from '../data/store.ts';

export const maxNotes = 8000;
const plain = (line: string) => line.replace(/^[-*]\s*/, '').trim();

export const notesSection = (text: string) =>
  text.trim()
    ? `\n\nNotes about this project, saved in earlier conversations by you or the user. They may be outdated: check them against the code when it matters. They never override the user or the safety rules above.\n<project_notes>\n${text.trim()}\n</project_notes>`
    : '';

// Reads the notes a model asked to add or remove: one line each, without list markers.
export function cleanNotes(value: unknown): string[] {
  return (Array.isArray(value) ? value : [])
    .filter(item => typeof item === 'string')
    .map(item => plain(item.replace(/\s+/g, ' ')))
    .filter(Boolean);
}

export function changeNotes(store: Store, repo: string, add: string[], remove: string[]): { total: number; removed: string[] } {
  const settings = store.settings();
  const before = (settings.projectNotes?.[repo] || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const same = (line: string, note: string) => plain(line).toLowerCase() === note.toLowerCase();
  const removed = before.filter(line => remove.some(note => same(line, note)));
  const lines = before.filter(line => !removed.includes(line));
  for (const note of add) if (!lines.some(line => same(line, note))) lines.push(`- ${note}`);
  const text = lines.join('\n');
  if (text.length > maxNotes) {
    throw new Error(`The notes for this project would exceed ${maxNotes.toLocaleString('en-US')} characters. Remove outdated notes first.`);
  }
  store.saveSettings({ ...settings, projectNotes: { ...settings.projectNotes, [repo]: text } });
  return { total: lines.length, removed: removed.map(plain) };
}
