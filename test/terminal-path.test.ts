// An app from the Dock of macOS asks the shell of the person where the programs are.
import assert from 'node:assert/strict';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { isFromDock, pathIn, terminalPath } from '../src/project/terminal-path.ts';
import { fixture } from './support/app.ts';
import { fuzz } from './support/random.ts';

test('the folders are found between whatever else a shell prints', async () => {
  assert.equal(pathIn('Welcome!\nPATH=/old\nHOME=/x\nPATH=/usr/bin:/opt/homebrew/bin\nMANPATH=/y\n'), '/usr/bin:/opt/homebrew/bin');
  // Without a single full path it is no search path, and the one that the app has is better than that.
  for (const nothing of ['', 'PATH=', 'PATH=bin:.', 'MY_PATH=/x', ' PATH=/x']) assert.equal(pathIn(nothing), undefined, nothing);
  await fuzz(random => {
    const noise = () =>
      Array.from({ length: random.between(0, 4) }, () => random.pick(['hello', 'MANPATH=/a', 'PATH', '=', '', 'export PATH=/no'])).join(
        '\n'
      );
    const folders = Array.from({ length: random.between(1, 4) }, () => random.pick(['/usr/bin', '/with space/bin', '/ż', '~/bin'])).join(
      ':'
    );
    const found = pathIn(`${noise()}\nPATH=${folders}\n${noise()}`);
    assert.equal(found, folders.includes('/usr') || folders.includes('/with') || folders.includes('/ż') ? folders : undefined);
  });
});

test('only an app that no terminal has started asks', () => {
  assert.deepEqual(
    [isFromDock('darwin', {}), isFromDock('darwin', { TERM: 'xterm-256color' }), isFromDock('linux', {}), isFromDock('win32', {})],
    [true, false, false, false]
  );
});

test(
  'a shell is asked like a new terminal window, and one that hangs or is missing changes nothing',
  { skip: process.platform === 'win32' },
  async t => {
    const root = await fixture(t);
    const write = async (name: string, lines: string) => {
      const file = path.join(root, name);
      await fs.writeFile(file, `#!/bin/sh\n${lines}\n`, { mode: 0o755 });
      return file;
    };
    assert.equal(
      await terminalPath(
        await write('good', '[ "$1 $2 $3" = "-i -l -c" ] || exit 1\necho PATH=/wrong\nPATH="/a b:$PATH"\nexport PATH\nexec $4')
      ),
      `/a b:${process.env.PATH}`
    );
    const start = Date.now();
    assert.equal(await terminalPath(await write('hangs', 'echo PATH=/half\nsleep 30'), 300), undefined);
    assert.ok(Date.now() - start < 5000);
    assert.equal(await terminalPath(path.join(root, 'missing')), undefined);
  }
);

test(
  'zsh, the shell of macOS, is asked with the settings of the person',
  { skip: !existsSync('/bin/zsh') && 'there is no zsh' },
  async t => {
    const home = await fixture(t);
    const before = process.env.HOME;
    t.after(() => {
      process.env.HOME = before;
    });
    process.env.HOME = home;
    await fs.writeFile(path.join(home, '.zshrc'), 'echo hello\nexport PATH="$PATH:/from the settings"\n');
    assert.match((await terminalPath('/bin/zsh')) ?? '', /:\/from the settings$/);
  }
);
