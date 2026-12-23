// Serving a project page for the preview and for screenshots.
//
// The page runs in an iframe with `sandbox allow-scripts` (and in the headless browser under the same header), so it gets an opaque origin:
// it cannot reach the app's API, cookies, or storage. The content policy also stops it from contacting anything but this app, and the one of
// the app's page keeps the frame from going to another address, so a page cannot send project files anywhere. The headless browser shows it
// without such a frame and is shut in by itself (see screenshot.ts). The price is that external fonts, CDNs, and remote images do not load.
export const previewTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf'
};

export const previewHeaders = {
  'content-security-policy':
    "sandbox allow-scripts; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'self'; frame-ancestors 'self'",
  'cache-control': 'no-store',
  // The page has an opaque origin, so fonts and module scripts need this to load. The address carries a secret, and the content is read-only.
  'access-control-allow-origin': '*',
  'cross-origin-resource-policy': 'cross-origin'
};

// A page in a tab of its own could send that whole tab to another address. So the tab gets this page, with the project's one in a frame.
export const frameHeaders = {
  'content-security-policy':
    "default-src 'none'; frame-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'cache-control': 'no-store'
};
export const framed = (address: string) =>
  `<!doctype html><meta charset="utf-8"><title>Preview</title><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block}</style><iframe title="Preview" sandbox="allow-scripts" src="${address.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')}"></iframe>`;

export const previewable = (file: unknown) => /\.(html?|svg|png|jpe?g|gif|webp)$/i.test(String(file));

// The address for the browser that takes a picture. It sees the page itself, without a frame around it.
export function previewUrl(port: number, token: string, sessionId: string, relative: string) {
  return `http://127.0.0.1:${port}/preview/${token}/${sessionId}/${String(relative).split(/[\\/]/).map(encodeURIComponent).join('/')}?picture`;
}
