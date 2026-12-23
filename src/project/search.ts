// Searching the text of a project's files.
import { readGit } from './git-command.ts';
import { listFiles, realFolders } from './file-list.ts';
import { allowedPath, excludeSpecs, verifyRoot } from './paths.ts';
import { errorMessage, isInteger } from '../values.ts';
import type { Workspace } from './workspace.ts';

const maxSearchBytes = 2e6; // Larger files are not searched without Git.
const maxScanned = 60e6; // Characters read without Git before the search stops, about 1.5 million lines.
const clipLine = (line: string) => line.slice(0, 400);

export interface SearchMatch { path: string; line: number; text: string; before: string[]; after: string[] }
export interface SearchResult {
  matches: SearchMatch[]; files?: { path: string; count: number }[]; filesSearched?: number; total?: number;
  truncated: boolean; listCapped: boolean; skippedLarge: string[]; offset: number;
}
export interface SearchOptions { path?: unknown; context?: unknown; mode?: unknown; offset?: unknown; regex?: unknown }

// Finds a text (or, with Git, a regular expression) in the files of the project. Upper and lower case do not matter.
export async function searchFiles(workspace: Workspace, query: unknown, options: SearchOptions = {}): Promise<SearchResult> {
  if (typeof query !== 'string' || !query || query.length > 500) throw new Error('Search requires 1–500 characters.');
  const filter = typeof options.path === 'string' ? options.path.toLowerCase().replace(/\\/g, '/').slice(0, 200) : '';
  const context = isInteger(options.context) ? Math.min(3, Math.max(0, options.context)) : 0;
  const needle = query.toLowerCase();
  // mode "files" reports only which files match and how often: one line per file instead of one per match.
  const filesOnly = options.mode === 'files';
  const offset = isInteger(options.offset) && options.offset > 0 ? options.offset : 0;
  const grepped = await gitGrep(workspace, query, { filter, context, filesOnly, regex: options.regex === true, offset }).catch((error: unknown) => { if (/^Invalid search pattern/.test(errorMessage(error))) throw error; return null; });
  if (grepped) return grepped;
  if (options.regex) throw new Error('Regular expressions in search_files need Git to be installed.');
  const matches: SearchMatch[] = [], counts: { path: string; count: number }[] = [];
  let scanned = 0, filesSearched = 0, seen = 0;
  const skippedLarge: string[] = [];
  const { files, capped } = await listFiles(workspace);
  for (const filename of files) {
    if (scanned >= maxScanned || matches.length >= 60) break;
    if (filter && !filename.toLowerCase().includes(filter)) continue;
    let text: string;
    // The list already follows the Git ignore rules, so a per-file `git check-ignore` process would only add delay.
    try { text = await workspace.read(filename, false, maxSearchBytes); } catch (error) { if (/MB\./.test(errorMessage(error))) skippedLarge.push(filename); continue; }
    filesSearched++; scanned += text.length;
    if (filesOnly) {
      const count = text.toLowerCase().split(needle).length - 1;
      if (count) counts.push({ path: filename, count });
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length && matches.length < 60; index++) {
      if (!lines[index].toLowerCase().includes(needle) || seen++ < offset) continue;
      matches.push({ path: filename, line: index + 1, text: clipLine(lines[index]),
        before: lines.slice(Math.max(0, index - context), index).map(clipLine), after: lines.slice(index + 1, index + 1 + context).map(clipLine) });
    }
  }
  if (filesOnly) return { matches: [], files: counts, filesSearched, truncated: scanned >= maxScanned, listCapped: capped, skippedLarge, offset };
  return { matches, filesSearched, truncated: scanned >= maxScanned || matches.length >= 60, listCapped: capped, skippedLarge, offset };
}

// Searches with git grep: fast on tens of thousands of files, covers files that .gitignore hides (docs, tools), and supports regular
// expressions. Returns null when Git cannot be run, so searchFiles falls back to scanning the files itself.
async function gitGrep(workspace: Workspace, query: string, { filter, context, filesOnly, regex, offset }: { filter: string; context: number; filesOnly: boolean; regex: boolean; offset: number }): Promise<SearchResult | null> {
  await verifyRoot(workspace.root);
  // Perl patterns, because \w, \b and \d in the other kinds mean something else on every system. (*ANYCRLF) lets $ match before a Windows line end.
  const base = ['grep', '-I', '-i', '-z', regex ? '-P' : '-F', filesOnly ? '-c' : '-n', '--no-exclude-standard'];
  const run = (mode: string) => readGit([...base, mode, '-e', regex ? `(*ANYCRLF)${query}` : query, '--', '.', ...excludeSpecs], workspace.root, { maxBytes: 8e6 });
  let result = await run('--untracked');
  if (result.code === 128 && /not a git repository/i.test(result.errors)) result = await run('--no-index');
  const nothingFound = result.code === 1 && !result.errors.trim();
  if (result.code !== 0 && !nothingFound) {
    if (regex && /match limit exceeded/.test(result.errors)) throw new Error('Invalid search pattern: it takes too long to match. Use a simpler one.');
    // Git repeats the pattern before the reason: "fatal: -e option, '(a': missing closing parenthesis".
    const reason = regex && /^fatal: (?:-e option|command line), .*': (.+)$/m.exec(result.errors)?.[1];
    if (reason) throw new Error(`Invalid search pattern: ${reason.slice(0, 200)}.`);
    return null;
  }
  const inRealFolder = realFolders(workspace.root);
  const matches: SearchMatch[] = [], counts: { path: string; count: number }[] = [];
  for (const line of result.output.split('\n')) {
    const parts = line.split('\0');
    const file = parts[0];
    if (!file || !allowedPath(file) || (filter && !file.toLowerCase().includes(filter))) continue;
    if (filesOnly ? !(parts.length === 2 && /^\d+$/.test(parts[1])) : !(parts.length >= 3 && /^\d+$/.test(parts[1]))) continue;
    // A junction inside the project could lead out of it; git may walk through it.
    if (!(await inRealFolder(file))) continue;
    if (filesOnly) counts.push({ path: file, count: Number(parts[1]) });
    else matches.push({ path: file, line: Number(parts[1]), text: clipLine(parts.slice(2).join('\0').replace(/\r$/, '')), before: [], after: [] });
  }
  if (filesOnly) return { matches: [], files: counts, truncated: result.cut, listCapped: false, skippedLarge: [], offset };
  const page = matches.slice(offset, offset + 60);
  if (context) {
    const texts = new Map<string, string[] | null>();
    for (const match of page) {
      if (!texts.has(match.path)) texts.set(match.path, await workspace.read(match.path, false, maxSearchBytes).then(text => text.split(/\r?\n/), () => null));
      const lines = texts.get(match.path);
      if (!lines) continue;
      match.before = lines.slice(Math.max(0, match.line - 1 - context), match.line - 1).map(clipLine);
      match.after = lines.slice(match.line, match.line + context).map(clipLine);
    }
  }
  return { matches: page, total: matches.length, truncated: result.cut, listCapped: false, skippedLarge: [], offset };
}
