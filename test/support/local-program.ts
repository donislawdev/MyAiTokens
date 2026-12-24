// A small server in the place of Ollama, LM Studio, or any other program on this computer.
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';

export type Reply = (path: string, body: any, response: ServerResponse) => object | void;
// A program on this computer that remembers what it was asked. `reply` returns what it answers with, or writes it itself.
export async function program(t: TestContext, reply: Reply) {
  const asked: { path: string; body: any; headers: IncomingMessage['headers'] }[] = [];
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', chunk => (text += chunk));
    request.on('end', () => {
      const path = request.url ?? '';
      const body = text ? JSON.parse(text) : undefined;
      asked.push({ path, body, headers: request.headers });
      const answer = reply(path, body, response);
      if (answer) response.end(JSON.stringify(answer));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { asked, port: (server.address() as AddressInfo).port };
}
