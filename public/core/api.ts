// Talking to the local server. Every address and every answer is described in src/page-data.ts.
import { t } from '../texts/index.ts';

// Proves to the server that a request comes from this page and not from another site in the same browser.
let token = '';
export const useToken = (value: string) => {
  token = value;
};

async function request<T>(method: string, url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers['x-csrf-token'] = token;
  const answer = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal }).catch(() => {
    throw new Error(t('connection.noAnswer'));
  });
  const data = await answer.json().catch(() => null);
  if (!answer.ok) throw new Error(data?.error || t('connection.badAnswer', { status: String(answer.status) }));
  return data;
}
export const get = <T>(url: string) => request<T>('GET', url);
// `signal` is for work that the server stops when nobody waits for it any more.
export const post = <T = unknown>(url: string, body: object = {}, signal?: AbortSignal) => request<T>('POST', url, body, signal);
export const patch = <T = unknown>(url: string, body: object) => request<T>('PATCH', url, body);
export const remove = <T = unknown>(url: string) => request<T>('DELETE', url);

// Starts a download. The server names the file.
export function download(url: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = '';
  link.click();
}
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
