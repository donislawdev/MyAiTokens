// Whether a request comes from somebody else who uses the same computer. The app listens only on this computer, and that does not tell the
// people on it apart. Linux says who has opened a connection. Windows and macOS do not say it without a program of their own for that.
import { readFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';

// A line of /proc/net/tcp: number, own address, other address, state, two queues, timer, retries, user. Addresses are in hexadecimal, with
// the bytes of the number turned around: 0100007F:0CEA is 127.0.0.1:3306. The other table writes the same with zeros in front.
export function socketOwner(table: string, address: string, port: number, to: number): number | null {
  const hex = (value: number, length: number) => value.toString(16).toUpperCase().padStart(length, '0');
  const from = `${address
    .split('.')
    .reverse()
    .map(part => hex(Number(part), 2))
    .join('')}:${hex(port, 4)}`;
  const target = `:${hex(to, 4)}`;
  for (const line of table.split('\n')) {
    const [, own = '', other = '', , , , , user = ''] = line.trim().split(/\s+/);
    if (own.endsWith(from) && other.endsWith(target) && /^\d+$/.test(user)) return Number(user);
  }
  return null;
}

// Only when it is certain. The root user can do everything anyway, and in WSL the connections from Windows belong to it.
export async function isAnotherUser({ socket }: IncomingMessage): Promise<boolean> {
  const own = process.getuid?.();
  const { remoteAddress, remotePort, localPort } = socket;
  if (process.platform !== 'linux' || own === undefined || !remoteAddress || !remotePort || !localPort) return false;
  const tables = await Promise.all(['/proc/net/tcp', '/proc/net/tcp6'].map(file => readFile(file, 'utf8').catch(() => '')));
  const owner = socketOwner(tables.join('\n'), remoteAddress, remotePort, localPort);
  return owner !== null && owner !== own && owner !== 0;
}
