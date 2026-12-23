// What everybody who downloads the project gets: no secrets, links that lead somewhere, and commands that exist.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { isPrivateFile, looksSecret } from '../src/safety.ts';
import { files, hasHistory, read, root } from './support/code.ts';

test('no key, password, or database is published with the project', { skip: !hasHistory && 'this copy has no Git history' }, () => {
  assert.ok(files.length > 100);
  // Addresses at example domains belong to nobody, and tests need some with a password.
  const refused = (file: string, text: string) =>
    (isPrivateFile(file) && file !== '.env.example') || looksSecret(text.replace(/\b[a-z]+:\/\/[^\s/]*\bexample\b/g, ''));
  assert.deepEqual(
    files.filter(file => refused(file, read(file))),
    []
  );
  // The example holds names only.
  assert.deepEqual(
    read('.env.example')
      .split('\n')
      .filter(line => /^[A-Z_]+_(KEY|ID)=./.test(line)),
    []
  );
  // The check itself notices a file and a key. The key is put together here, so that nobody's scanner takes it for a real one.
  assert.ok(
    refused('.env', '') &&
      refused('notes/old.sqlite', '') &&
      refused('a.txt', ['postgres://me:password', 'db.internal/app'].join('@')) &&
      refused('a.txt', `key: ${['sk', 'ant', 'x'.repeat(30)].join('-')}`)
  );
});

// The first thing that a visitor sees. A new file here has to earn its place, and most of them belong into a folder.
const front: Record<string, string> = {
  '.editorconfig': 'how an editor writes the files',
  '.env.example': 'the names of the keys, to copy',
  '.git-blame-ignore-revs': 'commits that only changed the format',
  '.gitattributes': 'line ends',
  '.github': 'checks and forms of GitHub',
  '.gitignore': 'what stays on the computer',
  '.prettierignore': 'what is not formatted',
  '.prettierrc.json': 'the format of the code',
  '.sonarcloud.properties': 'what SonarQube leaves out',
  'CHANGELOG.md': 'what is new, for the people who use the app',
  'CODE_OF_CONDUCT.md': 'how we treat each other',
  'CONTRIBUTING.md': 'how to take part',
  LICENSE: 'what may be done with it',
  'README.md': 'what it is',
  'SECURITY.md': 'how to report a weakness',
  'package-lock.json': 'exact versions of the tools for development',
  'package.json': 'name, version, and commands',
  packaging: 'the packages for Windows, macOS, and Linux',
  public: 'the page',
  scripts: 'the demo, the checks in a real browser, and the tools of the checks on GitHub',
  'server.ts': 'the start of the program',
  src: 'the program',
  'start.cmd': 'a start by double click on Windows',
  test: 'the tests',
  'tsconfig.json': 'the type check'
};
test('everything in the first folder has a purpose', { skip: !hasHistory && 'this copy has no Git history' }, () => {
  assert.deepEqual([...new Set(files.map(file => file.split('/')[0]))].sort(), Object.keys(front).sort());
});

// Signs that nobody sees can turn a line around or hide a word in it, so that a review reads something else than what runs.
const hidden = /[\u00a0\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
test('no file contains signs that nobody can see', () => {
  const texts = files.filter(file => !/\.(png|ico|icns|jpg|gif|webp|pdf)$/.test(file));
  assert.ok(texts.length > 200);
  assert.deepEqual(
    texts.filter(file => hidden.test(read(file))),
    []
  );
  for (const bad of ['\u202e', '\u200b', '\ufeff']) assert.ok(hidden.test(`a${bad}b`));
  assert.ok(!hidden.test('ż\t\r\n \u2026'));
});

const documents = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md'];
test('the documents name files and commands that exist', () => {
  const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
  const wrong = (text: string) => [
    ...[...text.matchAll(/\]\(([^)#]+?)(?:#[^)]*)?\)/g)]
      .map(([, target]) => target)
      .filter(target => !/^https?:/.test(target) && !existsSync(path.join(root, target))),
    ...[...text.matchAll(/`((?:src|public|scripts|test)\/[\w./-]*)`/g)]
      .map(([, name]) => name)
      .filter(name => !existsSync(path.join(root, name))),
    ...[...text.matchAll(/npm run ([\w:]+)/g)].map(([, name]) => name).filter(name => !scripts[name])
  ];
  for (const file of documents) assert.deepEqual(wrong(read(file)), [], file);
  assert.deepEqual(wrong('[a](missing.md) [b](README.md#start) [c](https://nodejs.org) `src/nothing.ts` `npm run nothing`'), [
    'missing.md',
    'src/nothing.ts',
    'nothing'
  ]);
});

// Windows, macOS, the installer, and the page each want them in a file of their own.
test('the author, the description, and the licence read the same everywhere', () => {
  const { author, description, homepage, funding } = JSON.parse(read('package.json')) as {
    author: { name: string };
    description: string;
    homepage: string;
    funding: string;
  };
  const licence = `Copyright (C) 2026 ${author.name}. Licensed under the GNU General Public License version 3.`;
  const wanted: Record<string, string[]> = {
    'packaging/launcher-windows.cs': [
      `AssemblyCompany("${author.name}")`,
      `AssemblyDescription("${description}")`,
      `AssemblyCopyright("${licence}")`
    ],
    'packaging/Info.plist': [`<string>${licence}</string>`],
    'packaging/installer.wxs': [`Manufacturer="${author.name}"`, `Id="ARPCOMMENTS" Value="${description}"`, homepage],
    'packaging/contents.ts': [licence],
    'public/index.html': [`name="description" content="${description}"`, `name="author" content="${author.name}"`],
    'public/core/brand.ts': [`author = '${author.name}'`, `'${homepage}'`, `'${funding}'`],
    'README.md': [`Copyright (C) 2026 ${author.name}`, funding],
    '.github/FUNDING.yml': [funding]
  };
  const missing = (text: string, parts: string[]) => parts.filter(part => !text.includes(part));
  for (const [file, parts] of Object.entries(wanted)) assert.deepEqual(missing(read(file), parts), [], file);
  assert.deepEqual(missing('AssemblyCompany("Somebody")', [`AssemblyCompany("${author.name}")`]), [`AssemblyCompany("${author.name}")`]);
});

test('an old Node.js gets a sentence that helps, not a syntax error', () => {
  const start = (version: string) =>
    spawnSync(process.execPath, [path.join(root, 'scripts/node-version.cjs'), version], { encoding: 'utf8' });
  for (const version of ['8.17.0', '22.21.1', '24.11.9']) {
    const { status, stderr } = start(version);
    assert.equal(status, 1, version);
    assert.match(stderr, new RegExp(`needs Node\\.js 24\\.12\\.0 or newer\\. This computer has ${version.replaceAll('.', '\\.')}`));
  }
  for (const version of ['24.12.0', '24.13.0', '26.0.0', '100.1.0']) assert.equal(start(version).status, 0, version);
  // The oldest version that is promised is one that is tested.
  assert.match(read('.github/workflows/ci.yml'), /node: \['24\.12\.0', /);
});
