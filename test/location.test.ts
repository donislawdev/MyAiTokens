// Where the conversations are kept. A wrong answer looks to the user as if all of them were gone.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { appName } from '../public/core/brand.ts';
import { dataFolder, databaseFile } from '../src/data/location.ts';
import { beforeCleanup, fixture, openStore } from './support/app.ts';
import { fuzz } from './support/random.ts';

const nothing = () => false;
test('the data is in the usual folder of each system', () => {
  const folder = (platform: NodeJS.Platform, home: string, environment = {}) =>
    dataFolder(`${home}/app`, { platform, home, environment, exists: nothing });
  for (const [platform, home, environment, expected] of [
    ['win32', 'C:\\Users\\Ann', { LOCALAPPDATA: 'D:\\Data' }, 'D:\\Data\\my-ai-tokens'],
    ['win32', 'C:\\Users\\Ann', {}, 'C:\\Users\\Ann\\AppData\\Local\\my-ai-tokens'],
    ['darwin', '/Users/ann', { XDG_DATA_HOME: '/elsewhere' }, '/Users/ann/Library/Application Support/my-ai-tokens'],
    ['linux', '/home/ann', {}, '/home/ann/.local/share/my-ai-tokens'],
    ['linux', '/home/ann', { XDG_DATA_HOME: '/data' }, '/data/my-ai-tokens'],
    ['linux', '/home/ann', { XDG_DATA_HOME: '' }, '/home/ann/.local/share/my-ai-tokens'],
    ['freebsd', '/home/ann', {}, '/home/ann/.local/share/my-ai-tokens']
  ] as const) {
    assert.equal(folder(platform, home, environment), expected);
  }
});

test('whatever the environment holds, the folder does not depend on where the app is started from', () =>
  fuzz(random => {
    const value = Array.from({ length: random.between(0, 12) }, () => random.pick([...'/\\:.~ aC%$', '..', '\0', 'ż'])).join('');
    const platform = random.pick(['win32', 'linux', 'darwin'] as const);
    const windows = platform === 'win32';
    const folder = dataFolder(windows ? 'C:\\app' : '/app', {
      platform,
      home: windows ? 'C:\\home' : '/home/ann',
      environment: { LOCALAPPDATA: value, XDG_DATA_HOME: value },
      exists: nothing
    });
    assert.ok((windows ? path.win32 : path.posix).isAbsolute(folder), folder);
  }));

test('conversations from before the present name stay where they are, and a new start has the new name', async t => {
  const app = await fixture(t);
  const old = path.join(app, '.claude-workbench');
  const here = {
    environment: {},
    platform: process.platform,
    home: path.join(app, 'home'),
    exists: (file: string) => known.includes(file)
  };
  const known: string[] = [];
  assert.notEqual(dataFolder(app, here), old);
  known.push(old); // Only the folder, as a deleted conversation file would leave it: nothing is there to go on with.
  assert.notEqual(dataFolder(app, here), old);
  known.push(path.join(old, 'workbench.sqlite'));
  assert.equal(dataFolder(app, here), old);

  await fs.mkdir(old);
  await fs.writeFile(path.join(old, 'workbench.sqlite'), '');
  const before = openStore(old);
  const after = openStore(path.join(app, 'new', 'folder'));
  beforeCleanup(app, () => {
    before.close();
    after.close();
  });
  assert.equal(before.file, path.join(old, 'workbench.sqlite'));
  assert.equal(databaseFile(path.join(app, 'new', 'folder')), path.join(app, 'new', 'folder', 'my-ai-tokens.sqlite'));
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(path.join(app, 'new', 'folder'))).mode & 0o077, 0, 'only the user may look into it');
  }
});

test('the files that cannot read the name of the app from the code repeat it correctly', async () => {
  const read = (file: string) => fs.readFile(path.join(import.meta.dirname, '..', file), 'utf8');
  assert.match(await read('public/index.html'), new RegExp(`<title>${appName}</title>`));
  assert.equal(JSON.parse(await read('package.json')).name, appName.toLowerCase().replaceAll(' ', '-'));
});
