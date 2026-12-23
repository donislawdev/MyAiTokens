// Finds the file that the name of a program stands for. Windows looks into the current folder first, and that is the folder of the project:
// a git.exe that somebody put there would be started instead of Git. So the folders of PATH are searched here, and nothing else.
import { accessSync, constants, lstatSync, statSync } from 'node:fs';
import path from 'node:path';
import { windowsFolder } from '../values.ts';

export interface Computer {
  platform: NodeJS.Platform;
  searched: string | undefined;
  exists: (file: string) => boolean;
}
// Windows does not care how the name of a variable is written, and a copy of the environment does.
const searchPath = () => Object.entries(process.env).find(([name]) => name.toUpperCase() === 'PATH')?.[1];
function canStart(file: string): boolean {
  try {
    // An app from the Microsoft Store is a special kind of link that can be started, and cannot be followed.
    if (process.platform === 'win32') return !lstatSync(file).isDirectory();
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}
export const thisComputer = (): Computer => ({ platform: process.platform, searched: searchPath(), exists: canStart });

// Every place where PATH has this program, in the order of PATH. A folder without its full path would depend on where the app was started.
export function installed(name: string, { platform, searched, exists }: Computer = thisComputer()): string[] {
  const windows = platform === 'win32';
  const { delimiter, isAbsolute, join } = windows ? path.win32 : path.posix;
  // Only these two kinds can be started without a shell. A script, such as npm.cmd, cannot.
  const names = !windows || /\.(exe|com)$/i.test(name) ? [name] : [`${name}.exe`, `${name}.com`];
  return (searched ?? '')
    .split(delimiter)
    .map(folder => folder.replace(/^"(.*)"$/, '$1'))
    .filter(folder => isAbsolute(folder))
    .flatMap(folder => names.map(file => join(folder, file)))
    .filter(exists);
}
// The full path of a program. The error is the one that the system gives for a program that is not there.
export function findProgram(name: string, computer?: Computer): string {
  if (path.isAbsolute(name)) return name;
  const [found] = installed(name, computer);
  if (!found) throw Object.assign(new Error(`${name} was not found.`), { code: 'ENOENT' });
  return found;
}

// The PowerShell that is a part of Windows. By itself it looks for every command in all modules of the computer, first in those that the user
// installed: another one with the right name would get the saved keys, and where there are many the search alone can take half a minute.
export const windowsPowerShell = (script: string, windows = windowsFolder()): [program: string, args: string[]] => [
  path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    String.raw`$ErrorActionPreference = 'Stop'; $env:PSModulePath = "$PSHOME\Modules"; ${script}`
  ]
];
