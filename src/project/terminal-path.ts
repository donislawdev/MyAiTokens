// The folders with programs, the way the person's own terminal knows them.
//
// An app that is opened from the Dock of macOS gets only the few folders of the system itself. Homebrew, Node.js, Rust and most other tools
// add theirs in the settings of the shell, so without this the app would say that npm is not installed although it is.
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { capture } from './commands.ts';

// The last PATH in a list of variables. The settings of a shell may print anything they like before it.
export function pathIn(output: string): string | undefined {
  const found = [...output.matchAll(/^PATH=(.*?)\r?$/gm)].at(-1)?.[1];
  return found?.split(':').some(folder => path.posix.isAbsolute(folder)) ? found : undefined;
}
// The shell starts like in a new terminal window. One that waits for an answer, or takes too long, is stopped, and nothing changes.
export async function terminalPath(
  shell = process.env.SHELL || userInfo().shell || '/bin/zsh',
  patience = 5000
): Promise<string | undefined> {
  const { USER, LOGNAME } = process.env;
  try {
    const { output, timedOut } = await capture(shell, ['-i', '-l', '-c', '/usr/bin/env'], homedir(), {
      timeout: patience,
      maxBytes: 200000,
      errorsApart: true,
      env: { SHELL: shell, TERM: 'dumb', USER, LOGNAME }
    });
    return timedOut ? undefined : pathIn(output);
  } catch {
    return undefined;
  }
}
// Started from a terminal, the app has all of that already.
export const isFromDock = (platform: string = process.platform, environment: Record<string, string | undefined> = process.env): boolean =>
  platform === 'darwin' && !environment.TERM;
