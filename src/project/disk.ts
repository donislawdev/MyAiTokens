// Putting a finished file in the place of another one.
import { promises as fs } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { errorCode } from '../values.ts';

// Windows does not replace a file while another program has it open. A virus scanner, an editor, or a tool that watches a project reads what
// was just saved, and is done after a moment, so it is worth trying again for about a second.
const inUse = process.platform === 'win32' ? ['EPERM', 'EACCES', 'EBUSY'] : [];
const waits = [10, 20, 40, 80, 160, 320, 640];

// `check` runs before every attempt and throws when the file must not be replaced any more.
export async function replaceFile(finished: string, target: string, check: () => Promise<void> = async () => {}): Promise<void> {
  for (const wait of [...waits, 0]) {
    await check();
    try {
      await fs.rename(finished, target);
      return;
    } catch (error) {
      if (!inUse.includes(errorCode(error) ?? '')) throw error;
    }
    await pause(wait);
  }
  throw new Error('The file could not be saved: it is open in another program, or it is read only. Close it there and try again.');
}
