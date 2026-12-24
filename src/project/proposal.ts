// Changing files: first a proposal, then, once it is approved, the change itself.
import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { replaceFile } from './disk.ts';
import { exists } from './paths.ts';
import { errorCode, errorMessage } from '../values.ts';
import type { FilePayload } from '../types.ts';
import { maxTextFile, textFileSize, type Workspace } from './workspace.ts';

interface TextEdit {
  old_text?: unknown;
  new_text?: unknown;
}
interface FileInput extends TextEdit {
  path?: unknown;
  new_path?: unknown;
  content?: unknown;
  edits?: unknown;
}

// What a tool call would change, without changing anything yet. The person sees it and decides.
export async function proposeChange(workspace: Workspace, name: string, input: FileInput): Promise<FilePayload> {
  if (typeof input.path !== 'string') throw new Error('A file path is required.');
  const here = { repo: workspace.root, path: input.path };
  if (name === 'create_directory') {
    if (await exists(await workspace.resolve(input.path, true))) throw new Error('This path exists already.');
    return { ...here, directory: 'create', before: null, after: null };
  }
  await workspace.resolve(input.path, true);
  const before = await readOrNull(workspace, input.path);
  if (name === 'create_file') {
    if (before !== null) throw new Error('The file already exists. Use edit_file.');
    return { ...here, before, after: checkedText(input.content) };
  }
  if (before === null) throw new Error(name === 'edit_file' ? 'The file does not exist. Use create_file.' : 'The file does not exist.');
  switch (name) {
    case 'delete_file':
      return { ...here, before, after: null };
    // A copy is proposed like a new file with the same text, so approving, undoing, and the stale-file checks work the same way.
    case 'copy_file':
      return { repo: workspace.root, path: await freePath(workspace, input.new_path), copyOf: input.path, before: null, after: before };
    // The content does not change, so before and after are the same text, and renameTo marks the move.
    case 'rename_file':
      return { ...here, renameTo: await freePath(workspace, input.new_path), before, after: before };
    case 'edit_file': {
      const after = checkedText(applyEdits(before, input, input.path));
      if (before === after) throw new Error('The proposed edit does not change the file.');
      return { ...here, before, after };
    }
    default:
      throw new Error(`${name} does not change a file.`);
  }
}
async function freePath(workspace: Workspace, target: unknown): Promise<string> {
  if (typeof target !== 'string') throw new Error('A new_path is required.');
  if (await exists(await workspace.resolve(target, true))) throw new Error('The target already exists. Choose another new_path.');
  return target;
}
function checkedText(text: unknown): string {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxTextFile || text.includes('\0')) {
    throw new Error(`The proposed text must be at most ${textFileSize}.`);
  }
  return text;
}
function applyEdits(before: string, { edits, old_text, new_text }: FileInput, file: string): string {
  const many = Array.isArray(edits);
  const list: (TextEdit | null)[] = many ? edits : [{ old_text, new_text }];
  if (!list.length || list.length > 50) throw new Error('Provide between 1 and 50 edits.');
  if (many && (old_text !== undefined || new_text !== undefined)) throw new Error('Use either old_text and new_text, or edits, not both.');
  return list.reduce((text, edit, index) => {
    if (!edit || typeof edit.old_text !== 'string' || !edit.old_text || typeof edit.new_text !== 'string') {
      throw new Error('Provide non-empty old_text and a new_text string.');
    }
    // Each edit is matched against the text left by the previous ones, so a failure says which edit it was.
    try {
      return replaceOnce(text, edit.old_text, edit.new_text, file);
    } catch (error) {
      throw new Error(many ? `Edit ${index + 1} of ${list.length}: ${errorMessage(error)}` : errorMessage(error));
    }
  }, before);
}
// How many of the first (at most `most`) positions are the same, asked for whole blocks first. Letter by letter, a conversation with hundreds
// of changes to large files took a second longer to open.
function sameFor(most: number, same: (from: number, to: number) => boolean): number {
  let count = 0;
  for (const block of [65536, 4096, 256, 16, 1]) while (count + block <= most && same(count, count + block)) count += block;
  return count;
}
function countLines(text: string): number {
  let count = text && !text.endsWith('\n') ? 1 : 0;
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) count++;
  return count;
}
// The part of a large file where two versions differ, in whole lines and with three more on each side, or null for a file of ordinary size.
export function aroundChange(before: string, after: string, large = 100000): Pick<FilePayload, 'before' | 'after' | 'left'> | null {
  const shortest = Math.min(before.length, after.length);
  if (before.length + after.length < large) return null;
  let start = sameFor(shortest, (from, to) => before.slice(from, to) === after.slice(from, to));
  const end = sameFor(
    shortest - start,
    (from, to) => before.slice(before.length - to, before.length - from) === after.slice(after.length - to, after.length - from)
  );
  let stop = before.length - end;
  for (let line = 0; line <= 3; line++) {
    start = start < 2 ? 0 : before.lastIndexOf('\n', start - 2) + 1;
    const next = before.indexOf('\n', stop);
    stop = next < 0 ? before.length : next + 1;
  }
  return {
    before: before.slice(start, stop),
    after: after.slice(start, after.length - (before.length - stop)),
    left: { start: countLines(before.slice(0, start)), end: countLines(before.slice(stop)) }
  };
}
// The text of a file, or null when there is no such file. Anything else (a binary, a folder) is still an error.
async function readOrNull(workspace: Workspace, relative: unknown): Promise<string | null> {
  try {
    return await workspace.read(relative);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}
// Moves a text file without touching its bytes: copy without overwriting, then remove the original.
async function moveFile(workspace: Workspace, proposal: FilePayload): Promise<string> {
  const from = await workspace.resolve(proposal.path);
  const to = await workspace.resolve(proposal.renameTo, true);
  if ((await workspace.read(proposal.path)) !== proposal.before) {
    throw new Error('The file changed since this proposal. Ask the model to read it again.');
  }
  if (await exists(to)) throw new Error('The target already exists.');
  await fs.mkdir(path.dirname(to), { recursive: true });
  await workspace.resolve(proposal.renameTo, true);
  await fs.copyFile(from, to, constants.COPYFILE_EXCL);
  // A vanished or unreadable original counts as changed.
  const latest = await workspace.read(proposal.path).catch(() => null);
  if (latest !== proposal.before) {
    await fs.unlink(to).catch(() => {});
    throw new Error('The file changed while applying the proposal.');
  }
  await fs.unlink(from);
  return `Moved ${workspace.prefix}${proposal.path} to ${workspace.prefix}${proposal.renameTo}`;
}
// Creates an empty folder, or removes one that a change created while it is still empty (that is how it is undone).
async function changeFolder(workspace: Workspace, proposal: FilePayload): Promise<string> {
  const target = await workspace.resolve(proposal.path, true);
  if (proposal.directory === 'create') {
    if (await exists(target)) throw new Error('The path changed since this proposal: it exists already.');
    await fs.mkdir(target, { recursive: true });
    await workspace.resolve(proposal.path, true);
    return `Created folder ${workspace.prefix}${proposal.path}`;
  }
  try {
    await fs.rmdir(target);
  } catch (error) {
    throw new Error(
      ['ENOTEMPTY', 'EEXIST', 'EPERM'].includes(errorCode(error) ?? '')
        ? 'The folder changed since it was created: it is not empty any more.'
        : `The folder could not be removed (${errorCode(error) || errorMessage(error)}).`
    );
  }
  return `Removed folder ${workspace.prefix}${proposal.path}`;
}
// Carries out a change the person agreed to. It is refused when the file is no longer the one they saw.
export async function applyChange(workspace: Workspace, proposal: FilePayload): Promise<string> {
  if (proposal.directory) return changeFolder(workspace, proposal);
  if (proposal.renameTo) return moveFile(workspace, proposal);
  const filename = await workspace.resolve(proposal.path, true);
  const current = await readOrNull(workspace, proposal.path);
  if (current !== proposal.before) throw new Error('The file changed since this proposal. Ask the model to read it again.');
  if (proposal.after === null) {
    if (current === null) throw new Error('The file does not exist.');
    if ((await readOrNull(workspace, proposal.path)) !== proposal.before) throw new Error('The file changed while applying the proposal.');
    await fs.unlink(filename);
    return `Deleted ${workspace.prefix}${proposal.path}`;
  }
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await workspace.resolve(proposal.path, true);
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    const mode = current === null ? 0o600 : (await fs.stat(filename)).mode;
    await fs.writeFile(temporary, proposal.after, { flag: 'wx', mode });
    // Recheck immediately before replacing to avoid clobbering an editor save.
    const unchanged = async () => {
      if ((await readOrNull(workspace, proposal.path)) !== proposal.before)
        throw new Error('The file changed while applying the proposal.');
    };
    if (proposal.before === null) {
      await unchanged();
      await fs.copyFile(temporary, filename, constants.COPYFILE_EXCL);
    } else await replaceFile(temporary, filename, unchanged);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
  return `Saved ${workspace.prefix}${proposal.path}`;
}

// Matches old_text exactly once. A file that uses CRLF throughout is matched with LF text (models rarely write \r)
// and written back with CRLF, so it keeps one consistent line-ending style.
export function replaceOnce(before: string, oldText: string, newText: string, name = 'the file'): string {
  const crlf = before.includes('\r\n') && !/(^|[^\r])\n/.test(before);
  const normalize = (text: string) => (crlf ? text.replaceAll('\r\n', '\n') : text);
  const source = normalize(before);
  const find = normalize(oldText);
  const replacement = normalize(newText);
  const positions: number[] = [];
  // Places that overlap count too: "aa" fits "aaa" in two ways, and only one of them is meant.
  for (let at = source.indexOf(find); at >= 0 && positions.length < 6; at = source.indexOf(find, at + 1)) positions.push(at);
  if (!positions.length) {
    throw new Error(
      `old_text was not found in ${name}. It must match exactly once, character for character, including indentation. Read the file again and copy the text; do not include the line numbers shown by read_file.`
    );
  }
  if (positions.length > 1) {
    throw new Error(
      `old_text matches more than one place in ${name} (lines ${positions
        .slice(0, 5)
        .map(at => source.slice(0, at).split('\n').length)
        .join(', ')}). It must match exactly once. Include more surrounding context.`
    );
  }
  const result = source.slice(0, positions[0]) + replacement + source.slice(positions[0] + find.length);
  return crlf ? result.replaceAll('\n', '\r\n') : result;
}
