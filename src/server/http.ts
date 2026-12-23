// The small layer between node:http and the routes: reading a request, answering it, and finding the function for an address.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isObject, type JsonObject } from '../values.ts';

// An error the page may show as it is, with the HTTP status to answer with.
export const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });

// What a route gets. A route returns the data to answer with, or answers by itself (`send` with a status, or a stream).
export interface Call {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  params: string[];
  body(limit?: number): Promise<JsonObject>;
  send(data: unknown, status?: number): void;
}
export interface Route {
  method: string;
  path: RegExp;
  handle: (call: Call) => unknown;
}

// `:id` in a pattern stands for an id made by this app (letters a-f, digits, and dashes) and becomes the next entry of `params`.
const idPart = RegExp.escape(':id');
export const route = (method: string, pattern: string, handle: Route['handle']): Route => ({
  method,
  path: new RegExp(`^${RegExp.escape(pattern).replaceAll(idPart, '([a-f0-9-]+)')}$`),
  handle
});

async function jsonBody(request: IncomingMessage, limit: number): Promise<JsonObject> {
  if (!request.headers['content-type']?.startsWith('application/json')) throw fail('Use application/json.', 415);
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw fail(`Request body exceeds ${limit / 1e6} MB.`, 413);
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw fail('Invalid JSON.');
  }
  if (!isObject(value)) throw fail('The JSON body must be an object.');
  return value;
}

export function sendJson(response: ServerResponse, data: unknown, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

export function sendFile(response: ServerResponse, data: string | Uint8Array, type: string, headers: Record<string, string | number> = {}) {
  response.writeHead(200, { 'content-type': type, ...headers });
  response.end(data);
}

// Runs the route for a request. Returns false when no route matches.
export async function dispatch(routes: Route[], request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
  for (const { method, path, handle } of routes) {
    const match = request.method === method ? path.exec(url.pathname) : null;
    if (!match) continue;
    const send = (data: unknown, status = 200) => sendJson(response, data, status);
    const result = await handle({ request, response, url, params: match.slice(1), send, body: (limit = 1e6) => jsonBody(request, limit) });
    if (!response.headersSent) send(result);
    return true;
  }
  return false;
}

// An event stream that stays open. A comment every 15 seconds keeps the connection from being closed as idle.
export function openStream(response: ServerResponse, onClose: () => void) {
  response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  response.flushHeaders();
  const raw = (text: string) => {
    if (!response.destroyed) response.write(text);
  };
  const heartbeat = setInterval(() => raw(': heartbeat\n\n'), 15000);
  response.on('close', () => {
    clearInterval(heartbeat);
    onClose();
  });
  return {
    raw,
    event: (name: string, data: unknown, id?: number) => raw(`${id ? `id: ${id}\n` : ''}event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
  };
}
