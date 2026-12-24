// One text replaced by another in many files, such as a function that gets a new name. This only finds the places and says what each file
// would become. Every file is then a change of its own, which is decided, checked, saved, and undone like any other.
import type { FilePayload } from '../types.ts';
import { errorMessage, isText } from '../values.ts';
import { searchFiles } from './search.ts';
import type { Workspace } from './workspace.ts';

const maxFiles = 100;
// Every change is saved with the whole file before and after, so that it can be undone.
const maxCharacters = 20e6;

interface Replacement {
  changes: { payload: FilePayload; count: number }[];
  // Files that have the text and stay as they are, with the reason.
  left: string[];
  // Files that have it only with other upper and lower case letters.
  otherCase: string[];
}

interface ReplaceInput {
  old_text?: unknown;
  new_text?: unknown;
  whole_word?: unknown;
}

function checked({ old_text: from, new_text: to }: ReplaceInput): { from: string; to: string } {
  if (!isText(from) || !from || !isText(to)) throw new Error('Provide a non-empty old_text and a new_text string.');
  if (/[\r\n\0]/.test(from + to)) throw new Error('old_text and new_text must be one line each. Use edit_file for longer changes.');
  if (from === to) throw new Error('old_text and new_text are the same.');
  return { from, to };
}
const inWord = String.raw`[\p{L}\p{N}_$]`;
const patternOf = (from: string, whole: boolean) =>
  new RegExp(whole ? `(?<!${inWord})${RegExp.escape(from)}(?!${inWord})` : RegExp.escape(from), 'gu');

export async function proposeReplacement(workspace: Workspace, input: ReplaceInput, where: string): Promise<Replacement> {
  const { from, to } = checked(input);
  const pattern = patternOf(from, input.whole_word === true);
  const found = await searchFiles(workspace, from, { mode: 'files', path: where });
  if (found.truncated || found.listCapped) throw new Error('Too much was found to be sure of every place. Narrow it with path.');
  const result: Replacement = { changes: [], left: found.skippedLarge.map(file => `${file} (too large)`), otherCase: [] };
  let size = 0;
  for (const { path } of found.files ?? []) {
    let before: string;
    try {
      before = await workspace.read(path);
    } catch (error) {
      result.left.push(`${path} (${errorMessage(error)})`);
      continue;
    }
    let count = 0;
    const after = before.replace(pattern, () => {
      count++;
      return to;
    });
    if (!count) {
      if (!before.includes(from)) result.otherCase.push(path);
      continue;
    }
    result.changes.push({ payload: { repo: workspace.root, path, before, after }, count });
    size += before.length + after.length;
    if (size > maxCharacters) throw new Error('These files are too large to change at once. Narrow it with path, and go folder by folder.');
  }
  if (result.changes.length > maxFiles) {
    throw new Error(
      `${result.changes.length} files would change, and at most ${maxFiles} can at once. Narrow it with path, and go folder by folder.`
    );
  }
  return result;
}
