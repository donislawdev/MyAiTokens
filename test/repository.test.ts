// What everybody who downloads the project gets: no secrets, links that lead somewhere, and commands that exist.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { isPrivateFile, looksSecret } from '../src/safety.ts';

const root = path.join(import.meta.dirname, '..');
const read = (file: string) => fs.readFile(path.join(root, file), 'utf8');
// Everything Git has or would take with the next "git add". A downloaded archive has no history to ask.
const files = existsSync(path.join(root, '.git'))
  ? [
      ...new Set(
        execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\0')
      )
    ].filter(file => file && existsSync(path.join(root, file)))
  : [];

test('no key, password, or database is published with the project', { skip: !files.length && 'this copy has no Git history' }, async () => {
  assert.ok(files.length > 100);
  // Addresses at example domains belong to nobody, and tests need some with a password.
  const refused = (file: string, text: string) =>
    (isPrivateFile(file) && file !== '.env.example') || looksSecret(text.replace(/\b[a-z]+:\/\/[^\s/]*\bexample\b/g, ''));
  assert.deepEqual((await Promise.all(files.map(async file => (refused(file, await read(file)) ? file : '')))).filter(Boolean), []);
  // The example holds names only.
  assert.deepEqual(
    (await read('.env.example')).split('\n').filter(line => /^[A-Z_]+_(KEY|ID)=./.test(line)),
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

const documents = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md'];
test('the documents name files and commands that exist', async () => {
  const { scripts } = JSON.parse(await read('package.json')) as { scripts: Record<string, string> };
  const wrong = (text: string) => [
    ...[...text.matchAll(/\]\(([^)#]+?)(?:#[^)]*)?\)/g)]
      .map(([, target]) => target)
      .filter(target => !/^https?:/.test(target) && !existsSync(path.join(root, target))),
    ...[...text.matchAll(/`((?:src|public|scripts|test)\/[\w./-]*)`/g)]
      .map(([, name]) => name)
      .filter(name => !existsSync(path.join(root, name))),
    ...[...text.matchAll(/npm run ([\w:]+)/g)].map(([, name]) => name).filter(name => !scripts[name])
  ];
  for (const file of documents) assert.deepEqual(wrong(await read(file)), [], file);
  assert.deepEqual(wrong('[a](missing.md) [b](README.md#start) [c](https://nodejs.org) `src/nothing.ts` `npm run nothing`'), [
    'missing.md',
    'src/nothing.ts',
    'nothing'
  ]);
});

// Windows, macOS, the installer, and the page each want them in a file of their own.
test('the author, the description, and the licence read the same everywhere', async () => {
  const { author, description, homepage, funding } = JSON.parse(await read('package.json')) as {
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
  for (const [file, parts] of Object.entries(wanted)) assert.deepEqual(missing(await read(file), parts), [], file);
  assert.deepEqual(missing('AssemblyCompany("Somebody")', [`AssemblyCompany("${author.name}")`]), [`AssemblyCompany("${author.name}")`]);
});

test('an old Node.js gets a sentence that helps, not a syntax error', async () => {
  const start = (version: string) =>
    spawnSync(process.execPath, [path.join(root, 'scripts/node-version.cjs'), version], { encoding: 'utf8' });
  for (const version of ['8.17.0', '22.21.1', '24.11.9']) {
    const { status, stderr } = start(version);
    assert.equal(status, 1, version);
    assert.match(stderr, new RegExp(`needs Node\\.js 24\\.12\\.0 or newer\\. This computer has ${version.replaceAll('.', '\\.')}`));
  }
  for (const version of ['24.12.0', '24.13.0', '26.0.0', '100.1.0']) assert.equal(start(version).status, 0, version);
  // The oldest version that is promised is one that is tested.
  assert.match(await read('.github/workflows/ci.yml'), /node: \['24\.12\.0', /);
});
