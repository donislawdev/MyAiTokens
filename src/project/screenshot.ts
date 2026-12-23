// A picture of a page from the project, taken by the Microsoft Edge or Google Chrome that is already installed (headless, no extra packages).
// The page is loaded from the app's own preview address, which applies the same file rules as the model's tools and a strict content policy.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInteger } from '../values.ts';
import { capture } from './commands.ts';
import { sniffMedia, mediaLimits } from '../media.ts';

export function browserCandidates(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.SCREENSHOT_BROWSER) return [env.SCREENSHOT_BROWSER];
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(root => typeof root === 'string').filter(Boolean);
    return roots.flatMap(root => [
      path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')
    ]);
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    ];
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/microsoft-edge',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium'
  ];
}

export async function findBrowser(candidates = browserCandidates()) {
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      /* Try the next one. */
    }
  }
  return null;
}

// The page may load the app's own address and nothing else. Its content policy stops requests, but not a page that sends the whole window to
// another address with a project file in it. So everything else goes to a proxy that is not there.
export function onlyFrom(address: string): string[] {
  const { host } = new URL(address);
  return [
    '--proxy-server=http://127.0.0.1:9',
    `--proxy-bypass-list=<-loopback>;${host}`,
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'
  ];
}

const clamp = (value: unknown, minimum: number, maximum: number, fallback: number) =>
  isInteger(value) ? Math.min(maximum, Math.max(minimum, value)) : fallback;
export const screenshotSize = (width?: unknown, height?: unknown) => ({
  width: clamp(width, 200, 2400, 1280),
  height: clamp(height, 200, 4000, 800)
});

export async function takeScreenshot({
  url,
  width,
  height,
  signal,
  browser
}: {
  url: string;
  width?: unknown;
  height?: unknown;
  signal?: AbortSignal;
  browser?: string;
}): Promise<Buffer> {
  const executable = browser || (await findBrowser());
  if (!executable) {
    throw new Error('No browser was found. Install Microsoft Edge or Google Chrome, or set SCREENSHOT_BROWSER to the path of one.');
  }
  const size = screenshotSize(width, height);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'my-ai-tokens-shot-'));
  const file = path.join(directory, 'shot.png');
  try {
    const result = await capture(
      executable,
      [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-sync',
        '--mute-audio',
        ...onlyFrom(url),
        '--force-device-scale-factor=1',
        `--user-data-dir=${path.join(directory, 'profile')}`,
        `--window-size=${size.width},${size.height}`,
        '--virtual-time-budget=4000',
        `--screenshot=${file}`,
        url
      ],
      directory,
      { timeout: 45000, maxBytes: 20000, signal }
    );
    signal?.throwIfAborted();
    // The browser may linger after it has written the file; what counts is the picture.
    const bytes = await fs.readFile(file).catch(() => null);
    if (!bytes?.length) {
      throw new Error(
        `The browser did not produce a screenshot${result.timedOut ? ' (it timed out)' : ''}. ${result.output.trim().slice(0, 300)}`.trim()
      );
    }
    if (sniffMedia(bytes) !== 'image/png') throw new Error('The browser produced something that is not a PNG image.');
    if (bytes.length > mediaLimits.image) throw new Error('The screenshot is larger than 5 MB. Use a smaller width or height.');
    return bytes;
  } finally {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}
