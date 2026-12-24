// A small, read-mostly Git view for the Code panel. Every command runs without a shell,
// and file names that reach Git come from `git status` itself, never directly from a request.
import { cutNote } from './commands.ts';
import { commitGit, comparingGit, readGit, type Comparing } from './git-command.ts';
import { allowedPath, verifyRoot } from './paths.ts';
import type { ChangedFile, GitStatus } from '../page-data.ts';
import { isPrivateFile, privateGlobs } from '../safety.ts';
import { errorCode, errorMessage, isInteger, isText, isTextList } from '../values.ts';

// The most changed files shown and committed at once.
const maxChanged = 2000;
// Milliseconds. The first look at a repository with tens of thousands of files can take most of a minute on a slow disk.
const gitPatience = 60000;

// Parses `git status --porcelain=v1 -z --branch`. Entries are "XY path". A rename or copy is followed by its original path.
export function parseStatus(output: string, cut = false) {
  const tokens = output.split('\0');
  // Every entry ends with a zero byte. What follows the last one is nothing, or half a path when the output was cut.
  tokens.pop();
  let branch = '';
  let tracking = '';
  if (tokens[0]?.startsWith('## ')) {
    const head = tokens[0].slice(3);
    tokens.shift();
    const split = head.indexOf('...');
    branch = split >= 0 ? head.slice(0, split) : head;
    tracking = split >= 0 ? head.slice(split + 3) : '';
  }
  const files: ChangedFile[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.length < 4 || token[2] !== ' ') continue;
    const code = token.slice(0, 2);
    const entry: ChangedFile = { status: code, path: token.slice(3), sensitive: isPrivateFile(token.slice(3)) };
    if (/[RC]/.test(code)) {
      entry.original = tokens[++index] || '';
    }
    files.push(entry);
  }
  return { branch, tracking, files: files.slice(0, maxChanged), truncated: cut || files.length > maxChanged };
}

// Everything Git said, for a message about something that did not work.
const answer = ({ output, errors }: { output: string; errors: string }) => `${errors.trim()}\n${output.trim()}`.trim();

const gitProblem = (error: unknown) => (errorCode(error) === 'ENOENT' ? 'Git is not available on this computer.' : errorMessage(error));
// The settings of a submodule are not those of this repository, so Git only looks at which commit it is on.
const noSubmodules = '--ignore-submodules=dirty';
async function statusWith({ git, skipped }: Comparing): Promise<GitStatus> {
  const result = await git(['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all', noSubmodules], {
    timeout: gitPatience,
    maxBytes: 4e6
  });
  if (result.code !== 0) {
    return {
      available: false,
      message: /not a git repository/i.test(result.errors)
        ? 'This project is not a Git repository.'
        : answer(result).slice(0, 300) || 'Git could not read this project.'
    };
  }
  return { available: true, ...parseStatus(result.output, result.cut), ...(skipped.length ? { skippedFilters: skipped } : {}) };
}
export async function gitStatus(root: string): Promise<GitStatus> {
  await verifyRoot(root);
  try {
    return await statusWith(await comparingGit(root));
  } catch (error) {
    return { available: false, message: gitProblem(error) };
  }
}

// A comparison made by Git itself. A repository can name other programs for it, also ones of its submodules.
const diffOnly = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short', noSubmodules];

// The diff against the last commit, for one changed file or for everything. Only the user sees it.
export async function gitDiff(root: string, file?: string): Promise<string> {
  const { files, diffOf } = await gitChanges(root);
  const entry = file === undefined ? null : files.find(item => item.path === file);
  if (entry === undefined) throw new Error('That file has no changes.');
  return diffOf(entry);
}
// All changed files, and a way to compare any of them (null: everything at once) without asking Git about the whole project every time.
export async function gitChanges(root: string): Promise<{ files: ChangedFile[]; diffOf: (entry: ChangedFile | null) => Promise<string> }> {
  const comparing = await comparingGit(root).catch((error: unknown) => {
    throw new Error(gitProblem(error));
  });
  const status = await statusWith(comparing);
  if (!status.available) throw new Error(status.message);
  return { files: status.files, diffOf: entry => diffWith(comparing, entry) };
}
async function diffWith({ git }: Comparing, entry: ChangedFile | null): Promise<string> {
  if (entry?.status === '??') throw new Error('This file is new and not tracked yet. Open it from the Files tab to see its content.');
  const tail = entry ? ['--', `:(literal)${entry.path}`] : [];
  let result = await git([...diffOnly, 'HEAD', ...tail], { timeout: gitPatience, maxBytes: 300000 });
  // A repository without a first commit has no HEAD to compare with.
  if (result.code !== 0) result = await git([...diffOnly, ...tail], { timeout: gitPatience, maxBytes: 300000 });
  if (result.code !== 0) throw new Error(answer(result).slice(0, 500) || 'Git could not show this change.');
  return result.cut ? `${result.output}${cutNote}` : result.output;
}

// Read-only Git view for the model: a diff, a summary (--stat), or a commit list, between refs, for staged changes, or for the working tree.
// This is how a branch or a fetched pull request is reviewed without reading every file. Files that look like secrets are left out of the diff.
const refPattern = /^\w[\w./@~^{}-]{0,199}$/;
const reviewPageSize = 60000;
interface GitReviewInput {
  view?: unknown;
  base?: unknown;
  head?: unknown;
  path?: unknown;
  contains?: unknown;
  start_line?: unknown;
  end_line?: unknown;
  offset?: unknown;
  staged?: unknown;
}
function refOf(value: unknown, name: string): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || !refPattern.test(value) || value.includes('..')) {
    throw new Error(`Invalid ${name}. Use a branch, tag, or commit name such as origin/main, pr-123, or a commit hash.`);
  }
  return value;
}
function pathOf(value: unknown): string {
  if (value === undefined) return '';
  if (!allowedPath(value)) throw new Error('This path is outside the workspace or is excluded from model access.');
  return value;
}
// What a review compares: the arguments for Git, and the words that say it.
function reviewRange(input: GitReviewInput): { log: string[]; diff: string[]; title: string } {
  const base = refOf(input.base, 'base');
  const given = refOf(input.head, 'head');
  const head = given || 'HEAD';
  if (given && !base) throw new Error('head needs a base to compare with, for example base "origin/main" and head "pr-123".');
  if (base) return { log: [`${base}..${head}`], diff: [`${base}...${head}`], title: `${base}...${head}` };
  return input.staged === true
    ? { log: [], diff: ['--cached'], title: 'staged changes' }
    : { log: [], diff: ['HEAD'], title: 'uncommitted changes (against HEAD)' };
}
async function reviewOutput(run: () => ReturnType<typeof readGit>): Promise<string> {
  const result = await run().catch((error: unknown) => {
    throw new Error(gitProblem(error));
  });
  if (result.code !== 0) throw new Error(answer(result).slice(0, 500) || 'git failed.');
  return result.cut ? `${result.output}${cutNote}` : result.output;
}
export async function gitReview(root: string, input: GitReviewInput = {}): Promise<string> {
  await verifyRoot(root);
  const { log, diff, title } = reviewRange(input);
  const path = pathOf(input.path);
  if (input.view === 'log') return commitList(root, log, path, input.contains);
  if (input.view === 'lines') return lineHistory(root, path, input);
  const stat = input.view === 'stat';
  const label = `git ${stat ? 'stat' : 'diff'} · ${title}`;
  const spec = ['--', path ? `:(literal)${path}` : '.', ...withoutSecrets];
  const text = await reviewOutput(async () =>
    (await comparingGit(root)).git([...diffOnly, ...(stat ? ['--stat=160'] : []), ...diff, ...spec])
  );
  return text.trim() ? reviewPage(label, text, input.offset) : `[${label}] No differences.`;
}
const withoutSecrets = privateGlobs.map(glob => `:(exclude,glob,icase)${glob}`);
// Looking for a text compares files, so here too Git runs none of the programs that the project names for that.
const logOnly = ['log', '--no-color', '--no-decorate', '--no-ext-diff', '--no-textconv', '--date=short'];
async function commitList(root: string, range: string[], path: string, contains: unknown): Promise<string> {
  if (contains !== undefined && (!isText(contains) || !contains || contains.length > 500)) {
    throw new Error('contains must be a text of 1 to 500 characters.');
  }
  const about = [
    range.length ? `commits in ${range[0]}` : 'recent commits',
    ...(path ? [`that changed ${path}`] : []),
    ...(contains ? [`that added or removed "${contains}"`] : [])
  ];
  const label = `git log · ${about.join(' ')}`;
  const args = [...logOnly, '--format=%h %ad %s', '-n', '100', ...(contains ? [`-S${contains}`] : []), ...range];
  // A file is followed to the names that it had before.
  const everywhere = contains ? ['--', '.', ...withoutSecrets] : [];
  const text = await reviewOutput(() => readGit([...args, ...(path ? ['--follow', '--', `:(literal)${path}`] : everywhere)], root));
  return text.trim() ? `[${label}]\n${text.slice(0, reviewPageSize)}` : `[${label}] No commits.`;
}
// The commits that made some lines of a file what they are.
async function lineHistory(
  root: string,
  path: string,
  { start_line: start, end_line: end = start, offset }: GitReviewInput
): Promise<string> {
  if (!path) throw new Error('view "lines" needs the path of a file.');
  if (!isInteger(start) || !isInteger(end) || start < 1 || end < start) throw new Error('Give start_line and end_line, counted from 1.');
  const label = `git log · latest commits that changed lines ${start}-${end} of ${path}, as numbered in the last commit`;
  const args = [...logOnly, '--format=%n%h %ad %s', '-n', '10', `-L${start},${end}:${path}`];
  const text = await reviewOutput(() => readGit(args, root));
  return reviewPage(label, text.trimStart(), offset);
}
function reviewPage(label: string, text: string, from: unknown): string {
  const offset = isInteger(from) && from > 0 ? from : 0;
  const end = Math.min(text.length, offset + reviewPageSize);
  if (offset >= text.length) throw new Error(`offset ${offset} is beyond the end of the output (${text.length} characters).`);
  const more =
    end < text.length
      ? `\n[Showing characters ${offset}-${end} of ${text.length}. Call git_diff again with offset=${end} to continue, or use path to look at one file.]`
      : '';
  return `[${label} · characters ${offset}-${end} of ${text.length}]\n${text.slice(offset, end)}${more}`;
}

// Commits exactly the chosen files. Secret-looking files are refused, and anything not in the current status list is ignored.
export async function gitCommit(root: string, message: unknown, paths: unknown): Promise<string> {
  if (typeof message !== 'string' || !message.trim() || message.length > 4000) {
    throw new Error('Write a commit message of 1 to 4,000 characters.');
  }
  if (!Array.isArray(paths) || !paths.length || paths.length > maxChanged || !isTextList(paths)) {
    throw new Error('Choose at least one file to commit.');
  }
  const status = await gitStatus(root);
  if (!status.available) throw new Error(status.message);
  const known = new Map(status.files.map(file => [file.path, file]));
  const chosen = paths.map(file => {
    const entry = known.get(file);
    if (!entry) throw new Error(`${file} has no changes to commit.`);
    if (entry.sensitive || (entry.original && isPrivateFile(entry.original))) {
      throw new Error(`${file} looks like a secret or credential file, so it is not committed from here.`);
    }
    return entry;
  });
  // A renamed file is added under its new name. The commit names the old one as well, or it would stay.
  const add = new Set(chosen.map(entry => entry.path));
  const commit = new Set(chosen.flatMap(entry => (entry.original ? [entry.path, entry.original] : [entry.path])));
  // Git reads the names from its input, because Windows allows only 32,767 characters in a command.
  const names = ['--pathspec-from-file=-', '--pathspec-file-nul'];
  const spec = (list: Set<string>) => [...list].map(item => `:(literal)${item}`).join('\0');
  const staged = await commitGit(['add', '-A', ...names], root, { timeout: gitPatience, maxBytes: 20000, input: spec(add) });
  if (staged.code !== 0) throw new Error(answer(staged) || 'git add failed.');
  // The project's own hooks run here, and they may test everything first.
  const done = await commitGit(['commit', '-m', message.trim(), ...names], root, { timeout: 600000, maxBytes: 20000, input: spec(commit) });
  if (done.code !== 0) throw new Error(answer(done) || 'git commit failed.');
  return done.output.trim();
}
