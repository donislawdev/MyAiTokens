// The start of the app on a phone. The app around it starts this file as a program of its own and talks to it over its input and output, which
// no other app can read. The first line of the input says where the data is and carries the key of the saved keys. The answer is one line with
// the address of the page and the cookie that opens it. When the input ends, the app around it is gone, and this one ends too.
import path from 'node:path';
import { createInterface } from 'node:readline';
import { errorMessage, isObject, isText } from '../values.ts';
import { createApp } from './app.ts';
import { androidSafe } from './key-safe.ts';
import { listenAnywhere } from './port.ts';

function readStart(line: string): { folder: string; key: Buffer } {
  let given: unknown;
  try {
    given = JSON.parse(line);
  } catch {
    /* The message below says it. It never repeats the line, because there is a key in it. */
  }
  if (!isObject(given) || !isText(given.folder) || !path.isAbsolute(given.folder) || !isText(given.key)) {
    throw new Error('The first line has to name the folder of the data and the key of the saved keys.');
  }
  const key = Buffer.from(given.key, 'base64');
  if (key.length !== 32) throw new Error('The key of the saved keys has to be 32 bytes long.');
  return { folder: given.folder, key };
}

const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
try {
  const { value = '' } = await lines.next();
  const { folder, key } = readStart(value);
  const app = createApp({ dataDir: folder, environment: {}, device: 'phone', safe: place => androidSafe(place, key) });
  input.once('close', async () => {
    await app.end();
    process.exit(0);
  });
  await app.openSavedKeys();
  const port = await listenAnywhere(app.server);
  console.log(JSON.stringify({ address: `http://127.0.0.1:${port}`, cookie: app.cookie() }));
  // A provider that does not answer is no reason to keep the page waiting. The page asks again and says what is wrong.
  app.loadModels().catch(() => {});
} catch (error) {
  console.error(errorMessage(error));
  process.exit(1);
}
