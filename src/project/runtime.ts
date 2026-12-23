// Which Node.js runs what. The app for download brings its own one, in the folder `runtime` beside the folder of the app. A project
// should still run with the version and the npm that its owner installed, so that one is looked for first.
import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { Command } from '../types.ts';
import { installed, thisComputer, type Computer } from './programs.ts';

export const appFolder = path.join(import.meta.dirname, '..', '..');
const real = (folder: string) => {
  try {
    return realpathSync.native(folder);
  } catch {
    return '';
  }
};
export const isPackaged = (app: string, node: string): boolean =>
  real(path.dirname(node)) !== '' && real(path.dirname(node)) === real(path.join(app, '..', 'runtime'));
export const packaged = isPackaged(appFolder, process.execPath);

interface WithNode extends Computer {
  own: string;
  packaged: boolean;
}
const withNode = (): WithNode => ({ ...thisComputer(), own: process.execPath, packaged });
// What is started for `node`, `npm`, and `npx`. Any other program is returned as it is.
export function nodeCommand({ executable, args }: Command, computer = withNode()): Command {
  const windows = computer.platform === 'win32';
  const { dirname, join } = windows ? path.win32 : path.posix;
  const nodes = () => (computer.packaged ? [...installed('node', computer), computer.own] : [computer.own]);
  if (executable === 'node') return { executable: nodes()[0], args };
  if (!windows || !['npm', 'npx'].includes(executable)) return { executable, args };
  // On Windows npm and npx are scripts, so they run through the Node.js they belong to.
  const script = (node: string) => join(dirname(node), 'node_modules', 'npm', 'bin', `${executable}-cli.js`);
  const node = nodes().find(found => computer.exists(script(found)));
  return node ? { executable: node, args: [script(node), ...args] } : { executable, args };
}
