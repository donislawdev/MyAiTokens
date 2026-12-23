// Starts the app on this computer. Nothing else can reach it: it listens on 127.0.0.1 only.
import manifest from './package.json' with { type: 'json' };
import { appName } from './public/core/brand.ts';
import { createApp } from './src/server/app.ts';
import { readPort } from './src/server/port.ts';
import { errorCode, errorMessage } from './src/values.ts';

let port: number, app;
try { port = readPort(process.env.PORT, 3210); app = createApp(); }
catch (error) { console.error(`\nThe app could not start.\n${errorMessage(error)}\n`); process.exit(1); }
app.server.on('error', error => {
  console.error(errorCode(error) === 'EADDRINUSE' ? `Port ${port} is in use. Set a different PORT in .env.` : error.message);
  process.exitCode = 1; app.store.close();
});
app.server.listen(port, '127.0.0.1', () => {
  console.log(`\n${appName} ${manifest.version} is ready at http://127.0.0.1:${port}\nYour conversations and spending records are kept in ${app.store.file}\nPress Ctrl+C to stop.\n`);
  // A key from .env never goes through the Connect button, so load the models (and their context windows) now.
  app.loadModels().catch(error => console.warn(`Could not load the model list yet: ${errorMessage(error)}`));
});
for (const event of ['SIGINT', 'SIGTERM']) process.on(event, async () => {
  await app.stop();
  app.server.close(() => { app.store.close(); process.exit(0); });
  app.server.closeAllConnections();
});
