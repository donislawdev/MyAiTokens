// Searching the text of a project: patterns, filters, and what is said about files that were not looked at.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as commandsModule from '../src/project/commands.ts';
import { formatListing } from '../src/project/listing.ts';
import * as listingModule from '../src/project/listing.ts';
import { rootPath } from '../src/project/paths.ts';
import { listFiles } from '../src/project/file-list.ts';
import { searchFiles } from '../src/project/search.ts';
import { Workspace } from '../src/project/workspace.ts';
import { errorMessage } from '../src/values.ts';
import { fixture, loosely } from './support/app.ts';
import { fuzz } from './support/random.ts';

const { capture } = loosely(commandsModule);
const { formatSearch } = loosely(listingModule);

// Git understands its other kinds of patterns differently on each system, and letters outside English only with the right locale.
test('a regular expression means the same on every system', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(root);
  await fs.writeFile(path.join(root, 'code.txt'), 'foo1 bar\r\nfood\r\nid = 42;\r\nŻÓŁW\r\n');
  await fs.writeFile(path.join(root, 'broken.txt'), Buffer.from([0x69, 0x64, 0x20, 0xff, 0xc3, 0x20, 0x37, 0x0a]));
  const lines = async (pattern: string, regex = true) =>
    (await searchFiles(workspace, pattern, { regex })).matches.map(match => `${match.path}:${match.line}`);
  for (const [pattern, expected] of [
    ['\\w+ bar', ['code.txt:1']],
    ['\\bfood?\\b', ['code.txt:2']],
    ['\\d+;$', ['code.txt:3']],
    ['id\\s*=', ['code.txt:3']],
    ['(?:foo)d', ['code.txt:2']],
    ['^żół\\w$', ['code.txt:4']],
    ['\\d$', ['broken.txt:1']]
  ] as const) {
    assert.deepEqual(await lines(pattern), expected, pattern);
  }
  assert.deepEqual(await lines('żółw', false), ['code.txt:4']);
  await fs.writeFile(path.join(root, 'slow.txt'), `${'a'.repeat(60)}!\n`);
  await assert.rejects(lines('(a+)+$'), /takes too long to match/);
});

test('any pattern gives matches or a clear reason, never something else', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(root);
  await fs.writeFile(path.join(root, 'a.txt'), 'one (two) [three] {4} \\five\n');
  const parts = ['(', ')', '[', ']', '{', '}', '4', ',', '*', '+', '?', '\\', '|', '^', '$', '.', 'o', "'", '"', '-', ':', '(?', '(*', 'ż'];
  await fuzz(async random => {
    const pattern = Array.from({ length: random.between(1, 8) }, () => random.pick(parts)).join('');
    const found = await searchFiles(workspace, pattern, { regex: true }).catch(errorMessage);
    if (typeof found === 'string') assert.match(found, /^Invalid search pattern: .{3,}\.$/, pattern);
  }, 60);
});

test('search filters by path, adds context, and also finds files that .gitignore hides', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(root);
  assert.equal((await capture('git', ['init', '--quiet'], root)).code, 0);
  await fs.writeFile(path.join(root, '.gitignore'), 'ignored.txt\n');
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(path.join(root, 'src', 'a.js'), 'one\r\nNeedle here\r\nthree\r\n');
  await fs.writeFile(path.join(root, 'b.js'), 'needle in b\n');
  await fs.writeFile(path.join(root, 'ignored.txt'), 'needle ignored\n');
  const all = formatSearch(await searchFiles(workspace, 'NEEDLE'));
  assert.match(all, /^3 matches:/);
  assert.ok(all.includes('ignored.txt:1'));
  assert.equal(
    formatSearch(await searchFiles(workspace, 'needle', { path: 'SRC/', context: 1 })),
    '1 matches:\nsrc/a.js-1- one\nsrc/a.js:2: Needle here\nsrc/a.js-3- three\n--'
  );
  assert.equal(formatSearch(await searchFiles(workspace, 'absent')), 'No matches in the project.');
  assert.equal(formatSearch(await searchFiles(workspace, 'Needle', { matchCase: true })), '1 matches:\nsrc/a.js:2: Needle here');
});

test('a search says when the project has more files than it can search', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(await rootPath(root));
  await fs.writeFile(path.join(root, 'small.txt'), 'needle\n');
  let result = await searchFiles(workspace, 'needle');
  assert.equal(result.listCapped, false);
  assert.ok(!/more files than/.test(formatSearch(result)));
  await fs.mkdir(path.join(root, 'bulk'));
  for (let start = 0; start < 1550; start += 100) {
    await Promise.all(Array.from({ length: 100 }, (_, index) => fs.writeFile(path.join(root, 'bulk', `f${start + index}.txt`), 'x')));
  }
  // git grep does not use the list of files, so its limit does not matter: a match in the last file is found.
  await fs.writeFile(path.join(root, 'bulk', 'f1549.txt'), 'needle at the end');
  result = await searchFiles(workspace, 'needle');
  assert.equal(result.listCapped, false);
  assert.deepEqual(
    result.matches.map(match => match.path),
    ['bulk/f1549.txt', 'small.txt']
  );
  assert.match(
    formatSearch({ matches: [], filesSearched: 1500, truncated: false, listCapped: true, skippedLarge: [], offset: 0 }),
    /^No matches in 1500 files\.\n\[The project has more files than could be listed/
  );
  // Without Git the listing stops early. It says so, and the same number of files without that warning is a complete list.
  assert.deepEqual((({ files, capped }) => [files.length, capped])(await listFiles(workspace)), [1601, false]);
  const { files, capped } = await listFiles(workspace, 1500);
  assert.equal(files.length, 1500);
  assert.equal(capped, true);
  assert.ok(files.includes('small.txt'));
  assert.match(
    formatListing(files, '', 'f12', capped),
    /\[The project has more files than could be listed\. Only 1,500 of them were looked at\.\]$/
  );
  assert.ok(!/more files than/.test(formatListing(files, '', 'f12')));
});
