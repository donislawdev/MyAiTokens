// Git as the app itself uses it.
//
// The settings of a repository, in .git/config, can name programs that Git runs while it only looks at the files. A project from a ZIP file
// or another computer brings those settings along, and nobody has decided to run anything just by opening it. So where the app reads, Git runs
// no program that the project names. A commit is different: the person asks for it, and the project's own hooks and filters belong to it.
import path from 'node:path';
import { capture, cutNote } from './commands.ts';
import { verifyRoot } from './paths.ts';
import { isInside } from '../safety.ts';

interface GitAnswer {
  code: number | null;
  output: string;
  cut: boolean;
  errors: string;
}
interface GitOptions {
  timeout?: number;
  maxBytes?: number;
  input?: string;
}

// The app reads a few of Git's messages, and without a UTF-8 locale Git does not know that "Ż" and "ż" are one letter.
const language = { LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' };
// `output` is only what Git answered, without its warnings, where one could end up in the middle of a list of files. `cut` says whether
// there was more of it.
async function run(
  args: string[],
  root: string,
  { timeout = 60000, maxBytes = 2e6, input }: GitOptions,
  env: Record<string, string>
): Promise<GitAnswer> {
  const { code, output, cut, errors } = await capture('git', args, root, {
    timeout,
    maxBytes,
    errorsApart: true,
    env: { ...language, ...env },
    input
  });
  return { code, output: cut ? output.slice(0, -cutNote.length) : output, cut, errors };
}

const settings = (values: Record<string, string>) => Object.entries(values).flatMap(([name, value]) => ['-c', `${name}=${value}`]);
// A folder that cannot exist, because this file is in its place. Git LFS makes the folder that is set here and writes its hooks there, even
// when Git only compares files.
const noHooks = path
  .join(import.meta.filename, 'hooks')
  .split(path.sep)
  .join('/');
const calm = settings({
  'core.fsmonitor': 'false',
  'core.hooksPath': noHooks,
  'log.showSignature': 'false',
  'submodule.recurse': 'false',
  'protocol.allow': 'never'
});
// Looking also changes nothing in the repository, and does not fetch what a partial clone has left out.
const quietly = { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' };

// For what Git reads from its own records or from the files as they are: lists, searches, and the history.
export const readGit = (args: string[], root: string, options: GitOptions = {}): Promise<GitAnswer> =>
  run([...calm, ...args], root, options, quietly);
// With the project's own hooks and filters. Only for what the person asked for by pressing a button that says so.
export const commitGit = (args: string[], root: string, options: GitOptions = {}): Promise<GitAnswer> => run(args, root, options, {});

// Filters change the text of a file on its way into the repository, so Git runs them to see whether a file has changed.
const looked = String.raw`^(filter\..+\.(clean|smudge|process|required)|lfs\.extension\..+|core\.worktree)$`;
// Git LFS with the settings that it writes by itself.
const lfs: Record<string, string> = {
  clean: 'git-lfs clean -- %f',
  smudge: 'git-lfs smudge -- %f',
  process: 'git-lfs filter-process',
  required: 'true'
};
export interface Entry {
  scope: string;
  key: string;
  value: string;
}
// `git config --show-scope --null`: the scope, a zero byte, the name, a line break, the value, a zero byte. A name without a value means yes.
export function parseSettings(output: string): Entry[] {
  const parts = output.split('\0');
  const entries: Entry[] = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const line = parts[index + 1];
    const end = line.indexOf('\n');
    entries.push({ scope: parts[index], key: end < 0 ? line : line.slice(0, end), value: end < 0 ? 'true' : line.slice(end + 1) });
  }
  return entries;
}
// What replaces the filters that the project brought along. The person's own ones, from the settings of the account or the computer, stay.
export function ownFilters(entries: Entry[]): { replaced: Record<string, string>; names: string[] } {
  const isOwn = ({ scope }: Entry) => scope === 'global' || scope === 'system';
  const nameOf = (key: string) => key.slice(key.indexOf('.') + 1, key.lastIndexOf('.'));
  const partOf = (key: string) => key.slice(key.lastIndexOf('.') + 1);
  const filters = entries.filter(({ key }) => key.startsWith('filter.'));
  const foreign = new Set(
    filters
      .filter(entry => !isOwn(entry) && !(nameOf(entry.key) === 'lfs' && entry.value === lfs[partOf(entry.key)]))
      .map(({ key }) => nameOf(key))
  );
  // Git LFS itself runs the programs that this setting names, whoever has installed it.
  const lfsRunsMore = entries.some(entry => entry.key.startsWith('lfs.extension.') && !isOwn(entry));
  if (lfsRunsMore) foreign.add('lfs');
  const replaced: Record<string, string> = {};
  for (const name of foreign) {
    const own = (part: string) =>
      name === 'lfs' && lfsRunsMore ? undefined : filters.findLast(entry => isOwn(entry) && entry.key === `filter.${name}.${part}`)?.value;
    // A part that nobody has set stays that way: Git takes an empty `process` for a program too, and then does not run `clean`.
    const set = ['clean', 'smudge', 'process'].filter(part => filters.some(({ key }) => key === `filter.${name}.${part}`));
    for (const part of set) replaced[`filter.${name}.${part}`] = own(part) ?? '';
    // Git gives up on a file when a filter that it requires does nothing.
    replaced[`filter.${name}.required`] = set.every(own) ? (own('required') ?? 'false') : 'false';
  }
  return { replaced, names: [...foreign].sort() };
}

// Filters such as Git LFS store what they have made of a file. On Windows, two of them that store the same file at the same moment fail, so
// comparisons in one folder that need a filter wait for each other.
const comparisons = new Map<string, Promise<unknown>>();
export async function inTurn<Result>(root: string, work: () => Promise<Result>): Promise<Result> {
  const turn = (comparisons.get(root) ?? Promise.resolve()).then(work, work);
  comparisons.set(root, turn);
  try {
    return await turn;
  } finally {
    if (comparisons.get(root) === turn) comparisons.delete(root);
  }
}

// Git for a comparison with the files as they are now. `skipped` names the filters of the project that do not run, because a file can then
// look changed although it is not.
export interface Comparing {
  git: (args: string[], options?: GitOptions) => Promise<GitAnswer>;
  skipped: string[];
}
export async function comparingGit(root: string): Promise<Comparing> {
  await verifyRoot(root);
  const found = await readGit(['config', '--show-scope', '--null', '--get-regexp', looked], root);
  // 1: there is no such setting. An older Git does not know the question, and without an answer nothing is safe to run.
  if ((found.code !== 0 && found.code !== 1) || found.cut) {
    throw new Error('Git on this computer is too old to look into a project safely. Install version 2.26 or newer.');
  }
  const entries = parseSettings(found.output);
  // This setting makes Git compare another folder, whose files nobody has opened.
  if (entries.some(({ key }) => key === 'core.worktree')) {
    const top = await readGit(['rev-parse', '--show-toplevel'], root);
    if (top.code !== 0 || !isInside(path.resolve(top.output.trim()), root)) {
      throw new Error(
        'The settings of this repository point to the files of another folder (core.worktree), so its changes are not shown.'
      );
    }
  }
  const { replaced, names } = ownFilters(entries);
  // An equals sign would end the name early, and Git would run the filter after all.
  if (names.some(name => name.includes('='))) {
    throw new Error('A filter in the settings of this repository has a name that cannot be switched off, so its changes are not shown.');
  }
  const own = settings(replaced);
  const hasFilters = entries.some(({ key }) => key.startsWith('filter.'));
  const git: Comparing['git'] = (args, options) => readGit([...own, ...args], root, options);
  return { git: hasFilters ? (args, options) => inTurn(root, () => git(args, options)) : git, skipped: names };
}
