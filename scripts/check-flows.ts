// Uses the app the way a person does, in the Microsoft Edge or Google Chrome that is already installed, with the simulated providers of the
// demo.
//   npm run check:page
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { projectPage, supportPage } from '../public/core/brand.ts';
import { openBrowser, until, type Page } from './browser.ts';
import { startDemo } from './demo.ts';
import { faults } from './faults.ts';
import { askInProject, isNarrow, openConversation, screens } from './screens.ts';

const [browser, demo] = await Promise.all([openBrowser(), startDemo()]);
after(async () => {
  await Promise.all([browser.close(), demo.stop()]);
});
async function person({ address } = demo): Promise<Page> {
  const page = await browser.page();
  await page.open(address);
  return page;
}

const send = async (page: Page, text: string) => {
  await page.click('css:#prompt');
  await page.type(text);
  await page.key('Enter');
};
test('a conversation: the answer arrives, it is still there after a reload, and what a model writes never becomes a part of the page', async () => {
  const page = await person();
  await send(page, 'Say something unsafe');
  await page.waitFor('onerror', 12000);
  assert.equal(await page.run(() => document.querySelectorAll('.prose img, .prose script, .prose iframe').length), 0);
  await page.waitGone('Stop');
  assert.match(await page.run(() => location.hash), /^#\/[\w-]{36}$/);
  await page.reload();
  await page.waitFor('onerror');
  assert.equal(await page.run(() => (globalThis as { hacked?: boolean }).hacked), undefined);
  assert.deepEqual(page.errors, []);
});

test('a browser that comes online while the page is starting does not make it ask the server too early', async () => {
  const page = await browser.page();
  await page.before(
    `const send = fetch; fetch = (...request) => { if (String(request[0]).includes('bootstrap')) { dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')); } return send(...request); };`
  );
  await page.open(demo.address);
  assert.equal(await page.run(() => fetch('/api/state').then(answer => answer.status)), 200);
  assert.deepEqual(page.errors, []);
});

test('nothing is written before the approval, the file is there after it, and undoing takes it away', async () => {
  const page = await person();
  const file = path.join(demo.project, 'src', 'units.js');
  const exists = () =>
    fs.access(file).then(
      () => true,
      () => false
    );
  await askInProject(page, 'Add a file with unit helpers');
  await page.waitFor('Create this file?', 12000);
  assert.equal(await exists(), false);
  await page.click('Reject');
  await page.waitGone('Create this file?');
  await page.waitGone('Stop', 12000);
  assert.equal(await exists(), false);
  await send(page, 'Add the file after all');
  await page.waitFor('Create this file?', 12000);
  await page.click('Create');
  await page.waitGone('Stop', 12000);
  assert.match(await fs.readFile(file, 'utf8'), /toFahrenheit/);
  await page.click('Undo');
  await page.click('Undo');
  await until('the file to be gone', async () => !(await exists()));
  assert.deepEqual(page.errors, []);
});

test('one text replaced in many files is one question, and one button saves all of them', async () => {
  const page = await person();
  const names = ['forecast.js', 'index.js'];
  const contents = () => Promise.all(names.map(name => fs.readFile(path.join(demo.project, 'src', name), 'utf8')));
  const before = await contents();
  await askInProject(page, 'Please rename the function');
  await page.waitFor('Replace this text in 2 files?', 12000);
  assert.equal(await page.run(() => document.querySelectorAll('.ask').length), 1);
  assert.deepEqual(await contents(), before);
  await page.click('Save all 2 files');
  await page.waitGone('Stop', 12000);
  for (const text of await contents()) assert.match(text, /\bdailySummary\b/);
  await page.click('Undo all');
  await page.click('Undo all');
  await until('both files to be as before', async () => (await contents()).join() === before.join());
  assert.deepEqual(page.errors, []);
});

test('a command runs only after its approval, and its output is there to read', async () => {
  const page = await person();
  await askInProject(page, 'Run the command with the tests');
  await page.waitFor('Run the tests of the project.', 12000);
  await page.click('Run');
  await page.waitGone('Stop', 20000);
  if (await isNarrow(page)) await page.click('Show details');
  await page.click('Activity');
  await page.click('css:.panel .list-row button');
  await page.waitFor('Ended with code 0');
  assert.deepEqual(page.errors, []);
});

test('an answer can be stopped right after it was asked for, and the next message is not lost', async () => {
  const page = await person();
  await send(page, 'Think slow about this');
  // At once, before the server has even answered that the task started. It must not go on in secret.
  await page.click('Stop');
  await page.click('css:#prompt');
  await page.type('The next one');
  await until('the task to be over', () => page.run(() => !document.querySelector('.live')), 6000);
  assert.equal(
    await page.run(() =>
      fetch('/api/state')
        .then(answer => answer.json())
        .then(state => state.activeSessions.length)
    ),
    0
  );
  assert.equal(await page.run(() => document.querySelector<HTMLTextAreaElement>('#prompt')!.value), 'The next one');
  assert.deepEqual(page.errors, []);
});

test('what is typed while a message is still on its way stays, and a message that could not be sent comes back in front of it', async () => {
  const page = await browser.page();
  const box = () => page.run(() => document.querySelector<HTMLTextAreaElement>('#prompt')!.value);
  await page.before(
    `const ask = fetch; fetch = async (...request) => { if (!String(request[0]).endsWith('/run')) return ask(...request); await new Promise(resolve => { globalThis.letGo = resolve; }); if (globalThis.refuse) throw new TypeError('Failed to fetch'); return ask(...request); };`
  );
  await page.open(demo.address);
  const onItsWay = () => until('the message to be on its way', () => page.run(() => 'letGo' in globalThis));
  const letGo = (refuse: boolean) =>
    page.run(refused => {
      const held = globalThis as { letGo?: () => void; refuse?: boolean };
      held.refuse = refused;
      held.letGo?.();
      delete held.letGo;
    }, refuse);
  await send(page, 'The first one');
  await onItsWay();
  assert.equal(await box(), '');
  await page.type('The next one');
  await letGo(false);
  await page.waitGone('Stop', 12000);
  assert.equal(await box(), 'The next one');
  await page.key('Enter');
  await onItsWay();
  await page.type('And one more');
  await letGo(true);
  await until('the message to come back', async () => (await box()).startsWith('The next one'));
  assert.equal(await box(), 'The next one\n\nAnd one more');
});

test('GitHub and Donate lead to the page of the app and to the support page, in a new tab', async () => {
  const page = await person();
  const links = await page.run(() =>
    [...document.querySelectorAll<HTMLAnchorElement>('.sidebar-links a')].map(({ textContent, href, target, rel }) => [
      textContent,
      href,
      target,
      rel
    ])
  );
  assert.deepEqual(links, [
    ['GitHub', projectPage, '_blank', 'noopener noreferrer'],
    ['Donate', supportPage, '_blank', 'noopener noreferrer']
  ]);
});

test('a wrong key is refused with a reason, a good one brings its models, and a limit is kept', async () => {
  const page = await person();
  const field = 'css:.provider:has(.button.main) input[type="password"]';
  await screens.providers(page);
  await page.click(field);
  await page.type('wrong-key-for-the-check');
  await page.key('Enter');
  await page.waitFor('The API key is not valid');
  await page.click(field, 3);
  await page.type('good-key-for-the-check');
  await page.key('Enter');
  const connected = (count: number) =>
    until(`${count} providers to be connected`, () =>
      page.run(() => [...document.querySelectorAll('.provider .label.good')].length).then(found => found === count)
    );
  await connected(4);
  // The switch was on, so the key is saved. Turning it off keeps the key only until the app is closed. The server knows it before the page has
  // drawn the card again, and a click in between would meet a card that is just being replaced.
  const saved = () =>
    page.run(() =>
      fetch('/api/state')
        .then(answer => answer.json())
        .then(state => state.providers.filter(provider => provider.keySource === 'safe').length)
    );
  assert.equal(await saved(), 1);
  await page.run(() => document.querySelector('.provider:has(.label.good) .provider-saved')?.classList.add('before'));
  await page.click('css:.provider:has(.label.good) .provider-saved .switch');
  await until('the card to be drawn again', () => page.run(() => !document.querySelector('.provider-saved.before')));
  assert.equal(await saved(), 0);
  // Saved again, while the page still waits to hear about it: a saved key is never removed without a question.
  await page.run(() => {
    const send = globalThis.fetch;
    globalThis.fetch = async (address, options) => {
      if (address === '/api/state') {
        await new Promise<void>(resolve => Object.assign(globalThis, { goOn: resolve }));
        globalThis.fetch = send;
      }
      return send(address, options);
    };
  });
  await page.click('css:.provider:has(.label.good) .provider-saved .switch');
  await until('the page to ask what is new', () => page.run(() => 'goOn' in globalThis));
  await page.click('css:.provider:has(.provider-saved input:checked):has(.label.good) .button.plain');
  await page.waitFor('Remove the saved key of');
  await page.run(() => (globalThis as unknown as { goOn: () => void }).goOn());
  await page.click('css:dialog:last-of-type .button.danger');
  await connected(3);
  assert.equal(await saved(), 0);
  await page.click('Spending limits');
  await page.waitFor('Total budget');
  await page.click('css:.unit input', 3);
  await page.type('12,5');
  await page.click('Save changes');
  await page.waitFor('of your $12.50 budget');
  // The refused key is an answer with an error status, which the browser writes down. Nothing else may be there.
  assert.deepEqual(
    page.errors.filter(error => !/api\/connection/.test(error)),
    []
  );
});

test('when a limit stops a message, one click sends it in a way that fits', async context => {
  // A demo of its own, because a limit counts for every conversation.
  const own = await startDemo();
  context.after(() => own.stop());
  const page = await person(own);
  await page.run(async () => {
    const { csrf } = await fetch('/api/bootstrap').then(answer => answer.json());
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ turnLimit: 0.3 })
    });
  });
  await send(page, 'What is a regular expression?');
  await page.waitFor('Not sent: this request could cost up to');
  await page.waitFor('Claude Haiku 5.5, up to');
  await page.click('Shorter answer, up to');
  await page.waitGone('Not sent:');
  await until(
    'the answer',
    () => page.run(() => !!document.querySelector('.message:not(.mine) .prose') && !document.querySelector('.live')),
    12000
  );
  assert.equal(await page.run(() => document.querySelectorAll('.message.mine').length), 1, 'the message is there once');
  assert.deepEqual(page.errors, []);
});

test('somebody who starts the app for the first time finds out what is missing, and loses nothing on the way to the first answer', async context => {
  const own = await startDemo({ first: true });
  context.after(() => own.stop());
  const page = await person(own);
  const typed = () => page.run(() => document.querySelector<HTMLTextAreaElement>('#prompt')!.value);
  const sound = async () => assert.deepEqual(await page.run(faults), []);
  // An amount that is "left" would look like money that somebody has here.
  await page.waitFor('Connect a provider to begin');
  await page.waitFor('Limit $20.00');
  await page.waitFor('Connect a provider before you send');
  assert.equal(await page.sees('left'), false);
  assert.equal(await page.run(() => !!document.querySelector('.panel:not([hidden])')), false);
  await sound();
  // An example belongs to its kind of conversation. What somebody wrote does not go away, whatever is clicked.
  await page.click('Plan a project');
  await until('the example', async () => /plan a small project/.test(await typed()));
  await page.click('Code');
  await page.waitFor('Which project do you want to work on?');
  assert.equal(await typed(), '');
  await sound();
  await page.click('css:#prompt');
  await page.type('My own words');
  await page.click('Chat');
  await page.waitFor('What do you want to work on?');
  await page.click('Solve a problem');
  await until('both texts', async () => (await typed()).startsWith('My own words\n\nHelp me debug'));
  await page.click('css:#prompt');
  await page.key('Enter');
  await page.waitFor('Your message stays in the box');
  await page.waitFor('What is an API key?');
  assert.equal(await page.sees('Save changes'), false);
  await until('the key field to have the focus', () => page.run(() => document.activeElement?.id === 'key-anthropic'));
  await sound();
  await page.type('good-key-for-the-check');
  await page.key('Enter');
  await page.waitFor('Disconnect');
  await page.key('Escape');
  await page.waitFor('Sent straight to Anthropic with your key');
  assert.match(await typed(), /^My own words/);
  await page.click('Estimate the cost');
  await page.waitFor('About 15.5K tokens: ');
  await page.click('css:#prompt');
  await page.key('Enter');
  await page.waitFor('Here is a short answer', 12000);
  await page.waitFor('Cost of this conversation');
  await page.waitFor('of your $20.00 budget');
  assert.deepEqual(page.errors, []);
});

test('somebody without any key connects a program on this computer, and pays nothing', async context => {
  const own = await startDemo({ first: true });
  context.after(() => own.stop());
  const page = await person(own);
  await page.click('Connect a provider');
  await page.waitFor('Models on this computer');
  // Only the middle part of the window scrolls.
  assert.equal(
    await page.run(() => document.querySelector('dialog[open]')!.scrollHeight - document.querySelector('dialog[open]')!.clientHeight),
    0
  );
  await page.click('css:#port-lmstudio');
  await page.key('Enter');
  await page.waitFor('Could not reach LM Studio. Start LM Studio on this computer');
  await page.click('css:#port-ollama');
  await page.key('Enter');
  await page.waitFor('2 models can be used.');
  await page.waitFor('Room for a conversation');
  assert.deepEqual(await page.run(faults), []);
  await page.key('Escape');
  await page.waitFor('Ollama answers on this computer.');
  await send(page, 'What is a regular expression?');
  await page.waitFor('Here is a short answer', 12000);
  await page.waitFor('Cost of this conversation');
  await page.waitFor('$0.00');
  assert.equal(await page.sees('Estimate the cost'), false);
  // The program that does not run is the only thing that went wrong.
  assert.deepEqual(
    page.errors.filter(error => !/api\/connection/.test(error)),
    []
  );
});

test('after a refusal, one click asks another model and keeps everything', async () => {
  const page = await person();
  await send(page, 'Please refuse late this time');
  await page.waitFor('declined this request');
  await page.click('Ask Claude Sonnet 5.5');
  await page.waitFor('Here is a short answer', 12000);
  assert.equal(await page.run(() => document.querySelectorAll('.message.mine').length), 1, 'the message is there once');
  // The refusal stays where it was, without its buttons, and the conversation goes on with the model that answered.
  assert.ok(await page.sees('declined this request'));
  assert.ok(!(await page.sees('Ask Claude')));
  assert.ok(await page.run(() => !!document.querySelector('.composer-options')?.textContent?.includes('Claude Sonnet 5.5')));
  assert.deepEqual(page.errors, []);
});

test('a conversation opens at its end, whatever the size of the window', async () => {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
    [1000, 500]
  ]) {
    const page = await person();
    await page.size(width, height);
    await openConversation(page, 'Show wind speed in the forecast');
    await until('the end of the conversation', () =>
      page.run(() => {
        const node = document.querySelector('.scroller')!;
        return node.scrollTop > 0 && node.scrollHeight - node.scrollTop - node.clientHeight < 2;
      })
    );
  }
});

test('a file that cannot be used is refused with a reason, and the good ones stay', async () => {
  const page = await person();
  const drop = (name: string, bytes: number[], type = '') =>
    page.run(
      (name, bytes, type) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], name, { type }));
        document.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true }));
        const cue = document.querySelector('.composer-drop')!.checkVisibility();
        document.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
        return cue;
      },
      name,
      bytes,
      type
    );
  assert.equal(await drop('notes.txt', [104, 105]), true, 'while a file is over the page, it says where it goes');
  await page.waitFor('notes.txt');
  for (const [name, bytes, why] of [
    ['broken.txt', [0xff, 0xfe, 0, 1], 'broken.txt'],
    ['.env', [65], '.env']
  ] as const) {
    await drop(name, [...bytes]);
    await until(`why ${name} is refused`, () =>
      page.run(text => [...document.querySelectorAll('.toast.bad')].some(node => node.textContent!.includes(text)), why)
    );
  }
  assert.deepEqual(
    await page.run(() => [...document.querySelectorAll('.attachments .attachment')].map(node => node.textContent!.includes('notes.txt'))),
    [true]
  );
  // An image that is cut off: only the server can tell, and it says so instead of paying for a request that fails.
  await drop('photo.png', [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0], 'image/png');
  await page.click('css:#prompt');
  await page.type('What is this?');
  await page.key('Enter');
  await page.waitFor('photo.png');
  await until('the reason', () => page.run(() => !!document.querySelector('.thread .note.bad')));
  assert.equal(
    await page.run(() => document.querySelector<HTMLTextAreaElement>('#prompt')!.value),
    'What is this?',
    'the message is not lost'
  );
  // A damaged export of a conversation.
  await page.run(() => {
    const data = new DataTransfer();
    data.items.add(new File(['{"broken'], 'conversation.json'));
    const input = document.querySelector<HTMLInputElement>('.sidebar input[type="file"]')!;
    input.files = data.files;
    input.dispatchEvent(new Event('change'));
  });
  await page.waitFor('not a conversation');
});

test('the keyboard is enough: a new conversation, a dialog that gives the focus back, a list of choices, and a theme that stays', async () => {
  const page = await person();
  const focused = () =>
    page.run(
      () =>
        document.activeElement?.id ||
        (document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim()
    );
  await openConversation(page, 'Name ideas for a certificate tool');
  await page.run(() => {
    (document.activeElement as HTMLElement).blur();
  });
  await page.key('n');
  await page.waitFor('What do you want to work on?');
  await until('the message box to have the focus', async () => (await focused()) === 'prompt');
  await page.run(() => {
    [...document.querySelectorAll('button')].find(node => node.textContent?.trim() === 'Settings')!.focus();
  });
  await page.key('Enter');
  await page.waitFor('Look and data');
  await page.click('Look and data');
  await page.click('Dusk');
  assert.equal(await page.run(() => document.documentElement.dataset.theme), 'dusk');
  await page.key('Escape');
  await until('the dialog to be closed', () => page.run(() => !document.querySelector('dialog[open]')));
  assert.equal(await focused(), 'Settings');
  await page.run(() => {
    document.querySelector<HTMLElement>('.chooser.model')!.focus();
  });
  await page.key('Enter');
  await page.type('haiku 5.5');
  await page.key('Enter');
  await page.waitFor('Claude Haiku 5.5');
  await page.reload();
  await page.waitFor('Claude Haiku 5.5');
  assert.equal(await page.run(() => document.documentElement.dataset.theme), 'dusk');
  assert.deepEqual(page.errors, []);
});

test('the list of conversations does not move under the pointer, and shows the new order when the pointer has left', async () => {
  const page = await person();
  const titles = () => page.run(() => [...document.querySelectorAll('.conversation-title')].map(node => node.textContent));
  const last = (await titles()).at(-1) ?? '';
  await openConversation(page, last);
  const before = await titles();
  // The new order arrives right after the message has gone, so the pointer has to be there first. A click on the message field would take it away.
  await page.hover('css:.conversation:not(.open) .conversation-open');
  await page.run(() => document.querySelector<HTMLElement>('#prompt')?.focus());
  await page.type('And one more thing');
  await page.key('Enter');
  await page.waitFor('Stop');
  await page.waitGone('Stop', 12000);
  await until('the answer to be paid for', async () => (await page.run(() => document.querySelectorAll('.live-dot').length)) === 0);
  assert.deepEqual(await titles(), before);
  await page.hover('css:#prompt');
  await until('the new order', async () => JSON.stringify(await titles()) !== JSON.stringify(before));
  assert.deepEqual(page.errors, []);
});
