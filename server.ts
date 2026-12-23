// Starts the app on this computer. Nothing else can reach it: it listens on 127.0.0.1 only.
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import manifest from './package.json' with { type: 'json' };
import { appName } from './public/core/brand.ts';
import { createApp } from './src/server/app.ts';
import { systemSafe } from './src/server/key-safe.ts';
import { DataInUse } from './src/data/store.ts';
import { isFromDock, terminalPath } from './src/project/terminal-path.ts';
import { openPage, runningVersion } from './src/server/open-page.ts';
import { portsToTry } from './src/server/port.ts';
import { errorCode, errorMessage } from './src/values.ts';

const stopWith = (text: string): never => {
  console.error(`\nThe app could not start.\n${text}\n`);
  process.exit(1);
};
function showsPage(): boolean {
  try {
    return !parseArgs({ options: { 'no-open': { type: 'boolean' } } }).values['no-open'];
  } catch (error) {
    return stopWith(`${errorMessage(error)}\nThe only option is --no-open. It starts the app without opening the page.`);
  }
}
function chosenPorts(): number[] {
  try {
    return portsToTry(process.env.PORT, 3210);
  } catch (error) {
    return stopWith(errorMessage(error));
  }
}
const show = showsPage();
const ports = chosenPorts();
const at = (port: number) => `http://127.0.0.1:${port}`;

// Whoever starts the app a second time wants to see it, so the page of the first one is shown.
async function alreadyRunning(problem: string): Promise<never> {
  const answers = await Promise.all(ports.map(async port => ({ address: at(port), version: await runningVersion(at(port)) })));
  const found = answers.find(({ version }) => version);
  if (!found) return stopWith(problem);
  // After an update the old one can still be running, with work that nobody should lose by surprise.
  if (found.version !== manifest.version) {
    return stopWith(
      `Version ${found.version} is still running at ${found.address}\nTo use version ${manifest.version}, close the old one and start the app again.`
    );
  }
  console.log(`\n${appName} is already running at ${found.address}\n`);
  if (show) await openPage(found.address);
  process.exit(0);
}

let app;
try {
  app = createApp({ safe: systemSafe });
} catch (error) {
  const problem = errorMessage(error);
  await (error instanceof DataInUse ? alreadyRunning(problem) : stopWith(problem));
  throw error;
}
const { server, store } = app;
// The page should already know the saved keys when it opens. A system that asks to be unlocked first does not keep it waiting for long.
const savedKeys = app.openSavedKeys();
const programs = isFromDock()
  ? terminalPath().then(found => {
      process.env.PATH = found ?? process.env.PATH;
    })
  : undefined;
await Promise.race([Promise.all([savedKeys, programs]), wait(5000, undefined, { ref: false })]);
let address = '';
for (const port of ports) {
  try {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    address = at(port);
    break;
  } catch (error) {
    const taken = errorCode(error) === 'EADDRINUSE';
    if (taken && port !== ports.at(-1)) continue;
    store.close();
    await alreadyRunning(
      taken
        ? `${ports.length > 1 ? `The ports from ${ports[0]} to ${port} are` : `Port ${port} is`} in use. Set a different PORT in .env.`
        : errorMessage(error)
    );
  }
}
console.log(
  `\n${appName} ${manifest.version} is ready at ${address}\nYour conversations and spending records are kept in ${store.file}\nThe app runs as long as this window is open. To stop it, close the window or press Ctrl+C.\n`
);
// A key from .env and a saved one never go through the Connect button, so load the models (and their context windows) now.
savedKeys.then(() => app.loadModels()).catch(error => console.warn(`Could not load the model list yet: ${errorMessage(error)}`));
if (show && store.settings().openAtStart) void openPage(address);

// SIGHUP: the window it runs in was closed.
for (const event of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(event, async () => {
    await app.stop();
    server.close(() => {
      store.close();
      process.exit(0);
    });
    server.closeAllConnections();
  });
}
