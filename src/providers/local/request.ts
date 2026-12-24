// Asks a program on this computer. `fetch` gives up when nothing arrives for five minutes, and on a slow computer a model can read a long
// conversation for longer than that before it writes its first word.
import { request } from 'node:http';
import { Readable } from 'node:stream';
import type { FetchLike } from '../contract.ts';

export const askHere: FetchLike = (url, { method, headers, body, signal }) =>
  new Promise((resolve, reject) => {
    const { hostname, port, pathname } = new URL(url);
    if (hostname !== '127.0.0.1') throw new Error('Only a program on this computer can be asked this way.');
    const sent = request(
      { host: '127.0.0.1', port, path: pathname, method, headers: headers as Record<string, string>, signal: signal ?? undefined },
      answer => {
        const status = answer.statusCode ?? 0;
        // A redirect could lead away from this computer.
        if (status < 200 || (status >= 300 && status < 400)) {
          answer.destroy();
          reject(new Error(`The program answered with status ${status}.`));
          return;
        }
        resolve(new Response(Readable.toWeb(answer) as ReadableStream<Uint8Array>, { status }));
      }
    );
    sent.on('error', reject);
    sent.end(body as string | undefined);
  });
