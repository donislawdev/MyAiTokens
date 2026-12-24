import path from 'node:path';
import { rootPath } from './paths.ts';
import { isInside } from '../safety.ts';
import { Workspace } from './workspace.ts';
import type { ExtraFolder } from '../types.ts';

// --- Other folders of a conversation ---
// Besides its project, a Code conversation can use other folders that the user added (or allowed when the model asked for them).
// Their files are addressed as @name/path, or by full path, and follow the same rules as the project: secrets, Git ignore
// rules, and symbolic links stay excluded. A folder is read only unless the user allowed changes in it.
const maxFolders = 10;
export function folderName(root: string, taken: string[] = []): string {
  const base =
    (path.basename(root) || root.replace(/[:\\/]+/g, ''))
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 40) || 'folder';
  const used = new Set(taken.map(name => name.toLowerCase()));
  let name = base;
  let number = 1;
  while (used.has(name.toLowerCase())) name = `${base}-${++number}`;
  return name;
}
// Checks a list of folders and gives each one a short name. The project itself, and folders inside it, are not added.
export async function cleanFolders(input: unknown, project: string): Promise<ExtraFolder[]> {
  if (!Array.isArray(input) || input.length > maxFolders) throw new Error(`A conversation can use at most ${maxFolders} other folders.`);
  const result: ExtraFolder[] = [];
  for (const item of input) {
    if (!item || typeof item.path !== 'string' || item.path.length > 1000) throw new Error('Each folder needs an absolute path.');
    let root: string;
    try {
      root = await rootPath(item.path);
    } catch {
      throw new Error(`The folder "${item.path}" does not exist or is not a folder.`);
    }
    if (isInside(project, root)) throw new Error(`${root} is the project or inside it, so it can be used already.`);
    if (result.some(folder => path.relative(folder.path, root) === '')) continue;
    const free = (name: string) => !result.some(folder => folder.name.toLowerCase() === name.toLowerCase());
    const name =
      typeof item.name === 'string' && /^[A-Za-z0-9._-]{1,40}$/.test(item.name) && free(item.name)
        ? item.name
        : folderName(
            root,
            result.map(folder => folder.name)
          );
    result.push({ name, path: root, write: item.write === true });
  }
  return result;
}
interface AddedFolder extends ExtraFolder {
  workspace: Workspace;
}
export interface Located<P = string> {
  workspace: Workspace;
  path: P;
  folder: AddedFolder | null;
}
export class FolderSet {
  readonly main: Workspace;
  extras: AddedFolder[] = [];
  constructor(root: string, folders: ExtraFolder[] = []) {
    this.main = new Workspace(root);
    for (const folder of folders) this.add(folder);
  }
  add(folder: ExtraFolder) {
    this.extras = [
      ...this.extras.filter(item => item.name !== folder.name),
      { ...folder, workspace: new Workspace(folder.path, `@${folder.name}/`) }
    ];
  }
  list(): ExtraFolder[] {
    return this.extras.map(({ name, path: root, write }) => ({ name, path: root, write }));
  }
  find(root: string) {
    return this.extras.find(folder => path.relative(folder.path, root) === '');
  }
  // Which folder a path from the model belongs to, and the path inside it.
  locate(input: string): Located;
  locate(input: unknown): Located<unknown>;
  locate(input: unknown): Located<unknown> {
    if (typeof input !== 'string') return { workspace: this.main, path: input, folder: null };
    const named = /^@([^\\/]+)(.*)$/s.exec(input);
    if (named) {
      const folder = this.extras.find(item => item.name.toLowerCase() === named[1].toLowerCase());
      if (!folder) throw new Error(`There is no added folder called @${named[1]}. ${this.describe()}`);
      return { workspace: folder.workspace, path: named[2].replace(/^[\\/]+/, ''), folder };
    }
    if (path.isAbsolute(input)) {
      const target = path.resolve(input);
      // The most specific folder wins, so a folder inside another one keeps its own rules.
      const owner = [{ workspace: this.main, folder: null }, ...this.extras.map(folder => ({ workspace: folder.workspace, folder }))]
        .filter(item => isInside(item.workspace.root, target))
        .sort((a, b) => b.workspace.root.length - a.workspace.root.length)[0];
      if (owner) return { ...owner, path: path.relative(owner.workspace.root, target).split(path.sep).join('/') };
      throw new Error(
        `${input} is outside the project${this.extras.length ? ' and the added folders' : ''}. Call request_folder_access to ask the user for that folder.`
      );
    }
    return { workspace: this.main, path: input, folder: null };
  }
  describe() {
    if (!this.extras.length) return 'No other folders were added to this conversation. Call request_folder_access if you need one.';
    return `Other folders you can use: ${this.extras.map(folder => `@${folder.name} = ${folder.path} (${folder.write ? 'read and write' : 'read only'})`).join('; ')}. Address their files as @name/path, for example @${this.extras[0].name}/README.md.`;
  }
}
