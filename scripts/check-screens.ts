// Looks at every screen of the app in the Microsoft Edge or Google Chrome that is already installed, with the simulated providers of the demo.
// Narrow windows are in check-narrow.ts, which runs at the same time.
//   npm run check:page
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkScreens, faults } from './faults.ts';

const person = await checkScreens([
  { theme: 'dark', width: 1440 },
  { theme: 'light', width: 1440 },
  { theme: 'dusk', width: 1440 }
]);

test('the check finds each kind of fault that it looks for', async () => {
  const page = await person();
  assert.deepEqual(await faults(page), []);
  await page.run(() => {
    const box = document.createElement('div');
    box.innerHTML =
      '<button id="prompt"></button><h1>Second</h1><p id="faint">Too faint</p><p id="thin">A sentence that is long enough to become a tall and thin tower of single words</p><button class="button" id="narrow">A label that is much longer than its button</button><div id="wide"></div><button id="under">Under</button><div id="over">Over</div>';
    document.body.append(box);
    Object.assign(document.getElementById('faint')!.style, { color: '#555', background: '#444' });
    document.getElementById('thin')!.style.width = '60px';
    Object.assign(document.getElementById('narrow')!.style, { width: '40px', overflow: 'hidden' });
    Object.assign(document.getElementById('wide')!.style, { width: '3000px', height: '1px' });
    Object.assign(document.getElementById('under')!.style, { position: 'fixed', top: '10px', left: '600px' });
    Object.assign(document.getElementById('over')!.style, { position: 'fixed', top: '0', left: '590px', width: '200px', height: '60px' });
    document.documentElement.style.overflow = 'visible';
    document.body.style.overflow = 'visible';
  });
  const found = (await faults(page)).join('\n');
  for (const kind of [
    /wider than the window/,
    /"prompt" is there twice/,
    /2 main headings/,
    /nobody can tell/,
    /does not fit/,
    /only 60 px wide/,
    /contrast 1\.\d: .*Too faint/,
    /id="over".* covers .*id="under"/
  ]) {
    assert.match(found, kind);
  }
});
