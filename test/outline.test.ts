// Looking at code from above: the outline of a file, one declaration by its name, and where in a project a name is declared.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as outlineModule from '../src/project/outline.ts';
import { findSymbol, readSymbol } from '../src/project/outline.ts';
import { searchFiles } from '../src/project/search.ts';
import { Workspace } from '../src/project/workspace.ts';
import { fixture, loosely } from './support/app.ts';

const { outlineText } = loosely(outlineModule);

test('an outline lists declarations and headings with line numbers, and skips control flow and code blocks', () => {
  const js = 'export function alpha() {}\nconst beta = async (x) => x;\nclass Gamma {\n  method(a) {\n    if (a) {\n    }\n  }\n}\n';
  assert.deepEqual(
    outlineText('a.js', js).rows.map(row => Number(row.split('\t')[0])),
    [1, 2, 3, 4]
  );
  assert.equal(outlineText('b.py', 'class A:\n    def b(self):\n        pass\n').rows.length, 2);
  assert.deepEqual(
    outlineText('c.md', '# T\n```\n# not a heading\n```\n## S\n').rows.map(row => row.split('\t')[0]),
    ['1', '5']
  );
  assert.equal(outlineText('d.bin', 'x'), null);
});

test('read_symbol returns one declaration, and search can list only the matching files', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(root);
  await fs.writeFile(
    path.join(root, 'a.js'),
    '// Adds.\nexport function add(a, b) {\n  if (a) {\n    return a + b;\n  }\n  return b;\n}\n\nexport const twice = x => x * 2;\nconst s = "}";\nclass Box {\n  open() { return \'{\'; }\n}\n'
  );
  await fs.writeFile(
    path.join(root, 'b.py'),
    'class Store:\n    def get(self):\n        return 1\n\n    def put(self):\n        pass\n\ndef other():\n    pass\n'
  );
  await fs.writeFile(path.join(root, 'c.md'), '# Title\n## Setup\nInstall it.\n### Detail\nMore.\n## Usage\nRun it.\n');
  const lines = text =>
    text
      .split('\n')
      .filter(line => /^\d+\t/.test(line))
      .map(line => Number(line.split('\t')[0]));
  assert.deepEqual(lines(await readSymbol(workspace, 'a.js', 'add')), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(lines(await readSymbol(workspace, 'a.js', 'twice')), [9]);
  assert.deepEqual(lines(await readSymbol(workspace, 'a.js', 'Box')), [11, 12, 13]);
  assert.deepEqual(lines(await readSymbol(workspace, 'b.py', 'Store')), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(lines(await readSymbol(workspace, 'c.md', 'setup')), [2, 3, 4, 5]);
  await assert.rejects(readSymbol(workspace, 'a.js', 'missing'), /file_outline/);
  const found = await searchFiles(workspace, 'return', { mode: 'files' });
  assert.deepEqual(found.files, [
    { path: 'a.js', count: 3 },
    { path: 'b.py', count: 1 }
  ]);
});

test('read_symbol knows where a declaration ends in each language, and finds one far down in a long file', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(root);
  const cases: [file: string, name: string, text: string, first: number, last: number][] = [
    ['a.rb', 'total', 'class Cart\n  def total\n    options = {}\n    items.map { |item| item.price }.sum\n  end\nend\n', 2, 5],
    ['one.rb', 'size', 'class Cart\n  def size = items.count\n  def other\n  end\nend\n', 2, 2],
    ['a.lua', 'M.start', 'local M = {}\nfunction M.start(a)\n  local t = {}\n  if a then\n    t.x = 1\n  end\nend\nreturn M\n', 2, 7],
    ['a.sh', 'deploy', '#!/bin/sh\ndeploy() {\n  echo "${1}"\n}\ndeploy now\n', 2, 4],
    ['a.ps1', 'Get-Total', 'param($x)\nfunction Get-Total {\n  $x.Count\n}\n', 2, 4],
    [
      'a.sql',
      'orders',
      'CREATE TABLE users (id int);\ncreate table if not exists orders (\n  id int\n);\n\nCREATE INDEX o ON orders (id);\n',
      2,
      4
    ],
    ['long.js', 'last', `${Array.from({ length: 500 }, (_, index) => `function f${index}() {}\n`).join('')}function last() {}\n`, 501, 501]
  ];
  for (const [file, name, text, first, last] of cases) {
    await fs.writeFile(path.join(root, file), text);
    const shown = (await readSymbol(workspace, file, name)).split('\n').filter(line => /^\d+\t/.test(line));
    assert.deepEqual(
      [shown[0], shown.at(-1)].map(line => Number(line?.split('\t')[0])),
      [first, last],
      file
    );
  }
});

test('a name is found where the project declares it, not where a declaration only mentions it', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(root);
  const files = {
    'src/options.ts': 'export interface Options {\n  size: number;\n}\n',
    'src/use.ts': 'export function start(options: Options) {}\nclass Fast extends Options {}\ntype Copy = Options;\n',
    'src/wide.ts':
      'interface Wide<T extends Map<T, Set<T>>> extends Base<T>, Options {}\nconst made: Map<string, Set<number>> = new Map();\n',
    'src/a.go': 'package a\n\nfunc (r *Reader) Close() error {\n\treturn nil\n}\n\ntype Reader struct {\n}\n',
    'src/b.go': 'package b\n\nfunc Close(r Reader) {\n}\n',
    'src/lib.rs': 'pub(crate) fn parse(text: &str) {}\nimpl Parser for Reader {}\n',
    'src/Shop.cs': 'public Task<List<int>> Load(Shop shop)\n{\n}\n',
    'src/deep.cpp': 'std::vector<int> Shop::open(int a) {\n}\n',
    'README.md': '# Options\n',
    'style.css': '.parse { color: red; }\n'
  };
  await fs.mkdir(path.join(root, 'src'));
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(root, name), text);
  const places = async (name: string) => (await findSymbol(workspace, name)).split('\n')[0].replace(/ · lines.*/, '');
  assert.equal(await places('Options'), '[src/options.ts');
  assert.equal(await places('Reader'), '[src/a.go');
  assert.equal(await places('parse'), '[src/lib.rs');
  assert.equal(await places('Load'), '[src/Shop.cs');
  assert.equal(await places('open'), '[src/deep.cpp');
  const several = await findSymbol(workspace, 'Close');
  assert.match(several, /^\[2 declarations of "Close"/);
  assert.ok(several.includes('\nsrc/a.go:3: func (r *Reader) Close() error {\nsrc/b.go:3: func Close(r Reader) {'));
  await assert.rejects(findSymbol(workspace, 'options'), /No function, class, or type named "options"/);
  await assert.rejects(findSymbol(workspace, ''), /Give the name/);
});
