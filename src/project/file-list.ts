// Which files a project has. Dependencies, build output, secrets, and links are left out.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readGit } from './git-command.ts';
import { allowedPath, excludeSpecs, verifyRoot } from './paths.ts';
import { chunks } from '../values.ts';
import type { Workspace } from './workspace.ts';

// The most files listed. Without Git every folder has to be opened, so there is a limit for folders too.
const maxListed = 100000;
const maxFolders = 20000;
const parentFolder = (file: string) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');

// The files of the project in alphabetical order. `capped` says that there are more than could be listed, so nobody takes the list for
// the whole project.
export async function listFiles({ root }: Workspace, most = maxListed): Promise<{ files: string[]; capped: boolean }> {
  await verifyRoot(root);
  // Git lists tracked and untracked files, including those .gitignore hides (docs, tools, local scripts); excludeSpecs keeps out
  // dependencies and build output, so a huge node_modules never fills the output. Without Git, the folder is walked instead.
  const listed = await readGit(['ls-files', '-co', '--deduplicate', '-z', '--', '.', ...excludeSpecs], root, { maxBytes: 24e6 }).catch(
    () => null
  );
  if (listed?.code === 0) {
    let capped = listed.cut;
    // Every path ends with a zero byte, so the last piece is empty, or half a path when the output was cut.
    let candidates = listed.output.split('\0').slice(0, -1).filter(allowedPath);
    if (candidates.length > most) {
      candidates = candidates.slice(0, most);
      capped = true;
    }
    return { files: (await existing(root, candidates)).sort(), capped };
  }
  return walk(root, most);
}
// Leaves out symbolic links, junctions, and files that are gone. Each folder is read once, because asking about every file of a large project
// takes several seconds. Only a name that the folder does not have is asked about: Git can write its letters in another way than the disk.
async function existing(root: string, candidates: string[]): Promise<string[]> {
  const folders = new Map<string, string[]>();
  const inRealFolder = realFolders(root);
  const files: string[] = [];
  for (const file of candidates) {
    const folder = parentFolder(file);
    const list = folders.get(folder);
    if (list) list.push(file);
    else folders.set(folder, [file]);
  }
  const isFile = (file: string) =>
    fs.lstat(path.join(root, file)).then(
      info => info.isFile(),
      () => false
    );
  for (const chunk of chunks([...folders], 32)) {
    const found = await Promise.all(
      chunk.map(async ([folder, list]) => {
        if (!(await inRealFolder(list[0]))) return [];
        const entries = new Map<string, boolean>();
        for (const entry of await fs.readdir(path.join(root, folder), { withFileTypes: true }).catch(() => [])) {
          entries.set(entry.name, entry.isFile());
        }
        const kept = await Promise.all(list.map(file => entries.get(file.slice(folder ? folder.length + 1 : 0)) ?? isFile(file)));
        return list.filter((_, index) => kept[index]);
      })
    );
    for (const list of found) files.push(...list);
  }
  return files;
}
// What stands in one folder of a project without Git. One unreadable folder must not hide the rest of the project.
async function openFolder(root: string, folder: string): Promise<{ folders: string[]; files: string[] }> {
  const entries = await fs.readdir(path.join(root, folder), { withFileTypes: true }).catch((error: unknown) => {
    if (!folder) throw error;
    return [];
  });
  const inside = entries
    .map(entry => ({ entry, relative: folder ? `${folder}/${entry.name}` : entry.name }))
    .filter(({ entry, relative }) => !entry.isSymbolicLink() && allowedPath(relative));
  return {
    folders: inside.filter(({ entry }) => entry.isDirectory()).map(({ relative }) => relative),
    files: inside.filter(({ entry }) => entry.isFile()).map(({ relative }) => relative)
  };
}
// Level by level, so that a project with more files than fit is known by its upper folders everywhere, not by one folder in full depth.
async function walk(root: string, most: number): Promise<{ files: string[]; capped: boolean }> {
  const files: string[] = [];
  let level = [''];
  let opened = 0;
  while (level.length) {
    const deeper: string[] = [];
    for (const chunk of chunks(level, 32)) {
      opened += chunk.length;
      if (opened > maxFolders) return { files: files.sort(), capped: true };
      for (const found of await Promise.all(chunk.map(folder => openFolder(root, folder)))) {
        for (const file of found.files) files.push(file);
        for (const folder of found.folders) deeper.push(folder);
      }
      if (files.length > most) return { files: files.slice(0, most).sort(), capped: true };
    }
    level = deeper;
  }
  return { files: files.sort(), capped: false };
}
// Answers whether a listed file lies in real folders of the project, not behind a link or junction that could lead out of it.
// Each folder is looked at once.
export function realFolders(root: string): (file: string) => Promise<boolean> {
  const folders = new Map<string, Promise<boolean>>([['', Promise.resolve(true)]]);
  const check = async (folder: string) => {
    if (!(await real(parentFolder(folder)))) return false;
    try {
      const info = await fs.lstat(path.join(root, folder));
      return info.isDirectory() && !info.isSymbolicLink();
    } catch {
      return false;
    }
  };
  const real = (folder: string): Promise<boolean> => {
    const known = folders.get(folder) ?? check(folder);
    folders.set(folder, known);
    return known;
  };
  return file => real(parentFolder(file));
}
