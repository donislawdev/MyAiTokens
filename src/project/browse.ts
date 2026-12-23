// Lists folders so the browser can offer a folder picker. Browsers never reveal the real path of a folder the user picks,
// and this app runs on the same computer, so the server does the browsing. Only folder names are returned, never file contents.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FolderEntry, FolderListing } from '../page-data.ts';
import { errorCode } from '../values.ts';

const hidden = new Set(['node_modules', '$recycle.bin', 'system volume information']);
const projectMarkers = new Set(['.git', 'package.json', 'AGENTS.md', 'CLAUDE.md', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pom.xml']);

// A disconnected network drive can take seconds to answer, so each drive gets a short time to respond.
function answers(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), ms);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        clearTimeout(timer);
        resolve(false);
      }
    );
  });
}
// Checking every drive letter takes up to 0.4 s, so the answer is reused for a short while instead of on every click.
let rootCache: { at: number; roots: string[] | null } = { at: 0, roots: null };
async function driveRoots({ fresh = false } = {}): Promise<string[]> {
  if (process.platform !== 'win32') return [];
  if (!fresh && rootCache.roots && Date.now() - rootCache.at < 30000) return rootCache.roots;
  const roots = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter => `${letter}:\\`);
  const present = await Promise.all(roots.map(root => answers(fs.stat(root), 400)));
  const found = roots.filter((_root, index) => present[index]);
  rootCache = { at: Date.now(), roots: found };
  return found;
}

// Marks the sub-folders that look like projects, so the picker can show them. Only a few names are checked per folder,
// the first 200 folders at most, and within a short time, so a slow drive never holds the listing up.
async function markProjects(folders: FolderEntry[], ms = 600) {
  const markers = ['.git', 'package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod'];
  const check = Promise.all(
    folders.slice(0, 200).map(async folder => {
      for (const marker of markers) {
        try {
          await fs.lstat(path.join(folder.path, marker));
          folder.project = true;
          return;
        } catch {
          /* Not this one. */
        }
      }
    })
  );
  await answers(check, ms);
}

export async function browseFolders(input?: unknown, { limit = 500, home = os.homedir() } = {}): Promise<FolderListing> {
  const wanted = typeof input === 'string' && input.trim() ? input.trim() : home;
  if (!path.isAbsolute(wanted)) throw new Error('Enter an absolute folder path.');
  let current;
  try {
    current = await fs.realpath(wanted);
  } catch {
    throw new Error(`The folder "${wanted}" does not exist.`);
  }
  if (!(await fs.stat(current)).isDirectory()) current = path.dirname(current);
  let items;
  try {
    items = await fs.readdir(current, { withFileTypes: true });
  } catch (error) {
    throw new Error(`This folder cannot be opened (${errorCode(error) || 'unreadable'}).`);
  }
  // Symbolic links and junctions are left out, like in the workspace itself.
  const folders = items
    .filter(item => item.isDirectory() && !item.name.startsWith('.') && !hidden.has(item.name.toLowerCase()))
    .map((item): FolderEntry => ({ name: item.name, path: path.join(current, item.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  const shown = folders.slice(0, limit);
  const [roots] = await Promise.all([driveRoots(), markProjects(shown)]);
  const parent = path.dirname(current);
  return {
    path: current,
    parent: parent === current ? '' : parent,
    home,
    roots,
    folders: shown.map(folder => ({ ...folder, project: !!folder.project })),
    truncated: folders.length > limit,
    project: items.some(item => projectMarkers.has(item.name))
  };
}
