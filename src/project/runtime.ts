// Which Node.js runs what. The app for download brings its own one, in the folder `runtime` beside the folder of the app. A project
// should still run with the version and the npm that its owner installed, so that one is looked for first.
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Command } from '../types.ts';

export const appFolder = path.join(import.meta.dirname, '..', '..');
const real = (folder: string) => { try { return realpathSync.native(folder); } catch { return ''; } };
export const isPackaged = (app: string, node: string): boolean => real(path.dirname(node)) !== '' && real(path.dirname(node)) === real(path.join(app, '..', 'runtime'));
export const packaged = isPackaged(appFolder, process.execPath);

interface Computer { own: string; packaged: boolean; platform: NodeJS.Platform; searched: string | undefined; exists: (file: string) => boolean }
// Windows does not care how the name of a variable is written, and a copy of the environment does.
const searchPath = () => Object.entries(process.env).find(([name]) => name.toUpperCase() === 'PATH')?.[1];
const thisComputer = (): Computer => ({ own: process.execPath, packaged, platform: process.platform, searched: searchPath(), exists: existsSync });

// What is started for `node`, `npm`, and `npx`. Any other program is returned as it is.
export function nodeCommand({ executable, args }: Command, computer: Computer = thisComputer()): Command {
  const windows = computer.platform === 'win32', { delimiter, dirname, isAbsolute, join } = windows ? path.win32 : path.posix;
  const installed = () => (computer.searched ?? '').split(delimiter).map(folder => folder.replace(/^"(.*)"$/, '$1')).filter(folder => isAbsolute(folder))
    .map(folder => join(folder, windows ? 'node.exe' : 'node')).filter(computer.exists);
  const nodes = () => computer.packaged ? [...installed(), computer.own] : [computer.own];
  if (executable === 'node') return { executable: nodes()[0], args };
  if (!windows || !['npm', 'npx'].includes(executable)) return { executable, args };
  // On Windows npm and npx are scripts, so they run through the Node.js they belong to.
  const script = (node: string) => join(dirname(node), 'node_modules', 'npm', 'bin', `${executable}-cli.js`), node = nodes().find(found => computer.exists(script(found)));
  return node ? { executable: node, args: [script(node), ...args] } : { executable, args };
}
