// A small, read-mostly Git view for the Code panel. Every command runs without a shell,
// and file names that reach Git come from `git status` itself, never directly from a request.
import { cutNote } from './commands.ts';
import { commitGit, comparingGit, readGit, type Comparing } from './git-command.ts';
import { allowedPath, verifyRoot } from './paths.ts';
import type { ChangedFile, GitStatus } from '../page-data.ts';
import { isPrivateFile, privateGlobs } from '../safety.ts';
import { errorCode, errorMessage, isInteger, isTextList } from '../values.ts';

// The most changed files shown and committed at once.
const maxChanged = 2000;
// Milliseconds. The first look at a repository with tens of thousands of files can take most of a minute on a slow disk.
const gitPatience = 60000;

// Parses `git status --porcelain=v1 -z --branch`. Entries are "XY path"; a rename or copy is followed by its original path.
export function parseStatus(output: string, cut = false) {
  const tokens = output.split('\0');
  // Every entry ends with a zero byte. What follows the last one is nothing, or half a path when the output was cut.
  tokens.pop();
  let branch = '', tracking = '';
  if (tokens[0]?.startsWith('## ')) {
    const head = tokens[0].slice(3); tokens.shift();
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
    if (/[RC]/.test(code)) { entry.original = tokens[++index] || ''; }
    files.push(entry);
  }
  return { branch, tracking, files: files.slice(0, maxChanged), truncated: cut || files.length > maxChanged };
}

// Everything Git said, for a message about something that did not work.
const answer = ({ output, errors }: { output: string; errors: string }) => `${errors.trim()}\n${output.trim()}`.trim();

const gitProblem = (error: unknown) => errorCode(error) === 'ENOENT' ? 'Git is not available on this computer.' : errorMessage(error);
// The settings of a submodule are not those of this repository, so Git only looks at which commit it is on.
const noSubmodules = '--ignore-submodules=dirty';
async function statusWith({ git, skipped }: Comparing): Promise<GitStatus> {
  const result = await git(['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all', noSubmodules], { timeout: gitPatience, maxBytes: 4e6 });
  if (result.code !== 0) return { available: false, message: /not a git repository/i.test(result.errors) ? 'This project is not a Git repository.' : answer(result).slice(0, 300) || 'Git could not read this project.' };
  return { available: true, ...parseStatus(result.output, result.cut), ...(skipped.length ? { skippedFilters: skipped } : {}) };
}
export async function gitStatus(root: string): Promise<GitStatus> {
  await verifyRoot(root);
  try { return await statusWith(await comparingGit(root)); } catch (error) { return { available: false, message: gitProblem(error) }; }
}

// A comparison made by Git itself. A repository can name other programs for it, also ones of its submodules.
const diffOnly = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short', noSubmodules];

// The diff against the last commit, for one changed file or for everything. Only the user sees it.
export async function gitDiff(root: string, file?: string): Promise<string> {
  const { files, diffOf } = await gitChanges(root), entry = file === undefined ? null : files.find(item => item.path === file);
  if (entry === undefined) throw new Error('That file has no changes.');
  return diffOf(entry);
}
// All changed files, and a way to compare any of them (null: everything at once) without asking Git about the whole project every time.
export async function gitChanges(root: string): Promise<{ files: ChangedFile[]; diffOf: (entry: ChangedFile | null) => Promise<string> }> {
  const comparing = await comparingGit(root).catch((error: unknown) => { throw new Error(gitProblem(error)); }), status = await statusWith(comparing);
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
const refPattern = /^[A-Za-z0-9_][A-Za-z0-9._\/@~^{}-]{0,199}$/;
export const reviewPageSize = 60000;
export interface GitReviewInput { view?: unknown; base?: unknown; head?: unknown; path?: unknown; offset?: unknown; staged?: unknown }
export async function gitReview(root: string, input: GitReviewInput = {}): Promise<string> {
  await verifyRoot(root);
  const view = input.view === 'stat' || input.view === 'log' ? input.view : 'diff';
  const ref = (value: unknown, name: string) => {
    if (value === undefined || value === null || value === '') return '';
    if (typeof value !== 'string' || !refPattern.test(value) || value.includes('..')) throw new Error(`Invalid ${name}. Use a branch, tag, or commit name such as origin/main, pr-123, or a commit hash.`);
    return value;
  };
  const base = ref(input.base, 'base'), head = ref(input.head, 'head');
  if (head && !base) throw new Error('head needs a base to compare with, for example base "origin/main" and head "pr-123".');
  if (input.path !== undefined && (typeof input.path !== 'string' || !allowedPath(input.path))) throw new Error('This path is outside the workspace or is excluded from model access.');
  const offset = isInteger(input.offset) && input.offset > 0 ? input.offset : 0;
  let args: string[], title: string;
  if (view === 'log') {
    args = ['log', '--no-color', '--no-decorate', '--oneline', '-n', '100', ...(base ? [`${base}..${head || 'HEAD'}`] : [])];
    title = base ? `commits in ${base}..${head || 'HEAD'}` : 'recent commits';
  } else {
    const target = base ? [`${base}...${head || 'HEAD'}`] : input.staged === true ? ['--cached'] : ['HEAD'];
    title = base ? `${base}...${head || 'HEAD'}` : input.staged === true ? 'staged changes' : 'uncommitted changes (against HEAD)';
    const spec = ['--', input.path ? `:(literal)${input.path}` : '.', ...privateGlobs.map(glob => `:(exclude,glob,icase)${glob}`)];
    args = [...diffOnly, ...(view === 'stat' ? ['--stat=160'] : []), ...target, ...spec];
  }
  let result;
  try { result = view === 'log' ? await readGit(args, root) : await (await comparingGit(root)).git(args); }
  catch (error) { throw new Error(gitProblem(error)); }
  if (result.code !== 0) throw new Error(answer(result).slice(0, 500) || 'git failed.');
  const text = result.cut ? `${result.output}${cutNote}` : result.output;
  if (!text.trim()) return `[git ${view} · ${title}] No differences.`;
  if (view === 'log') return `[git ${view} · ${title}]\n${text.slice(0, reviewPageSize)}`;
  if (offset >= text.length) throw new Error(`offset ${offset} is beyond the end of the output (${text.length} characters).`);
  const end = Math.min(text.length, offset + reviewPageSize);
  const more = end < text.length ? `\n[Showing characters ${offset}-${end} of ${text.length}. Call git_diff again with offset=${end} to continue, or use path to look at one file.]` : '';
  return `[git ${view} · ${title} · characters ${offset}-${end} of ${text.length}]\n${text.slice(offset, end)}${more}`;
}

// Commits exactly the chosen files. Secret-looking files are refused, and anything not in the current status list is ignored.
export async function gitCommit(root: string, message: unknown, paths: unknown): Promise<string> {
  if (typeof message !== 'string' || !message.trim() || message.length > 4000) throw new Error('Write a commit message of 1–4,000 characters.');
  if (!Array.isArray(paths) || !paths.length || paths.length > maxChanged || !isTextList(paths)) throw new Error('Choose at least one file to commit.');
  const status = await gitStatus(root);
  if (!status.available) throw new Error(status.message);
  const known = new Map(status.files.map(file => [file.path, file]));
  const add = new Set<string>(), commit = new Set<string>();
  for (const file of paths) {
    const entry = known.get(file);
    if (!entry) throw new Error(`${file} has no changes to commit.`);
    if (entry.sensitive || (entry.original && isPrivateFile(entry.original))) throw new Error(`${file} looks like a secret or credential file, so it is not committed from here.`);
    add.add(entry.path); commit.add(entry.path);
    if (entry.original) commit.add(entry.original);
  }
  // Git reads the names from its input, because Windows allows only 32,767 characters in a command.
  const names = ['--pathspec-from-file=-', '--pathspec-file-nul'], spec = (list: Set<string>) => [...list].map(item => `:(literal)${item}`).join('\0');
  const staged = await commitGit(['add', '-A', ...names], root, { timeout: gitPatience, maxBytes: 20000, input: spec(add) });
  if (staged.code !== 0) throw new Error(answer(staged) || 'git add failed.');
  // The project's own hooks run here, and they may test everything first.
  const done = await commitGit(['commit', '-m', message.trim(), ...names], root, { timeout: 600000, maxBytes: 20000, input: spec(commit) });
  if (done.code !== 0) throw new Error(answer(done) || 'git commit failed.');
  return done.output.trim();
}
