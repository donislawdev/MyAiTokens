// Draws the picture that GitHub and others show when somebody shares a link to this repository. What is on its right side are parts of the
// app itself, taken from the demo while it waits for a decision, so the picture shows what a person will see.
//   node --disable-warning=ExperimentalWarning scripts/social-preview.ts
// .github/social-preview/README.md says what to do with it.
import { statSync } from 'node:fs';
import path from 'node:path';
import { openBrowser } from './browser.ts';
import { startDemo } from './demo.ts';
import { screens } from './screens.ts';

const words = {
  name: 'My AI Tokens',
  badge: 'chat + code',
  first: 'Your key. Your limit.',
  second: 'Every cent in sight.',
  lead: 'Work with Claude, GPT, Gemini, DeepSeek and Grok through your own API keys, and see what each answer cost.',
  points: [
    ['A limit that holds', 'what could go over it is not sent'],
    ['You decide', 'file changes and commands wait for your yes'],
    ['No detours', 'your key goes straight to the provider'],
    ['Compare', 'what the same work costs with other models']
  ],
  foot: 'Free, GPL-3.0 \u00b7 no account, no telemetry \u00b7 Windows, macOS, Linux',
  from: 'The app itself, with example data.'
};
// The size that GitHub asks for. The colours are those of the app.
const look = `
  body { width: 1280px; height: 640px; display: grid; grid-template-columns: 612px 548px; gap: 36px; align-items: center; padding: 0 28px 0 56px; background: radial-gradient(900px 520px at 88% 0%, #2a2566 0%, transparent 70%), radial-gradient(700px 420px at 0% 100%, #1d1b45 0%, transparent 70%), var(--bg); }
  .name { display: flex; align-items: center; gap: 14px; font-size: 27px; font-weight: 600; margin-bottom: 26px; }
  .name img { width: 58px; height: 58px; }
  .name span { font-size: 15px; font-weight: 600; color: var(--link); background: var(--tint); border: 1px solid var(--accent); border-radius: 99px; padding: 3px 12px; }
  h1 { font-size: 57px; line-height: 1.12; letter-spacing: -.02em; font-weight: 800; }
  h1 span { display: block; color: #a99bff; }
  .lead { font-size: 21px; line-height: 1.42; color: var(--soft); margin: 20px 0 20px; max-width: 590px; }
  .points { display: grid; gap: 9px; font-size: 19px; color: var(--soft); }
  .points li { display: flex; align-items: center; gap: 12px; }
  .points li::before { content: ''; width: 9px; height: 9px; border-radius: 50%; background: #f3b13c; flex: none; }
  .points b { color: var(--text); font-weight: 650; }
  .foot { font-size: 16px; color: var(--soft); margin-top: 28px; }
  .app { display: grid; gap: 18px; zoom: 1.12; }
  .app > * { margin: 0; box-shadow: 0 18px 40px #0008; }
  .app .budget { width: 100%; background: var(--surface); }
  .app .diff-lines.numbered { font-size: 11.2px; grid-template-columns: 0 22px 12px 1fr; }
  .app .diff-line > span:first-child { padding: 0; }
  .app .from { box-shadow: none; font-size: 13px; color: var(--faint); }
`;
const demo = await startDemo();
const browser = await openBrowser();
try {
  const page = await browser.page(1360, 850);
  await page.media({ 'prefers-color-scheme': 'dark' });
  await page.open(demo.address);
  await screens.decision(page);
  await page.run(
    (text, css) => {
      const make = (tag: string, name: string, ...inside: (Node | string)[]) => {
        const node = document.createElement(tag);
        if (name) node.className = name;
        node.append(...inside);
        return node;
      };
      const parts = ['.budget', '.card.ask'].map(name => document.querySelector(name)!.cloneNode(true));
      const picture = Object.assign(new Image(), { src: '/icon.svg' });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      document.body.replaceChildren(
        make(
          'main',
          '',
          make('p', 'name', picture, text.name, make('span', '', text.badge)),
          make('h1', '', text.first, make('span', '', text.second)),
          make('p', 'lead', text.lead),
          make('ul', 'points', ...text.points.map(([name, about]) => make('li', '', make('span', '', make('b', '', name), ` - ${about}`)))),
          make('p', 'foot', text.foot)
        ),
        make('aside', 'app', ...parts, make('p', 'from', text.from)),
        ...document.querySelectorAll('.icons')
      );
      return picture.decode();
    },
    words,
    look
  );
  await page.size(1280, 640);
  const cut = await page.run(() =>
    [...document.querySelectorAll('main, main *, aside, aside *')]
      .filter(node => {
        const { top, right, bottom } = node.getBoundingClientRect();
        return top < 0 || right > innerWidth || bottom > innerHeight;
      })
      .map(node => `${node.tagName} ${node.className}`)
  );
  const file = path.join(import.meta.dirname, '..', '.github', 'social-preview', 'social-preview.png');
  await page.picture(file);
  if (cut.length) throw new Error(`These run past the edge of the picture: ${cut.join(', ')}`);
  console.log(`${file}, ${Math.round(statSync(file).size / 1000)} kB of the 1000 that GitHub allows`);
} finally {
  await browser.close();
  await demo.stop();
}
