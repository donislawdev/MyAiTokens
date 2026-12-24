// Keeps other web pages away from this server. It listens only on this computer, but any page open in the same browser could
// still send requests to it, so every request must come from the app's own address and carry the secrets the app handed out.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fail } from './http.ts';

// A browser keeps one set of cookies for all ports of a computer, so each running copy of the app needs a name of its own.
const cookieName = (port: number) => `my-ai-tokens-${port}`;
const equal = (a: unknown, b: string) =>
  typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const secret = () => randomBytes(32).toString('hex');

export function setSecurityHeaders(response: ServerResponse) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
  );
  response.setHeader('Cache-Control', 'no-store');
  // No other page gets hold of the window of the app, or can load something of it.
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

export class LocalSession {
  readonly csrf = secret();
  // The address of a page preview carries this secret instead of the session cookie, because the previewed page runs in a sandbox without cookies.
  readonly previewToken = secret();
  private readonly browser = secret();

  // The Host header must name this server: a foreign name that points to 127.0.0.1 is a trick to get past the browser's rules.
  checkHost(request: IncomingMessage, port: number) {
    if (!this.hosts(port).includes(request.headers.host || '')) throw fail('Invalid Host header.', 403);
  }
  checkOrigin(request: IncomingMessage, port: number) {
    const { origin } = request.headers;
    if (
      origin &&
      !this.hosts(port)
        .map(host => `http://${host}`)
        .includes(origin)
    ) {
      throw fail('Cross-origin requests are not allowed.', 403);
    }
    // A page of another program on this computer counts as the same site, because only its port is different. It may link to the app, no more.
    const from = request.headers['sec-fetch-site'];
    const isLink = from === 'same-site' && request.headers['sec-fetch-mode'] === 'navigate' && request.method === 'GET';
    if (from !== undefined && from !== 'same-origin' && from !== 'none' && !isLink) {
      throw fail('Requests from other pages are not allowed.', 403);
    }
  }
  checkCookie(request: IncomingMessage, port: number) {
    const cookies = Object.fromEntries((request.headers.cookie || '').split(';').map(item => item.trim().split('=')));
    if (!equal(cookies[cookieName(port)], this.browser)) throw fail('Reload the app to start a local session.', 401);
    if (!['GET', 'HEAD'].includes(request.method || '') && !equal(request.headers['x-csrf-token'], this.csrf)) {
      throw fail('Invalid local session token. Reload the app.', 403);
    }
  }
  isPreviewToken(value: string) {
    return equal(value, this.previewToken);
  }
  // What a browser has to send with every request.
  cookie(port: number): string {
    return `${cookieName(port)}=${this.browser}; HttpOnly; SameSite=Strict; Path=/`;
  }
  start(response: ServerResponse, port: number) {
    response.setHeader('Set-Cookie', this.cookie(port));
  }
  private hosts(port: number) {
    return [`127.0.0.1:${port}`, `localhost:${port}`];
  }
}
