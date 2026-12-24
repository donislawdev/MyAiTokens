// Getting to the first answer: a key, a program on this computer, the limits on spending, and somebody who has none of it yet. In a real
// browser, with the simulated providers of the demo.
//   npm run check:page
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { openBrowser, until } from './browser.ts';
import { startDemo } from './demo.ts';
import { faults } from './faults.ts';
import { screens, send, visitor } from './screens.ts';

const [browser, demo] = await Promise.all([openBrowser(), startDemo()]);
after(async () => {
  await Promise.all([browser.close(), demo.stop()]);
});
const person = visitor(browser, demo.address);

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
  const page = await person(own.address);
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
  const page = await person(own.address);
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
  const page = await person(own.address);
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
  await page.run(() => document.querySelector<HTMLInputElement>('#port-ollama')!.select());
  await page.type('abc');
  await page.key('Enter');
  await page.waitFor('Enter a port from 1 to 65535.');
  await page.run(() => document.querySelector<HTMLInputElement>('#port-ollama')!.select());
  await page.type('11434');
  await page.key('Enter');
  await page.waitFor('2 models can be used.');
  await page.waitFor('Room for a conversation');
  assert.deepEqual(await page.run(faults), []);
  await page.key('Escape');
  await page.waitFor('Ollama answers on this computer.');
  await page.click('Model:');
  await page.waitFor('only for Chat');
  assert.equal(await page.sees('Prices are for a million tokens'), false, 'no model on the list has a price');
  await page.key('Escape');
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
