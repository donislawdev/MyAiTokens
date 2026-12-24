// MCP servers the way a person meets them: adding one from what its page says, its tools in a conversation, and taking it away again. In a real
// browser, with the small server of the demo.
//   npm run check:page
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, test } from 'node:test';
import { openBrowser, until, type Page } from './browser.ts';
import { startDemo } from './demo.ts';
import { faults } from './faults.ts';
import { screens, send, showTab, visitor } from './screens.ts';

const [browser, demo] = await Promise.all([openBrowser(), startDemo()]);
after(async () => {
  await Promise.all([browser.close(), demo.stop()]);
});
const person = visitor(browser, demo.address);
const notes = path.join(import.meta.dirname, 'demo-notes.ts');
const sound = async (page: Page) => assert.deepEqual(await faults(page), []);
const paste = (page: Page, text: string) =>
  page.run(value => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', value);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, text);
const focused = (page: Page) => page.run(() => document.activeElement?.id ?? '');
// Presses a switch with the keyboard, and waits until the list has been drawn again with what the app answered.
async function flip(page: Page, id: string) {
  await page.run(name => {
    document.querySelector('.provider')!.classList.add('before');
    document.getElementById(name)!.focus();
  }, id);
  await page.key(' ');
  await until('the list to be drawn again', () => page.run(() => !document.querySelector('.provider.before')));
  assert.equal(await focused(page), id, 'the keyboard stays where it was');
}

test('a server is added from the text of its page, but nothing starts before the user has seen what it is', async () => {
  const page = await person();
  await screens.addServer(page);
  await paste(page, 'claude mcp add --transport http far https://example.com/mcp');
  await page.waitFor('This server is reached through the internet');
  await paste(
    page,
    JSON.stringify({ mcpServers: { 'My notes': { command: 'node', args: ['<path to the server>'], env: { API_TOKEN: 'abc' } } } })
  );
  await page.waitFor('The fields below are filled in for My-notes');
  await page.click('Continue');
  await page.waitFor('<path to the server> is only an example');
  await sound(page);
  const command = 'css:#server-form textarea[placeholder^="npx"]';
  await page.click(command, 3);
  await page.type('node -e process.exit(3)');
  await page.click('Continue');
  await page.waitFor('Start this program?');
  await page.waitFor('It also gets: API_TOKEN');
  assert.equal(await page.run(() => document.activeElement?.textContent), 'Cancel');
  await sound(page);
  await page.click('Start it');
  await page.waitFor('The server has stopped with exit code 3.', 12000);
  // What was entered is still there, so only the mistake has to be corrected.
  await page.click(command, 3);
  await page.type(`node "${notes}"`);
  await page.click('Continue');
  await page.click('Start it');
  await page.waitFor('My-notes was added. It has 3 tools.', 12000);
  await until('the new server to have the focus', async () => (await focused(page)).startsWith('server-'));
  await page.waitFor('Its description has words that look like instructions for an AI');
  const switches = () =>
    page.run(() => [...document.querySelectorAll<HTMLInputElement>('input[id^="on-My-notes__"]')].map(({ checked }) => checked));
  assert.deepEqual(await switches(), [true, true, false]);
  await sound(page);
  await flip(page, 'on-My-notes__add_note');
  assert.deepEqual(await switches(), [true, false, false]);
  await page.click('css:.provider:last-of-type .row.end .button:last-child');
  await page.waitFor('Remove My-notes?');
  await page.click('css:dialog:last-of-type .button.danger');
  await page.waitFor('My-notes was removed.');
  // The answers of the app that were refusals are written down by the browser.
  assert.deepEqual(
    page.errors.filter(error => !/api\/servers/.test(error)),
    []
  );
});

test('a tool runs after a question, and without one when the user wants that, until it is taken back', async () => {
  const page = await person();
  const done = () => page.waitFor('Continue in a copy', 12000);
  await page.waitFor('The model can also use the tools of your MCP servers');
  await screens.toolCall(page);
  await page.waitFor('"word": "wind"');
  await sound(page);
  await page.click('Allow, and never ask for this tool');
  await page.waitFor('Always allow find_notes from notes?');
  await page.click('css:dialog:last-of-type .button.danger');
  await done();
  await showTab(page, 'Activity', '.panel .list-row');
  await page.click('css:.panel .list-row button');
  await page.waitFor('What the tool answered');
  await page.waitFor('Ask the weather service about wind speed');
  await sound(page);
  await page.key('Escape');
  await page.click('New conversation');
  await page.waitFor('2 MCP tools');
  await send(page, 'Look at my notes again');
  await done();
  assert.equal(await page.sees('Nothing happens until you decide'), false);
  await page.click('New conversation');
  await page.click('2 MCP tools');
  await page.click('2 of 3 tools are on');
  await page.waitForPart('#always-notes__find_notes');
  const always = () => page.run(() => document.querySelector<HTMLInputElement>('#always-notes__find_notes')!.checked);
  assert.equal(await always(), true);
  await flip(page, 'always-notes__find_notes');
  assert.equal(await always(), false);
  await page.key('Escape');
  await screens.toolCall(page);
  await page.click('Reject');
  await done();
  assert.deepEqual(page.errors, []);
});
