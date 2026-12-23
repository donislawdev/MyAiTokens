// The package for Linux: a folder to extract anywhere, with a program to start in it.
import { chmodSync, cpSync } from 'node:fs';
import path from 'node:path';
import { fill, fresh, pack, packageFile } from './files.ts';

export const program = 'my-ai-tokens';
export async function makeLinux() {
  const folder = fresh('my-ai-tokens');
  const start = path.join(folder, program);
  await fill(folder, 'linux-x64.tar.gz');
  cpSync(path.join(import.meta.dirname, 'start-linux.sh'), start);
  chmodSync(start, 0o755);
  await pack(folder, packageFile('linux-x64.tar.gz'));
}
