// Serving a project page for the preview and for screenshots.
//
// The page runs in an iframe with `sandbox allow-scripts` (and in the headless browser under the same header), so it gets an opaque origin:
// it cannot reach the app's API, cookies, or storage. The content policy also stops it from contacting anything but this app,
// so a page cannot send project files anywhere. The price is that external fonts, CDNs, and remote images do not load in the preview.
export const previewTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf'
};

export const previewHeaders = {
  'content-security-policy': "sandbox allow-scripts; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'self'; frame-ancestors 'self'",
  'cache-control': 'no-store',
  // The page has an opaque origin, so fonts and module scripts need this to load. The address carries a secret, and the content is read-only.
  'access-control-allow-origin': '*'
};

export const previewable = (file: unknown) => /\.(html?|svg|png|jpe?g|gif|webp)$/i.test(String(file));

export function previewUrl(port: number, token: string, sessionId: string, relative: string) {
  return `http://127.0.0.1:${port}/preview/${token}/${sessionId}/${String(relative).split(/[\\/]/).map(encodeURIComponent).join('/')}`;
}
