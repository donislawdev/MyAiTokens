// Shows the page in the browser that is the usual one on this computer.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { appName } from '../../public/core/brand.ts';
import { safeEnvironment } from '../project/commands.ts';
import type { Command } from '../types.ts';

type Environment = Record<string, string | undefined>;

// Null where nobody would see it: on a computer without a screen, or one that somebody uses over SSH.
export function openerOf(address: string, platform: string = process.platform, environment: Environment = process.env): Command | null {
  if (environment.SSH_CONNECTION) return null;
  if (platform === 'win32') return { executable: path.win32.join(environment.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'), args: ['url.dll,FileProtocolHandler', address] };
  if (platform === 'darwin') return { executable: '/usr/bin/open', args: [address] };
  return environment.DISPLAY || environment.WAYLAND_DISPLAY ? { executable: 'xdg-open', args: [address] } : null;
}

// What a browser needs to find the screen and its own settings. Never everything: the keys from .env are in the environment of this program.
export function browserEnvironment(environment: Environment = process.env): Environment {
  const screen = Object.entries(environment).filter(([name]) => /^(display|wayland_display|xauthority|dbus_session_bus_address|desktop_session|browser|user|logname|shell|xdg_\w+)$/i.test(name));
  return { ...safeEnvironment(environment), ...Object.fromEntries(screen) };
}

// Resolves to false when there was nothing to open it with. The address is always printed, so that is not an error.
export function openPage(address: string): Promise<boolean> {
  const opener = openerOf(address);
  if (!opener) return Promise.resolve(false);
  return new Promise(resolve => {
    const child = spawn(opener.executable, opener.args, { env: browserEnvironment(), detached: true, stdio: 'ignore' });
    child.once('spawn', () => resolve(true)); child.once('error', () => resolve(false));
    child.unref();
  });
}

// Whether this app answers at an address, and not another program that has taken the port.
export async function isThisApp(address: string, patience = 2000): Promise<boolean> {
  try {
    const answer = await fetch(address, { signal: AbortSignal.timeout(patience), redirect: 'error' });
    return answer.ok && (await answer.text()).includes(`<title>${appName}</title>`);
  } catch { return false; }
}
