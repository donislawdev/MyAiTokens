// The port that the app listens on.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { errorCode } from '../values.ts';

// Browsers open no page on these ports, because other kinds of programs use them: https://fetch.spec.whatwg.org/#port-blocking (2026-12-23).
export const refusedByBrowsers: ReadonlySet<number> = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117,
  119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636,
  989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080
]);

// PORT from .env, or the usual one when there is none. Throws an error that says what to change.
export function readPort(text: string | undefined, usual: number): number {
  const written = text?.trim();
  if (!written) return usual;
  const port = /^\d{1,5}$/.test(written) ? Number(written) : 0;
  if (port < 1 || port > 65535) {
    throw new Error(`PORT in .env has to be a whole number from 1 to 65535, for example ${usual}. Now it is "${written.slice(0, 40)}".`);
  }
  if (refusedByBrowsers.has(port)) {
    throw new Error(
      `Browsers do not open pages on port ${port}, because it is kept for another kind of program. Set a different PORT in .env, for example ${usual}.`
    );
  }
  return port;
}

// Without PORT in .env, another program on the usual port is no reason to stop: the app takes the first free one of these.
export const portsToTry = (text: string | undefined, usual: number): number[] =>
  text?.trim() ? [readPort(text, usual)] : Array.from({ length: 10 }, (_, index) => usual + index);

// Takes the first of these ports that is free. Throws what the system said about the last one when none of them is.
export async function listenOnFirst(server: Server, ports: readonly number[]): Promise<number> {
  for (const port of ports) {
    try {
      server.listen(port, '127.0.0.1');
      await once(server, 'listening');
      break;
    } catch (error) {
      if (errorCode(error) !== 'EADDRINUSE' || port === ports.at(-1)) throw error;
    }
  }
  return (server.address() as AddressInfo).port;
}
// Takes any free port that a browser opens. The system can hand out one of the others.
export async function listenAnywhere(server: Server): Promise<number> {
  for (;;) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    if (!refusedByBrowsers.has(port)) return port;
    await new Promise(resolve => server.close(resolve));
  }
}
