// Where this computer keeps the conversations, settings, and spending records of the user: the usual folder of the system for the data
// of a program. A folder inside the app would be lost with every new copy of the app.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

// Before the app had its present name, it kept the data beside its own files. Whoever has them there keeps using them.
export const oldFolder = '.claude-workbench';
const oldFile = 'workbench.sqlite';

interface Computer {
  environment: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  home: string;
  exists: (file: string) => boolean;
}
const thisComputer = (): Computer => ({ environment: process.env, platform: process.platform, home: homedir(), exists: existsSync });

export function dataFolder(app: string, { environment, platform, home, exists }: Computer = thisComputer()): string {
  const { isAbsolute, join } = platform === 'win32' ? path.win32 : path.posix;
  if (exists(join(app, oldFolder, oldFile))) return join(app, oldFolder);
  // A relative path would move with the folder the app is started from, and the conversations would seem to be gone.
  const chosen = (name: string, ...usual: string[]) => {
    const folder = environment[name];
    return folder && isAbsolute(folder) ? folder : join(home, ...usual);
  };
  const folder =
    platform === 'win32'
      ? chosen('LOCALAPPDATA', 'AppData', 'Local')
      : platform === 'darwin'
        ? join(home, 'Library', 'Application Support')
        : chosen('XDG_DATA_HOME', '.local', 'share');
  return join(folder, 'my-ai-tokens');
}
export const databaseFile = (folder: string): string =>
  path.join(folder, existsSync(path.join(folder, oldFile)) ? oldFile : 'my-ai-tokens.sqlite');
