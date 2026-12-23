// Shows the page in the browser that is the usual one on this computer.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { appName } from '../../public/core/brand.ts';
import { desktopEnvironment } from '../project/commands.ts';
import { findProgram } from '../project/programs.ts';
import type { Command } from '../types.ts';
import { windowsFolder } from '../values.ts';

type Environment = Record<string, string | undefined>;

// Null where nobody would see it: on a computer without a screen, or one that somebody uses over SSH.
export function openerOf(address: string, platform: string = process.platform, environment: Environment = process.env): Command | null {
  if (environment.SSH_CONNECTION) return null;
  if (platform === 'win32') {
    return {
      executable: path.win32.join(windowsFolder(environment), 'System32', 'rundll32.exe'),
      args: ['url.dll,FileProtocolHandler', address]
    };
  }
  if (platform === 'darwin') return { executable: '/usr/bin/open', args: [address] };
  return environment.DISPLAY || environment.WAYLAND_DISPLAY ? { executable: 'xdg-open', args: [address] } : null;
}

// Resolves to false when there was nothing to open it with. The address is always printed, so that is not an error.
export function openPage(address: string): Promise<boolean> {
  const opener = openerOf(address);
  if (!opener) return Promise.resolve(false);
  let program: string;
  try {
    program = findProgram(opener.executable);
  } catch {
    return Promise.resolve(false);
  }
  return new Promise(resolve => {
    const child = spawn(program, opener.args, { env: desktopEnvironment(), detached: true, stdio: 'ignore' });
    child.once('spawn', () => resolve(true));
    child.once('error', () => resolve(false));
    child.unref();
  });
}

// The version of this app that answers at an address. Null when nothing does, or another program that has taken the port.
export async function runningVersion(address: string, patience = 2000): Promise<string | null> {
  const signal = AbortSignal.timeout(patience);
  const ask = (route: string) => fetch(`${address}${route}`, { signal, redirect: 'error' });
  try {
    const page = await ask('/');
    if (!page.ok || !(await page.text()).includes(`<title>${appName}</title>`)) return null;
    const { version } = (await (await ask('/api/bootstrap')).json()) as { version?: unknown };
    return typeof version === 'string' && /^\d+\.\d+\.\d+[\w.-]{0,40}$/.test(version) ? version : null;
  } catch {
    return null;
  }
}
