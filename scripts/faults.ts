// What the checks of the screens share: which faults they look for, and how they go through every screen.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import os from 'node:os';
import { openBrowser, type Page } from './browser.ts';
import { startDemo } from './demo.ts';
import { screens } from './screens.ts';

// --- What the checks below need inside the page. They are sent there with each of them. ---
function topmost(): Element {
  return [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
}
function visible(node: Element): boolean {
  return node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
}
function nameOf(node: Element): string {
  const id = node.id ? ` id="${node.id}"` : '';
  const text = (node.textContent ?? '').trim().slice(0, 40);
  return `<${node.tagName.toLowerCase()}${id} class="${node.getAttribute('class') ?? ''}"> ${text}`;
}
function shown(kinds: string): Element[] {
  return [...topmost().querySelectorAll(kinds)].filter(visible);
}
// Whether this point of an element lies in a part that a box around it does not show now.
function scrolledAway(node: Element, x: number, y: number): boolean {
  for (let box = node.parentElement; box; box = box.parentElement) {
    const { left, right, top, bottom } = box.getBoundingClientRect();
    const isOutside = x < left + 1 || x > right - 1 || y < top + 1 || y > bottom - 1;
    if (isOutside && getComputedStyle(box).overflow !== 'visible') return true;
  }
  return false;
}
const helpers = [topmost, visible, nameOf, shown, scrolledAway];

// --- The checks. Each runs in the page. ---
function misbuilt(): string[] {
  const found: string[] = [];
  const wider = document.documentElement.scrollWidth - innerWidth;
  if (wider > 0) found.push(`the page is ${wider} px wider than the window`);
  const ids = [...document.querySelectorAll('[id]')].map(node => node.id);
  for (const id of new Set(ids.filter((item, at) => ids.indexOf(item) !== at))) found.push(`the id "${id}" is there twice`);
  const headings = document.querySelectorAll('h1').length;
  if (!document.querySelector('dialog[open]') && headings !== 1) found.push(`${headings} main headings`);
  return found;
}
function unnamed(): string[] {
  const labelsOf = (node: Element) => {
    const isField = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement;
    const labels = isField ? [...(node.labels ?? [])] : [];
    const ids = (node.getAttribute('aria-labelledby') ?? '').split(' ');
    return [...labels, ...ids.map(id => document.getElementById(id))].map(label => label?.textContent ?? '').join('');
  };
  return shown('button, a[href], input:not([type="file"]), textarea, select, [role="option"]')
    .filter(node => !(node.getAttribute('aria-label') || labelsOf(node) || node.textContent)?.trim())
    .map(node => `nobody can tell what this is for: ${nameOf(node)}`);
}
function unfitting(): string[] {
  // Text that does not fit has to end with an ellipsis or scroll, never be cut in the middle of a letter.
  const isCut = (node: Element) =>
    node.scrollWidth > node.clientWidth + 1 &&
    getComputedStyle(node).display !== 'inline' &&
    !node.matches('.cut') &&
    !node.querySelector('.cut, .path');
  // A sentence beside something that leaves no room for it.
  const isSqueezed = (node: Element) => node.clientWidth < 140 && (node.textContent ?? '').trim().length > 60;
  return [
    ...shown('button, .label, h1, h2, h3, p, dt, dd, th, .diff-line > span')
      .filter(isCut)
      .map(node => `its text does not fit: ${nameOf(node)}`),
    ...shown('p, dd, li')
      .filter(isSqueezed)
      .map(node => `it is only ${node.clientWidth} px wide: ${nameOf(node)}`)
  ];
}
// Something else lies over it, so a click would do another thing than it looks like.
function covered(): string[] {
  // On a narrow window the sides lie over the conversation on purpose, and the name of a group stays above its list while it scrolls.
  const above = `.popup, .group-head, .tooltip, .toasts, .to-latest, .veil, dialog${innerWidth < 1200 ? ', .panel, .sidebar' : ''}`;
  const belongs = (node: Element, at: Element) => {
    const layer = at.closest(above);
    return node.contains(at) || at.contains(node) || !!at.closest('label')?.contains(node) || (!!layer && !layer.contains(node));
  };
  return shown('button, a[href], input:not([type="file"]), summary').flatMap(node => {
    const { left, top, width, height } = node.getBoundingClientRect();
    const [x, y] = [left + width / 2, top + height / 2];
    const at = document.elementFromPoint(x, y);
    return at && !belongs(node, at) && !scrolledAway(node, x, y) ? [`${nameOf(at)} covers ${nameOf(node)}`] : [];
  });
}
// Text that is hard to read against what is behind it.
function faint(): string[] {
  const found: string[] = [];
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const seen = new Map<string, number[]>();
  const colour = (text: string) => {
    if (!seen.has(text)) {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = text;
      canvas.fillRect(0, 0, 1, 1);
      seen.set(text, [...canvas.getImageData(0, 0, 1, 1).data]);
    }
    return seen.get(text)!;
  };
  const light = (channels: number[]) =>
    channels
      .slice(0, 3)
      .map(value => value / 255)
      .map(value => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((sum, value, at) => sum + value * [0.2126, 0.7152, 0.0722][at], 0);
  for (const node of shown('*')) {
    if (
      ![...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) ||
      node.closest(':disabled, [aria-disabled="true"], .for-readers, svg')
    ) {
      continue;
    }
    let behind: Element | null = node;
    while (behind && colour(getComputedStyle(behind).backgroundColor)[3] < 255) behind = behind.parentElement;
    const style = getComputedStyle(node);
    const a = light(colour(style.color));
    const b = light(colour(getComputedStyle(behind ?? document.body).backgroundColor));
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < 4.5)
      found.push(
        `contrast ${ratio.toFixed(1)}: <${node.tagName.toLowerCase()} class="${node.getAttribute('class') ?? ''}"> ${(node.textContent ?? '').trim().slice(0, 40)}`
      );
  }
  return found;
}
// What is wrong with a page on any screen, whatever it shows.
export async function faults(page: Page): Promise<string[]> {
  const found = new Set<string>();
  for (const check of [misbuilt, unnamed, unfitting, covered, faint]) {
    const work = `() => { ${helpers.join('\n')}\nreturn (${check})(); }`;
    for (const fault of await page.run<string[], []>(work)) found.add(fault);
  }
  return [...found];
}

interface Look {
  theme: string;
  width: number;
}
// Opens every screen in every look. A file that calls this has a browser and demos of its own, so several files can run at the same time.
export async function checkScreens(looks: Look[]) {
  // Screens that start a task have a demo of their own and take turns. Every open page hears about a task of another one: its message would
  // lie over what is about to be clicked, and its new conversation would move the list under the pointer.
  const [browser, demo, busy] = await Promise.all([openBrowser(), startDemo(), startDemo()]);
  const running = new Set(['decision', 'toolCall', 'question', 'longWord']);
  after(async () => {
    await Promise.all([browser.close(), demo.stop(), busy.stop()]);
  });
  const person = async ({ theme = 'dark', width = 1440 }: Partial<Look> = {}, address = demo.address): Promise<Page> => {
    const page = await browser.page(width, 900);
    await page.before(`localStorage.setItem('theme', '"${theme}"')`);
    await page.open(address);
    return page;
  };
  const names = looks.map(({ theme, width }) => `${theme} ${width} px`).join(', ');
  // Two files open pages at the same time. More pages than processors make each of them slow, and nothing is ready any sooner.
  const concurrency = Math.min(6, Math.max(2, Math.floor(os.availableParallelism() / 2)));
  test(
    `every screen in ${names}: nothing is cut, covered, unnamed, too faint, or wider than the window`,
    { concurrency },
    async context => {
      const check = (name: string, look: Look) =>
        context.test(`${name}, ${look.theme}, ${look.width} px`, async () => {
          const page = await person(look, (running.has(name) ? busy : demo).address);
          await screens[name](page);
          assert.deepEqual([...(await faults(page)), ...page.errors], []);
          // A task that waits for a decision keeps money set aside, and the demo has a limit for a day.
          if (await page.sees('Waiting for your decision')) {
            await page.click('Stop');
            await page.waitGone('Waiting for your decision');
          }
          // Each open page keeps a connection to the app and slows the others down.
          await page.close();
        });
      const inTurn = async () => {
        for (const look of looks) for (const name of running) await check(name, look);
      };
      await Promise.all([
        inTurn(),
        ...looks.flatMap(look =>
          Object.keys(screens)
            .filter(name => !running.has(name))
            .map(name => check(name, look))
        )
      ]);
    }
  );
  return person;
}
