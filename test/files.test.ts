// Files of a project: which ones may be touched, how they are read, listed, and searched.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import * as commandsModule from '../src/project/commands.ts';
import { formatListing } from '../src/project/listing.ts';
import * as listingModule from '../src/project/listing.ts';
import * as outlineModule from '../src/project/outline.ts';
import { allowedPath, rootPath } from '../src/project/paths.ts';
import { listFiles } from '../src/project/file-list.ts';
import { FolderSet } from '../src/project/folders.ts';
import { readSymbol } from '../src/project/outline.ts';
import { packageReport } from '../src/project/packages.ts';
import { applyChange, proposeChange, replaceOnce } from '../src/project/proposal.ts';
import { searchFiles } from '../src/project/search.ts';
import { Workspace } from '../src/project/workspace.ts';
import { injectionSigns, isPrivateFile } from '../src/safety.ts';
import { errorMessage } from '../src/values.ts';
import { fixture, loosely } from './support/app.ts';
import { fuzz, type Random } from './support/random.ts';

const { capture, readText } = loosely(commandsModule);
const { formatSearch } = loosely(listingModule);
const { outlineText, projectMap } = loosely(outlineModule);

test('file policy excludes traversal, secrets, drive aliases, and dependencies', () => {
  for (const item of [
    '../file.txt',
    'src/../../key',
    '/etc/passwd',
    'C:\\file.txt',
    'src/.env.local',
    '.env',
    '.aws/credentials',
    'node_modules/a.js',
    'key.pem',
    'src/./x',
    'src/a.txt:secret',
    '.npmrc',
    '.. /outside.txt',
    '.env ',
    '.git./config',
    'NUL.txt',
    'src/COM1'
  ]) {
    assert.equal(allowedPath(item), false, item);
  }
  for (const item of ['src/main.ts', 'README.md', 'test\\example.test.js', 'AGENTS.md']) assert.equal(allowedPath(item), true, item);
});

test('workspace file proposals require unique context and reject stale edits', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(await rootPath(root));
  await fs.writeFile(path.join(root, 'main.js'), 'hello\nhello\n');
  await assert.rejects(proposeChange(workspace, 'edit_file', { path: 'main.js', old_text: 'hello', new_text: 'bye' }), /exactly once/);
  const edit = await proposeChange(workspace, 'edit_file', { path: 'main.js', old_text: 'hello\nhello', new_text: 'goodbye' });
  await fs.writeFile(path.join(root, 'main.js'), 'external edit');
  await assert.rejects(applyChange(workspace, edit), /changed since/);
  assert.equal(await workspace.read('main.js'), 'external edit');
  const create = await proposeChange(workspace, 'create_file', { path: 'nested/new.js', content: 'export const value = 42;\n' });
  await applyChange(workspace, create);
  assert.equal(await workspace.read('nested/new.js'), create.after);
  await assert.rejects(proposeChange(workspace, 'create_file', { path: 'nested/new.js', content: 'overwrite' }), /already exists/);
});

test('files hidden by .gitignore are listed, read, and searched, while secrets and dependencies stay out', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(root);
  const init = await capture('git', ['init', '--quiet'], root);
  assert.equal(init.code, 0);
  await fs.writeFile(path.join(root, '.gitignore'), 'docs/\ntools/\nnode_modules/\n');
  await fs.mkdir(path.join(root, 'docs'));
  await fs.mkdir(path.join(root, 'tools'));
  await fs.mkdir(path.join(root, 'node_modules'));
  await fs.writeFile(path.join(root, 'docs', 'guide.md'), 'Needle in docs\nsecond line\nthird Needle\n');
  await fs.writeFile(path.join(root, 'tools', 'run.sh'), 'echo NEEDLE\n');
  await fs.writeFile(path.join(root, 'node_modules', 'dep.js'), 'needle in dependency');
  await fs.writeFile(path.join(root, '.env'), 'needle=secret');
  await fs.writeFile(path.join(root, 'public.txt'), 'okay needle');
  assert.deepEqual((await listFiles(workspace)).files, ['.gitignore', 'docs/guide.md', 'public.txt', 'tools/run.sh']);
  assert.equal(await workspace.read('docs/guide.md'), 'Needle in docs\nsecond line\nthird Needle\n');
  await assert.rejects(workspace.read('.env'), /excluded/);
  const found = await searchFiles(workspace, 'needle', { context: 1 });
  assert.deepEqual(
    found.matches.map(match => `${match.path}:${match.line}`),
    ['docs/guide.md:1', 'docs/guide.md:3', 'public.txt:1', 'tools/run.sh:1']
  );
  assert.deepEqual(found.matches[0].after, ['second line']);
  assert.match(formatSearch(found), /^4 matches:/);
  const second = await searchFiles(workspace, 'needle', { offset: 3 });
  assert.deepEqual(
    second.matches.map(match => match.path),
    ['tools/run.sh']
  );
  assert.match(formatSearch(await searchFiles(workspace, 'needle', { mode: 'files' })), /^4 matches in 3 files:/);
  assert.deepEqual(
    (await searchFiles(workspace, '^third|echo \\w+', { regex: true })).matches.map(match => `${match.path}:${match.line}`),
    ['docs/guide.md:3', 'tools/run.sh:1']
  );
  await assert.rejects(
    searchFiles(workspace, '(unclosed', { regex: true }),
    /^Error: Invalid search pattern: missing closing parenthesis\.$/
  );
});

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

test('workspace refuses directory junction escapes', async t => {
  const root = await fixture(t);
  const outside = await fixture(t);
  await fs.writeFile(path.join(outside, 'secret.txt'), 'outside data');
  try {
    await fs.symlink(outside, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error: any) {
    if (error.code === 'EPERM') {
      t.skip('Symlink creation is unavailable on this machine.');
      return;
    }
    throw error;
  }
  const workspace = new Workspace(root);
  await assert.rejects(workspace.read('escape/secret.txt'), /junctions/);
  assert.ok(!(await listFiles(workspace)).files.some(file => file.includes('secret.txt')));
});

test('workspace rejects a selected root replaced with a junction', async t => {
  const base = await fixture(t);
  const outside = await fixture(t);
  const selected = path.join(base, 'project');
  await fs.mkdir(selected);
  const workspace = new Workspace(await rootPath(selected));
  await fs.rmdir(selected);
  try {
    await fs.symlink(outside, selected, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error: any) {
    if (error.code === 'EPERM') {
      t.skip('Symlink creation is unavailable on this machine.');
      return;
    }
    throw error;
  }
  await assert.rejects(listFiles(workspace), /workspace target changed/);
  await assert.rejects(proposeChange(workspace, 'create_file', { path: 'bad.txt', content: 'do not write' }), /workspace target changed/);
});

test('editing a UTF-8 BOM file preserves its encoding marker', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(root);
  await fs.writeFile(path.join(root, 'script.ps1'), '\uFEFFWrite-Output "before"\r\n');
  const proposal = await proposeChange(workspace, 'edit_file', { path: 'script.ps1', old_text: 'before', new_text: 'after' });
  await applyChange(workspace, proposal);
  const saved = await fs.readFile(path.join(root, 'script.ps1'));
  assert.deepEqual([...saved.subarray(0, 3)], [239, 187, 191]);
  assert.match(saved.toString(), /after.*\r\n/);
});

test('edits match LF text against CRLF files and report useful errors', () => {
  assert.equal(replaceOnce('a\r\nb\r\nc\r\n', 'a\nb', 'x\ny'), 'x\r\ny\r\nc\r\n');
  assert.equal(replaceOnce('a\r\nb\r\n', 'a\r\nb', 'z'), 'z\r\n');
  assert.equal(replaceOnce('a\nb\n', 'a\nb', 'x'), 'x\n');
  assert.equal(replaceOnce('a\r\nb\nc\n', 'b\nc', 'x'), 'a\r\nx\n');
  assert.throws(() => replaceOnce('one\ntwo\none\n', 'one', 'x', 'f.txt'), /lines 1, 3[\s\S]*exactly once/);
  assert.throws(() => replaceOnce('abc', 'zzz', 'x', 'f.txt'), /not found in f\.txt/);
});

test('workspace edits keep a CRLF file consistent', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(root);
  await fs.writeFile(path.join(root, 'win.txt'), 'first\r\nsecond\r\nthird\r\n');
  await applyChange(
    workspace,
    await proposeChange(workspace, 'edit_file', { path: 'win.txt', old_text: 'first\nsecond', new_text: 'one\ntwo' })
  );
  assert.equal(await fs.readFile(path.join(root, 'win.txt'), 'utf8'), 'one\r\ntwo\r\nthird\r\n');
});

test('read_file returns numbered windows and says how to continue', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(root);
  await fs.writeFile(path.join(root, 'big.txt'), Array.from({ length: 1000 }, (_, index) => `line ${index + 1}`).join('\r\n') + '\r\n');
  const first = await workspace.readLines('big.txt');
  assert.match(first, /^\[big\.txt · lines 1-800 of 1000\]\n1\tline 1\n/);
  assert.match(first, /start_line=801 to continue/);
  assert.equal(
    await workspace.readLines('big.txt', 998, 1000),
    '[big.txt · lines 998-1000 of 1000]\n998\tline 998\n999\tline 999\n1000\tline 1000'
  );
  await assert.rejects(workspace.readLines('big.txt', 2000), /beyond the end/);
  await fs.writeFile(path.join(root, 'empty.txt'), '');
  assert.equal(await workspace.readLines('empty.txt'), '[empty.txt is empty]');
});

test('read_file streams files above 256 KB in windows, with CRLF and multi-byte text across block boundaries', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(root);
  const rows = Array.from({ length: 6000 }, (_, index) => `wiersz ${index + 1} zażółć gęślą jaźń ${'x'.repeat(60)}`);
  rows[2999] = 'y'.repeat(5000);
  await fs.writeFile(path.join(root, 'huge.txt'), rows.join('\r\n') + '\r\n');
  assert.ok((await fs.stat(path.join(root, 'huge.txt'))).size > 400000);
  const window = await workspace.readLines('huge.txt', 2999, 3001);
  assert.match(
    window,
    /^\[huge\.txt · lines 2999-3001 of 6000\]\n2999\twiersz 2999 zażółć gęślą jaźń x{60}\n3000\ty{2000}… \[line truncated\]\n3001\twiersz 3001 /
  );
  assert.doesNotMatch(window, /\r/);
  assert.match(await workspace.readLines('huge.txt', 5999, 6000), /6000\twiersz 6000 zażółć gęślą jaźń x{60}$/);
  await assert.rejects(workspace.readLines('huge.txt', 6001), /beyond the end of the file \(6000 lines\)/);
  await fs.writeFile(path.join(root, 'bin.dat'), Buffer.from([65, 0, 66]));
  await assert.rejects(workspace.readLines('bin.dat'), /Binary/);
});

test('listings are compact and become directory overviews when large', () => {
  assert.equal(formatListing(['a.js', 'src/b.js']), '2 files:\na.js\nsrc/b.js');
  assert.equal(formatListing(['a.js', 'src/b.js'], 'src'), '1 files under src/:\nsrc/b.js');
  assert.equal(formatListing(['a.js', 'src/B.js'], '', 'b.j'), '1 files containing "b.j":\nsrc/B.js');
  assert.equal(formatListing(['a.js'], 'lib'), 'No files under lib/.');
  const many = [
    ...Array.from({ length: 300 }, (_, index) => `src/f${index}.js`),
    ...Array.from({ length: 200 }, (_, index) => `test/t${index}.js`),
    'README.md'
  ];
  const overview = formatListing(many);
  assert.match(overview, /501 files: too many to list at once/);
  assert.match(overview, /src\/ \(300 files\)/);
  assert.match(overview, /test\/ \(200 files\)/);
  assert.match(overview, /Files here:\nREADME\.md/);
  assert.ok(!overview.includes('src/f1.js'));
  assert.match(formatListing(many, 'src'), /^300 files under src\/:/);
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
});

test('a line or a path that was made to be slow is read like any other', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(await rootPath(root));
  const slow: string[] = [];
  const quick = (name: string, work: () => unknown) => {
    const started = performance.now();
    work();
    if (performance.now() - started > 1000) slow.push(name);
  };
  // Rows of the characters that the patterns look for, and at the end something that does not fit. U+2028 ends a line for a pattern only.
  const row = (random: Random) =>
    `${random.pick(['', 'a', 'const a', 'public ', '# '])}${random.pick([' ', '\t', '. ', '/', '//', '/*', 'a ', '(', '[a]', '::', '=', '\u2028']).repeat(40000)}${random.pick(['!', 'a', '\u2028!', '\n!'])}`;
  const kinds = ['ts', 'py', 'go', 'rs', 'cs', 'c', 'rb', 'php', 'md', 'css', 'html'];
  await fuzz(random => {
    const text = row(random);
    const kind = random.pick(kinds);
    const about = JSON.stringify(text.slice(0, 20));
    quick(`outline of .${kind} ${about}`, () => outlineText(`a.${kind}`, text));
    quick(`private file ${about}`, () => isPrivateFile(text));
    quick(`signs ${about}`, () => injectionSigns(text.replaceAll(/[^]{4900}/g, '$&\n')));
    quick(`listing ${about}`, () => formatListing(['a.txt'], text));
    quick(`folder ${about}`, () => {
      try {
        new FolderSet(root).locate(`@a${text}`);
      } catch (error) {
        assert.match(errorMessage(error), /no added folder/);
      }
    });
  }, 60);
  assert.deepEqual(slow, []);
  await fs.writeFile(path.join(root, 'pyproject.toml'), `${'\n'.repeat(100000)}"requests>=2"\n`);
  const started = performance.now();
  const [found] = await packageReport({ executable: 'python', args: ['-m', 'pip', 'install', 'requests'] }, root);
  assert.equal(found.status, 'used');
  assert.ok(performance.now() - started < 1000);
  for (const line of ['//', '/*', '"', "'\\"]) {
    await fs.writeFile(path.join(root, 'slow.js'), `function slow() {\n${line.repeat(40000)}\u2028\n}\nafter();\n`);
    const started = performance.now();
    const found = await readSymbol(workspace, 'slow.js', 'slow');
    assert.match(found, /lines 1-3 of 4\]/);
    assert.ok(performance.now() - started < 1000, line);
  }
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

test(
  'a protected file cannot be reached through its Windows short name',
  { skip: process.platform !== 'win32' && 'Windows only' },
  async t => {
    const root = await fixture(t);
    await fs.writeFile(path.join(root, '.env'), 'SECRET=1\n');
    await fs.writeFile(path.join(root, 'notes.txt'), 'hello');
    const listing = (await capture('cmd', ['/c', 'dir', '/x', '/a', root], root)).output;
    const short = listing
      .split(/\r?\n/)
      .find(line => /\s\.env\s*$/.test(line))
      ?.trim()
      .split(/\s+/)
      .at(-2);
    if (!short || !/~\d/.test(short)) {
      t.skip('8.3 short names are turned off on this volume');
      return;
    }
    const workspace = new Workspace(await rootPath(root));
    await assert.rejects(workspace.read(short), /excluded/);
    assert.equal(await workspace.read('notes.txt'), 'hello');
  }
);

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

test('the project map shows folders with counts and stays within its limit', () => {
  const files = [
    'README.md',
    'package.json',
    ...Array.from({ length: 40 }, (_, i) => `src/components/c${i}.jsx`),
    'src/index.js',
    'test/a.test.js'
  ];
  const map = projectMap(files);
  assert.match(map.text, /^README\.md$/m);
  assert.match(map.text, /^src\/ \(41 files\)$/m);
  assert.match(map.text, /^ {2}components\/ \(40 files\)$/m);
  assert.match(map.text, /\[40 files: \.jsx ×40\]/);
  assert.equal(map.total, 44);
  assert.equal(map.cut, false);
  const many = projectMap(
    Array.from({ length: 3000 }, (_, i) => `d${i}/f.js`),
    2000
  );
  assert.ok(many.text.length <= 2000);
  assert.equal(many.cut, true);
  // A project that is too large for the full depth is shown less deep, never without its last folders.
  const huge = projectMap(
    ['apps', 'libs', 'web'].flatMap(top => Array.from({ length: 4000 }, (_, i) => `${top}/package-${i % 40}/part-${i % 400}/file-${i}.ts`))
  );
  assert.equal(huge.cut, false);
  assert.ok(huge.text.length <= 6000);
  for (const top of ['apps', 'libs', 'web']) assert.ok(huge.text.includes(`${top}/ (4000 files)\n  package-0/ (100 files)`), top);
});

test('an edit replaces the only place that matches, or changes nothing', async () => {
  const check = (replace: typeof replaceOnce) =>
    fuzz(random => {
      const text = (least: number, most: number) =>
        Array.from({ length: random.between(least, most) }, () => random.pick(['a', 'a', 'b', '\n', '$&', 'ą'])).join('');
      const before = text(0, 12);
      const find = text(1, 3);
      const next = text(0, 3);
      const crlf = random.between(0, 1) && before.includes('\n');
      const written = (part: string) => (crlf ? part.replaceAll('\n', '\r\n') : part);
      const places = [...before].length
        ? Array.from({ length: before.length }, (_, at) => at).filter(at => before.startsWith(find, at))
        : [];
      const edit = () => replace(written(before), random.between(0, 1) ? written(find) : find, next, 'a.txt');
      if (places.length === 1) assert.equal(edit(), written(before.slice(0, places[0]) + next + before.slice(places[0] + find.length)));
      else assert.throws(edit, places.length ? /matches more than one place/ : /was not found/, JSON.stringify([before, find]));
    }, 1000);
  await check(replaceOnce);
  await assert.rejects(
    check((before, find, next) => before.replace(find, next)),
    /Failed with FUZZ_SEED/
  );
});

test('files that are not readable text are named as such, and never shown half read', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(root);
  const files: [string, Buffer, RegExp][] = [
    ['old.txt', Buffer.from([0x5a, 0x61, 0xbf, 0xf3, 0xb3, 0xe6]), /not valid UTF-8.*Windows-1250/],
    ['cut.txt', Buffer.from('zażółć').subarray(0, 3), /not valid UTF-8/],
    ['wide.txt', Buffer.from('text', 'utf16le'), /Binary files/],
    ['zero.bin', Buffer.alloc(300), /Binary files/]
  ];
  for (const [name, data, expected] of files) {
    await fs.writeFile(path.join(root, name), data);
    await assert.rejects(workspace.read(name), expected, name);
    await assert.rejects(workspace.readLines(name), expected, name);
  }
  await fs.writeFile(path.join(root, 'empty.txt'), '');
  assert.equal(await workspace.read('empty.txt'), '');
  assert.match(await workspace.readLines('empty.txt'), /is empty/);
  // What a program writes is not a file of the project: bytes that are no text are replaced, and nothing stops.
  await fuzz(async random => {
    const text = Array.from({ length: random.between(0, 40) }, () => random.pick(['a', 'ż', '€', '🦊', '\n', '\uFEFF'])).join('');
    const bytes = Buffer.from(text);
    const stream = new PassThrough();
    let received = '';
    readText(stream, part => {
      received += part;
    });
    for (let at = 0; at < bytes.length;) {
      const next = at + random.between(1, 5);
      stream.write(bytes.subarray(at, next));
      at = next;
    }
    stream.end();
    await once(stream, 'close');
    assert.equal(received, text);
  });
});
