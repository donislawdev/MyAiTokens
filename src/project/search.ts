// Searching the text of a project's files.
import { readGit } from './git-command.ts';
import { listFiles, realFolders } from './file-list.ts';
import { allowedPath, excludeSpecs, verifyRoot } from './paths.ts';
import { errorMessage, isInteger, isText } from '../values.ts';
import type { Workspace } from './workspace.ts';

const maxSearchBytes = 2e6; // Larger files are not searched without Git.
const maxScanned = 60e6; // Characters read without Git before the search stops, about 1.5 million lines.
const clipLine = (line: string) => line.slice(0, 400);

interface SearchMatch {
  path: string;
  line: number;
  text: string;
  before: string[];
  after: string[];
}
export interface SearchResult {
  matches: SearchMatch[];
  files?: { path: string; count: number }[];
  filesSearched?: number;
  total?: number;
  truncated: boolean;
  listCapped: boolean;
  skippedLarge: string[];
  offset: number;
}
interface SearchOptions {
  path?: unknown;
  context?: unknown;
  mode?: unknown;
  offset?: unknown;
  regex?: unknown;
  matchCase?: unknown;
}

// What is looked for, after the checks.
interface Search {
  query: string;
  filter: string;
  context: number;
  filesOnly: boolean;
  regex: boolean;
  matchCase: boolean;
  offset: number;
}
const pageSize = 60;
class InvalidPattern extends Error {}

// Finds a text (or, with Git, a regular expression) in the files of the project. Upper and lower case do not matter, unless matchCase is set.
export async function searchFiles(workspace: Workspace, query: unknown, options: SearchOptions = {}): Promise<SearchResult> {
  if (typeof query !== 'string' || !query || query.length > 500) throw new Error('Search requires 1 to 500 characters.');
  const search: Search = {
    query,
    regex: options.regex === true,
    matchCase: options.matchCase === true,
    filter: isText(options.path) ? options.path.toLowerCase().replaceAll('\\', '/').slice(0, 200) : '',
    context: isInteger(options.context) ? Math.min(3, Math.max(0, options.context)) : 0,
    // mode "files" reports only which files match and how often: one line per file instead of one per match.
    filesOnly: options.mode === 'files',
    offset: isInteger(options.offset) && options.offset > 0 ? options.offset : 0
  };
  const grepped = await gitGrep(workspace, search).catch((error: unknown) => {
    if (error instanceof InvalidPattern) throw error;
    return null;
  });
  if (grepped) return grepped;
  if (search.regex) throw new Error('Regular expressions in search_files need Git to be installed.');
  return search.filesOnly ? countWithoutGit(workspace, search) : findWithoutGit(workspace, search);
}

// Reads the files of a project one after another until `look` has seen enough, or too much would have to be read.
async function readAll(workspace: Workspace, { filter }: Search, look: (file: string, text: string) => boolean) {
  const { files, capped } = await listFiles(workspace);
  const skippedLarge: string[] = [];
  let scanned = 0;
  let filesSearched = 0;
  let enough = false;
  for (const file of files) {
    if (enough || scanned >= maxScanned) break;
    if (filter && !file.toLowerCase().includes(filter)) continue;
    let text: string;
    // The list already follows the Git ignore rules, so a per-file `git check-ignore` process would only add delay.
    try {
      text = await workspace.read(file, false, maxSearchBytes);
    } catch (error) {
      if (/MB\./.test(errorMessage(error))) skippedLarge.push(file);
      continue;
    }
    filesSearched++;
    scanned += text.length;
    enough = look(file, text);
  }
  return { filesSearched, listCapped: capped, skippedLarge, truncated: enough || scanned >= maxScanned };
}
const spelled = (text: string, { matchCase }: Search) => (matchCase ? text : text.toLowerCase());
async function countWithoutGit(workspace: Workspace, search: Search): Promise<SearchResult> {
  const needle = spelled(search.query, search);
  const files: { path: string; count: number }[] = [];
  const read = await readAll(workspace, search, (path, text) => {
    const count = spelled(text, search).split(needle).length - 1;
    if (count) files.push({ path, count });
    return false;
  });
  return { ...read, matches: [], files, offset: search.offset };
}
async function findWithoutGit(workspace: Workspace, search: Search): Promise<SearchResult> {
  const needle = spelled(search.query, search);
  const matches: SearchMatch[] = [];
  let seen = 0;
  const read = await readAll(workspace, search, (path, text) => {
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length && matches.length < pageSize; index++) {
      if (spelled(lines[index], search).includes(needle) && seen++ >= search.offset) {
        matches.push({ path, line: index + 1, text: clipLine(lines[index]), ...around(lines, index, search.context) });
      }
    }
    return matches.length >= pageSize;
  });
  return { ...read, matches, offset: search.offset };
}
const around = (lines: string[], index: number, count: number): Pick<SearchMatch, 'before' | 'after'> => ({
  before: lines.slice(Math.max(0, index - count), index).map(clipLine),
  after: lines.slice(index + 1, index + 1 + count).map(clipLine)
});

// Searches with git grep: fast on tens of thousands of files, covers files that .gitignore hides (docs, tools), and supports regular
// expressions. Returns null when Git cannot be run, so searchFiles falls back to scanning the files itself.
async function gitGrep(workspace: Workspace, search: Search): Promise<SearchResult | null> {
  await verifyRoot(workspace.root);
  const result = await runGrep(workspace.root, search);
  if (!result) return null;
  const { filesOnly, offset } = search;
  const rows = await grepRows(workspace.root, result.output, search);
  const found = { truncated: result.cut, listCapped: false, skippedLarge: [], offset };
  if (filesOnly) return { ...found, matches: [], files: rows.map(({ path, number }) => ({ path, count: number })) };
  const page = rows
    .slice(offset, offset + pageSize)
    .map(({ path, number, text }): SearchMatch => ({ path, line: number, text: clipLine(text), before: [], after: [] }));
  if (search.context) await addContext(workspace, page, search.context);
  return { ...found, matches: page, total: rows.length };
}
async function runGrep(root: string, { query, regex, matchCase, filesOnly }: Search): Promise<{ output: string; cut: boolean } | null> {
  // Perl patterns, because \w, \b and \d in the other kinds mean something else on every system. (*ANYCRLF) lets $ match before a Windows
  // line end.
  const base = ['grep', '-I', ...(matchCase ? [] : ['-i']), '-z', regex ? '-P' : '-F', filesOnly ? '-c' : '-n', '--no-exclude-standard'];
  const run = (mode: string) =>
    readGit([...base, mode, '-e', regex ? `(*ANYCRLF)${query}` : query, '--', '.', ...excludeSpecs], root, { maxBytes: 8e6 });
  let result = await run('--untracked');
  if (result.code === 128 && /not a git repository/i.test(result.errors)) result = await run('--no-index');
  const nothingFound = result.code === 1 && !result.errors.trim();
  if (result.code === 0 || nothingFound) return result;
  if (!regex) return null;
  if (/match limit exceeded/.test(result.errors)) {
    throw new InvalidPattern('Invalid search pattern: it takes too long to match. Use a simpler one.');
  }
  // Git repeats the pattern before the reason: "fatal: -e option, '(a': missing closing parenthesis".
  const reason = /^fatal: (?:-e option|command line), .*': (.+)$/m.exec(result.errors)?.[1];
  if (reason) throw new InvalidPattern(`Invalid search pattern: ${reason.slice(0, 200)}.`);
  return null;
}
// The output of git grep: a path, the number of a line or of the matches, and the text of the line, with zero bytes between them.
async function grepRows(
  root: string,
  output: string,
  { filter, filesOnly }: Search
): Promise<{ path: string; number: number; text: string }[]> {
  const inRealFolder = realFolders(root);
  const rows: { path: string; number: number; text: string }[] = [];
  for (const line of output.split('\n')) {
    const [path, number, ...text] = line.split('\0');
    if (!path || !/^\d+$/.test(number ?? '') || filesOnly === text.length > 0) continue;
    if (!allowedPath(path) || (filter && !path.toLowerCase().includes(filter))) continue;
    // A junction inside the project could lead out of it, and Git may walk through it.
    if (await inRealFolder(path)) rows.push({ path, number: Number(number), text: text.join('\0').replace(/\r$/, '') });
  }
  return rows;
}
async function addContext(workspace: Workspace, page: SearchMatch[], context: number) {
  const texts = new Map<string, string[] | null>();
  for (const match of page) {
    if (!texts.has(match.path)) {
      texts.set(
        match.path,
        await workspace.read(match.path, false, maxSearchBytes).then(
          text => text.split(/\r?\n/),
          () => null
        )
      );
    }
    const lines = texts.get(match.path);
    if (lines) Object.assign(match, around(lines, match.line - 1, context));
  }
}
