// How file lists and search results are written for a model: short, and always saying when something was left out.
import { withoutEnd } from '../values.ts';
import type { SearchResult } from './search.ts';

// Compact listing: one path per line, and a directory overview when there are too many files to list at once.
export function formatListing(files: string[], directory: unknown = '', contains: unknown = '', capped = false): string {
  const prefix =
    typeof directory === 'string' && directory ? `${withoutEnd(directory.replaceAll('\\', '/').replace(/^\/+/, ''), '/')}/` : '';
  const needle = typeof contains === 'string' ? contains.toLowerCase() : '';
  const inside = files.filter(file => (!prefix || file.startsWith(prefix)) && (!needle || file.toLowerCase().includes(needle)));
  const where = `${prefix ? ` under ${prefix}` : ''}${needle ? ` containing "${contains}"` : ''}`;
  const more = capped
    ? `\n[The project has more files than could be listed. Only ${files.length.toLocaleString('en-US')} of them were looked at.]`
    : '';
  if (!inside.length) return `No files${where}.${more}`;
  if (inside.length <= 400) return `${inside.length} files${where}:\n${inside.join('\n')}${more}`;
  const direct: string[] = [];
  const folders = new Map<string, number>();
  for (const file of inside) {
    const rest = file.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash < 0) direct.push(file);
    else folders.set(rest.slice(0, slash), (folders.get(rest.slice(0, slash)) || 0) + 1);
  }
  return [
    `${inside.length} files${where}: too many to list at once. Call list_files with a directory, or with contains, to narrow it down.`,
    'Directories:',
    ...[...folders].map(([name, count]) => `${prefix}${name}/ (${count} files)`),
    ...(direct.length ? ['Files here:', ...direct] : []),
    more.trim()
  ]
    .filter(Boolean)
    .join('\n');
}

const files = (count: number) => `${count} file${count === 1 ? '' : 's'}`;
// Without Git, a large project is only searched in part. Say so, or "no matches" would read as "it is not in the project".
function notSearched({ skippedLarge, listCapped }: SearchResult): string {
  const notes: string[] = [];
  if (listCapped) {
    notes.push(
      '[The project has more files than could be listed, so some were not searched. Use path to search a specific folder, or read_file for a file you know.]'
    );
  }
  if (skippedLarge.length) {
    notes.push(
      `[${files(skippedLarge.length)} ${skippedLarge.length === 1 ? 'was' : 'were'} too large to scan (over 2 MB) and not searched: ${skippedLarge.slice(0, 5).join(', ')}${skippedLarge.length > 5 ? ', …' : ''}. Read them with read_file in line windows.]`
    );
  }
  return notes.join('\n');
}
export function formatSearch(result: SearchResult): string {
  const { offset, filesSearched, matches } = result;
  const partial = notSearched(result);
  const found = result.files?.length ?? matches.length;
  const limit = result.truncated ? ' (limit reached: narrow it with path or a more specific query)' : '';
  // git grep does not count the files it looked at. The project is searched as a whole, with the files that .gitignore hides.
  if (!found && (result.files || !offset)) {
    return [`No matches in ${filesSearched === undefined ? 'the project' : files(filesSearched)}${limit}.`, partial]
      .filter(Boolean)
      .join('\n');
  }
  if (!found) return `No more matches after the first ${offset}.`;
  return [...(result.files ? fileRows(result.files, result, limit) : matchRows(result, limit)), partial].filter(Boolean).join('\n');
}
function fileRows(list: { path: string; count: number }[], { offset, filesSearched }: SearchResult, limit: string): string[] {
  const page = list.slice(offset, offset + 300);
  const next = offset + page.length;
  const left = list.length - next;
  if (!page.length) return [`No files at offset ${offset}: only ${list.length} files match.`];
  const total = list.reduce((sum, file) => sum + file.count, 0);
  const searched = filesSearched === undefined ? '' : ` of ${filesSearched}`;
  const showing = offset ? ` (showing files ${offset + 1}-${next})` : '';
  return [
    `${total} matches in ${list.length}${searched} files${limit}${showing}:`,
    ...page.map(({ path, count }) => `${path} (${count})`),
    left > 0 ? `[${left} more files. Call again with offset ${next}, or narrow it with path.]` : ''
  ];
}
function matchRows({ matches, offset, filesSearched, total = 0 }: SearchResult, limit: string): string[] {
  const next = offset + matches.length;
  const searched = filesSearched === undefined ? '' : ` in ${files(filesSearched)}`;
  const showing = offset ? ` (matches ${offset + 1}-${next})` : '';
  const rows = matches.flatMap(({ path, line, text, before, after }) => [
    ...before.map((row, index) => `${path}-${line - before.length + index}- ${row}`),
    `${path}:${line}: ${text}`,
    ...after.map((row, index) => `${path}-${line + 1 + index}- ${row}`),
    ...(before.length || after.length ? ['--'] : [])
  ]);
  return [
    `${matches.length} matches${searched}${showing}${limit}:`,
    ...rows,
    total > next ? `[${total - next} more matches. Call again with offset ${next}, or narrow it with path.]` : ''
  ];
}
