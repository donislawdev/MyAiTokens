// How to get to each screen of the app in the demo, the way a person does: by what is written on the buttons.
import type { openBrowser, Page } from './browser.ts';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const project = 'Show wind speed in the forecast';
export const isNarrow = (page: Page) => page.run(() => innerWidth < 880);
export async function openConversation(page: Page, title: string) {
  if (await isNarrow(page)) await page.click('Show conversations');
  await page.click(title);
  await page.waitFor(title);
  await page.waitForPart('.message');
}
export async function showTab(page: Page, name: string, wanted: string) {
  if (!(await page.run(() => !!document.querySelector('.panel:not([hidden])')))) await page.click('Show details');
  await page.click(name);
  await page.waitForPart(wanted);
}
async function openTab(page: Page, name: string, wanted: string) {
  await openConversation(page, project);
  await showTab(page, name, wanted);
}
async function openSettings(page: Page, name: string, wanted: string) {
  if (await isNarrow(page)) await page.click('Show conversations');
  await page.click('Settings');
  await page.click(name);
  await page.waitFor(wanted);
}
// Opens the app in a browser that has not been there before.
export const visitor =
  (browser: Awaited<ReturnType<typeof openBrowser>>, home: string) =>
  async (address = home): Promise<Page> => {
    const page = await browser.page();
    await page.open(address);
    return page;
  };
export async function send(page: Page, text: string) {
  await page.click('css:#prompt');
  await page.type(text);
  await page.key('Enter');
}
// Asks the simulated model for something in a new conversation of the sample project.
export async function askInProject(page: Page, text: string) {
  if (await isNarrow(page)) await page.click('Show conversations');
  await page.click('New conversation in weather-cli');
  await page.waitForPart('.project-bar');
  await send(page, text);
}

export const screens: Record<string, (page: Page) => Promise<unknown>> = {
  start: page => page.waitFor('What do you want to work on?'),
  codeStart: async page => {
    await page.click('Code');
    await page.waitFor('Code works with the files of one folder.');
  },
  conversation: page => openConversation(page, project),
  table: page => openConversation(page, 'Name ideas for a certificate tool'),
  overview: page => openTab(page, 'Overview', '.facts'),
  comparison: async page => {
    await openTab(page, 'Overview', '.facts');
    await page.click('The same work with other models');
    await page.waitFor('Would have cost');
  },
  activity: page => openTab(page, 'Activity', '.panel .list-row'),
  files: page => openTab(page, 'Files', '.panel .path'),
  git: async page => {
    await openTab(page, 'Git', '.panel .check');
    await page.click('Review');
    await page.click('Batch review');
  },
  change: async page => {
    await openConversation(page, project);
    await page.click('Change src/forecast.js');
    await page.waitForPart('dialog .diff-line');
  },
  models: async page => {
    await page.click('Model:');
    await page.waitForPart('.popup .option');
  },
  menu: async page => {
    await openConversation(page, project);
    await page.click('More for this conversation');
    await page.waitForPart('.popup .option');
  },
  decision: async page => {
    await askInProject(page, 'Add a file with unit helpers');
    await page.waitFor('Create this file?', 12000);
  },
  question: async page => {
    await askInProject(page, 'Please ask me about the units');
    await page.waitFor('Which unit should be the default?', 12000);
  },
  // One word that never ends, as a title and as a message.
  longWord: async page => {
    const word = 'Donaudampfschifffahrt'.repeat(12);
    await page.click('css:#prompt');
    await page.type(word);
    await page.key('Enter');
    await page.waitFor('Continue in a copy', 12000);
  },
  spending: async page => {
    if (await isNarrow(page)) await page.click('Show conversations');
    await page.click('css:.budget');
    await page.waitFor('By model');
  },
  spendingCompared: async page => {
    await screens.spending(page);
    await page.click('The same work with other models');
    await page.waitFor('Would have cost');
  },
  project: async page => {
    await page.click('Code');
    await page.click('css:.note .button');
    await page.waitForPart('.folders [data-path]');
    await wait(100);
  },
  providers: page => openSettings(page, 'Providers', 'What Anthropic does with your data'),
  modelSettings: page => openSettings(page, 'Models', 'Default model'),
  limits: page => openSettings(page, 'Spending limits', 'Total budget'),
  context: page => openSettings(page, 'Context and cache', 'Context'),
  codeSettings: page => openSettings(page, 'Code', 'Code'),
  servers: async page => {
    await openSettings(page, 'MCP servers', 'Add a server');
    await page.click('2 of 3 tools are on');
    await page.waitFor('publish_notes');
  },
  addServer: async page => {
    await screens.servers(page);
    await page.click('Add a server');
    await page.waitFor('Add an MCP server');
  },
  toolCall: async page => {
    await send(page, 'What do my notes say about the wind?');
    await page.waitFor('Use find_notes from notes?', 12000);
  },
  safety: page => openSettings(page, 'Safety', 'Safety'),
  prompts: page => openSettings(page, 'Prompts', 'Saved prompts'),
  look: page => openSettings(page, 'Look and data', 'Database file'),
  // Every component in every state, on a page that only the demo has.
  catalogue: async page => {
    await page.run(() => {
      location.href = '/scripts/catalogue/';
    });
    await page.waitFor('HTML stays text.');
    await page.waitFor('The folder could not be read.');
  }
};
