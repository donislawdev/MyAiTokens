// Drives the Microsoft Edge or Google Chrome that is already installed, through the protocol of its developer tools. No extra packages.
// Only for the checks in this folder: a window nobody sees, with an empty profile that is deleted afterwards.
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findBrowser } from '../src/project/screenshot.ts';

// Waiting longer takes time only when something is really missing. A computer that also does other work needs it, and the machines of the CI
// have a fraction of its speed.
const patience = process.env.CI ? 4 : 2;
const longest = 15000 * patience;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export async function until<T>(what: string, check: () => Promise<T> | T, ms = 8000): Promise<NonNullable<T>> {
  const most = ms * patience;
  for (const start = Date.now(); ;) {
    const found = await check();
    if (found) return found;
    if (Date.now() - start > most) throw new Error(`Waited ${most / 1000} s for: ${what}`);
    await pause(40);
  }
}

type Handler = (params: any, session?: string) => void;
class Connection {
  private readonly socket: WebSocket;
  private readonly waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private readonly handlers = new Map<string, Handler[]>();
  private last = 0;
  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener('message', ({ data }) => {
      const { id, result, error, method, params, sessionId } = JSON.parse(String(data));
      if (method) {
        for (const handler of this.handlers.get(method) ?? []) handler(params, sessionId);
        return;
      }
      const call = this.waiting.get(id);
      this.waiting.delete(id);
      if (error) call?.reject(new Error(error.message));
      else call?.resolve(result);
    });
    socket.addEventListener('close', () => {
      for (const { reject } of this.waiting.values()) reject(new Error('The browser was closed.'));
    });
  }
  send(method: string, params: object = {}, sessionId?: string): Promise<any> {
    const id = ++this.last;
    this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    // A page that is busy for ever answers nothing, and then a check would neither pass nor say what is wrong.
    return new Promise((resolve, reject) => {
      const late = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`The browser has not answered for ${longest / 1000} s: ${method}`));
      }, longest);
      this.waiting.set(id, {
        resolve: value => {
          clearTimeout(late);
          resolve(value);
        },
        reject: error => {
          clearTimeout(late);
          reject(error);
        }
      });
    });
  }
  on(method: string, handler: Handler) {
    this.handlers.set(method, [...(this.handlers.get(method) ?? []), handler]);
  }
}

// Runs in the page. Finds what a person would point at: something with this text or this name, or with a CSS selector ("css:...").
function locate(wanted: string): { x: number; y: number } | string {
  const css = wanted.startsWith('css:');
  const dialogs = [...document.querySelectorAll('dialog[open], .popup:popover-open')];
  const root = dialogs.at(-1) ?? document;
  // The parts of a name stand below or beside each other, so they are not one word.
  const textOf = (node: Node): string => (node.childNodes.length ? [...node.childNodes].map(textOf).join(' ') : (node.textContent ?? ''));
  const nameOf = (node: Element) => (node.getAttribute('aria-label') ?? textOf(node)).replace(/\s+/g, ' ').trim();
  const visible = (node: Element) => node.checkVisibility({ opacityProperty: false, visibilityProperty: true });
  const all = [
    ...root.querySelectorAll(
      css
        ? wanted.slice(4)
        : 'button, a[href], summary, [role="option"], [role="menuitem"], [role="tab"], [role="radio"], label, input, textarea'
    )
  ].filter(visible);
  // A name may go on after the text ("Git 3"), but not in the middle of a word: "Git" is never "GitHub".
  const whole = (name: string, from: number) => !/^\p{L}/u.test(name.slice(from + wanted.length)) && !/\p{L}$/u.test(name.slice(0, from));
  const has = (name: string) => {
    for (let from = name.indexOf(wanted); from >= 0; from = name.indexOf(wanted, from + 1)) if (whole(name, from)) return true;
    return false;
  };
  const node = css
    ? all[0]
    : (all.find(item => nameOf(item) === wanted) ??
      all.find(item => nameOf(item).startsWith(wanted) && whole(nameOf(item), 0)) ??
      all.find(item => has(nameOf(item))));
  if (!node) return `nothing with "${wanted}" is visible`;
  const box = node.getBoundingClientRect();
  const seen = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  if (!seen || !node.contains(seen)) node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  const { left, top, width, height } = node.getBoundingClientRect();
  const x = left + width / 2;
  const y = top + height / 2;
  const there = document.elementFromPoint(x, y);
  if (!there || (!node.contains(there) && !there.contains(node))) {
    if (!there) return `"${wanted}" is outside the window`;
    return `"${wanted}" is covered by <${there.tagName.toLowerCase()} class="${there.getAttribute('class') ?? ''}">`;
  }
  return { x, y };
}

const keys: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' },
  Escape: { code: 'Escape', keyCode: 27 },
  ' ': { code: 'Space', keyCode: 32, text: ' ' },
  Tab: { code: 'Tab', keyCode: 9 },
  Backspace: { code: 'Backspace', keyCode: 8 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 }
};
export class Page {
  // Everything that went wrong in the page: errors, and requests that were answered with an error.
  readonly errors: string[] = [];
  private readonly connection: Connection;
  private readonly session: string;
  readonly close: () => Promise<unknown>;
  constructor(connection: Connection, session: string, close: () => Promise<unknown>) {
    this.connection = connection;
    this.session = session;
    this.close = close;
    const mine =
      (handler: (params: any) => void): Handler =>
      (params, id) => {
        if (id === session) handler(params);
      };
    connection.on(
      'Runtime.exceptionThrown',
      mine(({ exceptionDetails: { text, exception } }) => {
        this.errors.push(`${text} ${exception?.description ?? ''}`.trim());
      })
    );
    connection.on(
      'Log.entryAdded',
      mine(({ entry: { level, text, url } }) => {
        if (level === 'error') this.errors.push(`${text} ${url ?? ''}`.trim());
      })
    );
  }
  private send(method: string, params: object = {}) {
    return this.connection.send(method, params, this.session);
  }
  async prepare() {
    await Promise.all(['Page.enable', 'Runtime.enable', 'Log.enable'].map(method => this.send(method)));
  }
  size(width: number, height: number) {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  }
  media(features: Record<string, string>) {
    return this.send('Emulation.setEmulatedMedia', { features: Object.entries(features).map(([name, value]) => ({ name, value })) });
  }
  // Before the page's own scripts, for example to choose a theme.
  before(source: string) {
    return this.send('Page.addScriptToEvaluateOnNewDocument', { source });
  }
  async open(url: string) {
    const load = async () => {
      const { errorText } = await this.send('Page.navigate', { url });
      if (errorText) this.errors.push(`${errorText} ${url}`);
    };
    const drawn = () => this.run(() => !!document.querySelector('.shell')).catch(() => false);
    // What the computer does to a page and the app cannot help. A browser drops what it is loading when the network changes, and a machine
    // of the CI has only just got its network. Windows can also be out of room for one more connection for a moment.
    const dropped = () => this.errors.some(error => /ERR_NETWORK_CHANGED|ERR_NO_BUFFER_SPACE/.test(error));
    await load();
    try {
      await until(`${url} to be drawn`, async () => {
        if (dropped()) {
          this.errors.length = 0;
          await load();
        }
        return drawn();
      });
    } catch (error) {
      const shown = await this.run(() => `${document.readyState}, ${document.documentElement.outerHTML.slice(0, 600)}`).catch(String);
      throw new Error(
        `${error instanceof Error ? error.message : error}\nThe browser says: ${this.errors.join(' | ') || 'nothing'}\nThe page: ${shown}`
      );
    }
  }
  // Ends when the new page is drawn. The old one stays on the screen for a moment and has the same words on it, so waiting for some text is not
  // enough: what is asked next would be answered by a page that has only just begun to load.
  async reload() {
    const old = await this.run(() => performance.timeOrigin);
    await this.send('Page.reload');
    const isNew = (before: number) => performance.timeOrigin !== before && !!document.querySelector('.shell');
    await until('the page to be drawn again', () => this.run(isNew, old).catch(() => false));
  }
  // `work` runs in the page and knows nothing of the file it is in. What needs more than one function comes as the text of one.
  async run<Result, Values extends unknown[]>(work: ((...values: Values) => Result) | string, ...values: Values): Promise<Awaited<Result>> {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression: `(${work})(...${JSON.stringify(values)})`,
      awaitPromise: true,
      returnByValue: true
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  async point(wanted: string): Promise<{ x: number; y: number }> {
    let reason = '';
    const look = async () => {
      const answer = await this.run(locate, wanted);
      if (typeof answer !== 'string') return answer;
      reason = answer;
      return null;
    };
    return until(`"${wanted}"`, look, 5000).catch((error: Error) => {
      throw new Error(reason || error.message);
    });
  }
  async hover(wanted: string) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...(await this.point(wanted)) });
  }
  async click(wanted: string, times = 1) {
    const at = await this.point(wanted);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    for (let count = 1; count <= times; count++) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await this.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: count });
      }
    }
  }
  type(text: string) {
    return this.send('Input.insertText', { text });
  }
  async key(name: string, { ctrl = false, shift = false } = {}) {
    const { code, keyCode, text } = keys[name] ?? {
      code: `Key${name.toUpperCase()}`,
      keyCode: name.toUpperCase().codePointAt(0),
      text: ctrl ? undefined : name
    };
    const event = { key: name, code, windowsVirtualKeyCode: keyCode, modifiers: (ctrl ? 2 : 0) + (shift ? 8 : 0) };
    await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...event, text });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  }
  // For questions that are asked again and again. A page that is just being replaced by the next one has no answer yet.
  private ask<Values extends unknown[]>(question: (...values: Values) => boolean, ...values: Values): Promise<boolean> {
    return this.run(question, ...values).catch((error: Error) => {
      if (/navigated or closed|context was destroyed|Cannot find context/.test(error.message)) return false;
      throw error;
    });
  }
  sees(text: string) {
    return this.ask(wanted => !!document.body?.innerText.includes(wanted), text);
  }
  // What the app itself says about it is usually the reason, or else what is there instead.
  private async explained(waiting: Promise<unknown>) {
    try {
      await waiting;
    } catch (error) {
      const said = await this.run(() =>
        [...document.querySelectorAll<HTMLElement>('.note, .toast, .live-head, dialog[open], .panel:not([hidden])')]
          .map(node => node.innerText.replace(/\s+/g, ' ').slice(0, 300))
          .join(' | ')
      ).catch(() => ''); // A page that is just being replaced has nothing to say.
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(said ? `${reason}. The page says: ${said}` : reason);
    }
  }
  async waitFor(text: string, ms?: number) {
    await this.explained(until(`"${text}" on the page`, () => this.sees(text), ms));
  }
  // Waits for something without touching it. `point` would scroll to it.
  waitForPart(css: string, ms?: number) {
    return this.explained(
      until(
        `${css} on the page`,
        () => this.ask(wanted => [...document.querySelectorAll(wanted)].some(node => node.checkVisibility()), css),
        ms
      )
    );
  }
  waitGone(text: string, ms?: number) {
    return until(`"${text}" to be gone`, async () => !(await this.sees(text)), ms);
  }
  async picture(file: string) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(file, Buffer.from(data, 'base64'));
  }
}

// Every page is a window of its own, and macOS puts a window to sleep when another one covers it.
// The checks stay on this computer, also when one of them clicks a link that leads away.
const atHome = '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost';
const awake = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'];

export async function openBrowser() {
  const executable = await findBrowser();
  if (!executable) {
    throw new Error('No browser was found. Install Microsoft Edge or Google Chrome, or set SCREENSHOT_BROWSER to the path of one.');
  }
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'browser-check-'));
  const child = spawn(
    executable,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      ...awake,
      atHome,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--mute-audio',
      '--hide-scrollbars',
      'about:blank'
    ],
    { stdio: 'ignore' }
  );
  const close = async () => {
    child.kill();
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  };
  try {
    // The checks start several browsers at the same time, and the first start on a slow computer takes a while.
    const [port, address] = (
      await until('the browser to start', () => fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => ''), 60000)
    ).split('\n');
    const socket = new WebSocket(`ws://127.0.0.1:${port}${address}`);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve);
      socket.addEventListener('error', () => reject(new Error('The browser does not answer.')));
    });
    const connection = new Connection(socket);
    return {
      // Each page has its own storage and cookies, as if it were another person's browser.
      async page(width = 1440, height = 900): Promise<Page> {
        const { browserContextId } = await connection.send('Target.createBrowserContext');
        const { targetId } = await connection.send('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId } = await connection.send('Target.attachToTarget', { targetId, flatten: true });
        const page = new Page(connection, sessionId, () => connection.send('Target.disposeBrowserContext', { browserContextId }));
        await page.prepare();
        await page.size(width, height);
        return page;
      },
      close: async () => {
        await connection.send('Browser.close').catch(() => {});
        await close();
      }
    };
  } catch (error) {
    await close();
    throw error;
  }
}
