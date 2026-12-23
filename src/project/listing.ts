// How file lists and search results are written for a model: short, and always saying when something was left out.
import type { SearchResult } from './search.ts';

// Compact listing: one path per line, and a directory overview when there are too many files to list at once.
export function formatListing(files: string[], directory: unknown = '', contains: unknown = '', capped = false): string {
  const prefix = typeof directory === 'string' && directory ? `${directory.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')}/` : '';
  const needle = typeof contains === 'string' ? contains.toLowerCase() : '';
  const inside = files.filter(file => (!prefix || file.startsWith(prefix)) && (!needle || file.toLowerCase().includes(needle)));
  const where = `${prefix ? ` under ${prefix}` : ''}${needle ? ` containing "${contains}"` : ''}`;
  const more = capped ? `\n[The project has more files than could be listed. Only ${files.length.toLocaleString('en-US')} of them were looked at.]` : '';
  if (!inside.length) return `No files${where}.${more}`;
  if (inside.length <= 400) return `${inside.length} files${where}:\n${inside.join('\n')}${more}`;
  const direct: string[] = [], folders = new Map<string, number>();
  for (const file of inside) {
    const rest = file.slice(prefix.length), slash = rest.indexOf('/');
    if (slash < 0) direct.push(file); else folders.set(rest.slice(0, slash), (folders.get(rest.slice(0, slash)) || 0) + 1);
  }
  return [`${inside.length} files${where}: too many to list at once. Call list_files with a directory, or with contains, to narrow it down.`,
    'Directories:', ...[...folders].map(([name, count]) => `${prefix}${name}/ (${count} files)`),
    ...(direct.length ? ['Files here:', ...direct] : []), more.trim()].filter(Boolean).join('\n');
}

export function formatSearch(result: SearchResult): string {
  const limit = result.truncated ? ' (limit reached: narrow it with path or a more specific query)' : '';
  // Without Git, a large project is only searched in part. Say so, or "no matches" would read as "it is not in the project".
  const big = result.skippedLarge?.length ? `\n[${result.skippedLarge.length} file${result.skippedLarge.length === 1 ? ' was' : 's were'} too large to scan (over 2 MB) and not searched: ${result.skippedLarge.slice(0, 5).join(', ')}${result.skippedLarge.length > 5 ? ', …' : ''}. Read them with read_file in line windows.]` : '';
  const partial = `${result.listCapped ? '\n[The project has more files than could be listed, so some were not searched. Use path to search a specific folder, or read_file for a file you know.]' : ''}${big}`;
  const offset = result.offset || 0;
  // git grep does not count the files it looked at; the project (including files that .gitignore hides) is searched as a whole.
  const scope = result.filesSearched == null ? 'the project' : `${result.filesSearched} files`;
  if (result.files) {
    if (!result.files.length) return `No matches in ${scope}${limit}.${partial}`;
    const page = result.files.slice(offset, offset + 300);
    if (!page.length) return `No files at offset ${offset}: only ${result.files.length} files match.`;
    const total = result.files.reduce((sum, file) => sum + file.count, 0);
    const left = result.files.length - offset - page.length;
    return [`${total} matches in ${result.files.length}${result.filesSearched == null ? '' : ` of ${result.filesSearched}`} files${limit}${offset ? ` (showing files ${offset + 1}-${offset + page.length})` : ''}:`, ...page.map(file => `${file.path} (${file.count})`), ...(left > 0 ? [`[${left} more files. Call again with offset ${offset + page.length}, or narrow it with path.]`] : []), ...(partial ? [partial.trim()] : [])].join('\n');
  }
  if (!result.matches.length) return offset ? `No more matches after the first ${offset}.` : `No matches in ${scope}${limit}.${partial}`;
  const more = result.total !== undefined && result.total > offset + result.matches.length ? result.total - offset - result.matches.length : 0;
  const out = [`${result.matches.length} matches${result.filesSearched == null ? '' : ` in ${result.filesSearched} files`}${offset ? ` (matches ${offset + 1}-${offset + result.matches.length})` : ''}${limit}:`];
  for (const match of result.matches) {
    match.before.forEach((text, index) => out.push(`${match.path}-${match.line - match.before.length + index}- ${text}`));
    out.push(`${match.path}:${match.line}: ${match.text}`);
    match.after.forEach((text, index) => out.push(`${match.path}-${match.line + 1 + index}- ${text}`));
    if (match.before.length || match.after.length) out.push('--');
  }
  if (more) out.push(`[${more} more matches. Call again with offset ${offset + result.matches.length}, or narrow it with path.]`);
  if (partial) out.push(partial.trim());
  return out.join('\n');
}
