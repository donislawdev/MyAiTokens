// The app for download brings its own Node.js. The commands of a project should still run with the one that its owner installed.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isPackaged, nodeCommand, packaged } from '../src/project/runtime.ts';
import { fuzz } from './support/random.ts';

const npm = (folder: string, name = 'npm') => `${folder}\\node_modules\\npm\\bin\\${name}-cli.js`;
const computer = (more = {}) => ({
  own: 'C:\\App\\runtime\\node.exe',
  packaged: true,
  platform: 'win32' as const,
  searched: '',
  exists: (_: string) => false,
  ...more
});
const started = (executable: string, more = {}) => {
  const { executable: program, args } = nodeCommand({ executable, args: ['a b'] }, computer(more));
  return [program, ...args];
};

test('a project runs with the Node.js of the computer, and with the one of the app only when there is no other', () => {
  const files = ['C:\\Node\\node.exe', npm('C:\\Node'), npm('C:\\Node', 'npx'), 'C:\\App\\runtime\\node.exe'];
  const exists = (file: string) => files.includes(file);
  const searched = 'C:\\Empty;.;node_modules\\.bin;"C:\\Node";C:\\Other';
  assert.deepEqual(started('node', { searched, exists }), ['C:\\Node\\node.exe', 'a b']);
  assert.deepEqual(started('npm', { searched, exists }), ['C:\\Node\\node.exe', npm('C:\\Node'), 'a b']);
  assert.deepEqual(started('npx', { searched, exists }), ['C:\\Node\\node.exe', npm('C:\\Node', 'npx'), 'a b']);
  // Nothing installed: node still works, and npm is looked for by its name, which ends in an explanation.
  assert.deepEqual(
    [started('node', { exists }), started('npm', { exists }), started('git', { searched, exists })],
    [
      ['C:\\App\\runtime\\node.exe', 'a b'],
      ['npm', 'a b'],
      ['git', 'a b']
    ]
  );
  // Started from its source, the app runs with a Node.js that somebody installed, so that one is used without a search.
  assert.deepEqual(started('npm', { own: 'C:\\Node\\node.exe', packaged: false, searched: 'C:\\Other', exists }), [
    'C:\\Node\\node.exe',
    npm('C:\\Node'),
    'a b'
  ]);
  // Elsewhere npm is a program like any other.
  const linux = {
    own: '/app/runtime/node',
    platform: 'linux' as const,
    searched: 'bin::/usr/bin',
    exists: (file: string) => file === '/usr/bin/node'
  };
  assert.deepEqual(
    [started('node', linux), started('npm', linux)],
    [
      ['/usr/bin/node', 'a b'],
      ['npm', 'a b']
    ]
  );
});

test('whatever the search path holds, only an existing program in a full path is started', () =>
  fuzz(random => {
    const piece = () =>
      random.pick([
        'C:\\Node',
        'D:\\x y',
        '.',
        '',
        '..\\bin',
        '"C:\\Node"',
        '"',
        'node_modules\\.bin',
        '\\\\server\\share',
        'C:',
        'C:\\Node\\'
      ]);
    const searched = Array.from({ length: random.between(0, 6) }, piece).join(';');
    const found = new Set<string>();
    const [program] = started('node', { searched, exists: (file: string) => random.next() < 0.5 && !!found.add(file) });
    assert.ok(program === 'C:\\App\\runtime\\node.exe' || found.has(program), program);
    assert.ok(path.win32.isAbsolute(program) && !program.includes('"'), program);
  }));

test('the app knows whether it runs with the Node.js that came with it', async t => {
  assert.equal(packaged, false, 'the tests run with an installed one');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'my-ai-tokens-runtime-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const folder of ['app', 'runtime', 'other']) await fs.mkdir(path.join(root, folder));
  const app = path.join(root, 'app');
  assert.deepEqual(
    [
      isPackaged(app, path.join(root, 'runtime', 'node')),
      isPackaged(app, path.join(root, 'other', 'node')),
      isPackaged(path.join(root, 'gone', 'app'), path.join(root, 'none', 'node'))
    ],
    [true, false, false]
  );
});
