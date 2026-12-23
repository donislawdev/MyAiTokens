// Starts the app on this computer. Nothing else can reach it: it listens on 127.0.0.1 only.
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import manifest from './package.json' with { type: 'json' };
import { appName } from './public/core/brand.ts';
import { createApp } from './src/server/app.ts';
import { systemSafe } from './src/data/key-safe.ts';
import { DataInUse } from './src/data/store.ts';
import { isThisApp, openPage } from './src/server/open-page.ts';
import { readPort } from './src/server/port.ts';
import { errorCode, errorMessage } from './src/values.ts';

const stopWith = (text: string): never => { console.error(`\nThe app could not start.\n${text}\n`); process.exit(1); };
function showsPage(): boolean {
  try { return !parseArgs({ options: { 'no-open': { type: 'boolean' } } }).values['no-open']; }
  catch (error) { return stopWith(`${errorMessage(error)}\nThe only option is --no-open. It starts the app without opening the page.`); }
}
function chosenPort(): number {
  try { return readPort(process.env.PORT, 3210); }
  catch (error) { return stopWith(errorMessage(error)); }
}
const show = showsPage(), port = chosenPort(), address = `http://127.0.0.1:${port}`;

// Whoever starts the app a second time wants to see it, so the page of the first one is shown.
async function alreadyRunning(problem: string): Promise<never> {
  if (!await isThisApp(address)) return stopWith(problem);
  console.log(`\n${appName} is already running at ${address}\n`);
  if (show) await openPage(address);
  process.exit(0);
}

let app;
try { app = createApp({ safe: systemSafe }); }
catch (error) { const problem = errorMessage(error); await (error instanceof DataInUse ? alreadyRunning(problem) : stopWith(problem)); throw error; }
const { server, store } = app;
// The page should already know the saved keys when it opens. A system that asks to be unlocked first does not keep it waiting for long.
const savedKeys = app.openSavedKeys();
await Promise.race([savedKeys, wait(5000, undefined, { ref: false })]);
try { server.listen(port, '127.0.0.1'); await once(server, 'listening'); }
catch (error) {
  store.close();
  await alreadyRunning(errorCode(error) === 'EADDRINUSE' ? `Port ${port} is in use. Set a different PORT in .env.` : errorMessage(error));
}
console.log(`\n${appName} ${manifest.version} is ready at ${address}\nYour conversations and spending records are kept in ${store.file}\nPress Ctrl+C to stop.\n`);
// A key from .env and a saved one never go through the Connect button, so load the models (and their context windows) now.
savedKeys.then(() => app.loadModels()).catch(error => console.warn(`Could not load the model list yet: ${errorMessage(error)}`));
if (show && store.settings().openAtStart) void openPage(address);

for (const event of ['SIGINT', 'SIGTERM']) process.on(event, async () => {
  await app.stop();
  server.close(() => { store.close(); process.exit(0); });
  server.closeAllConnections();
});
