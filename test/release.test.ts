// What stops a release. The steps themselves need GitHub and the card with the key.
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { describeContents } from '../packaging/contents.ts';
import { kinds, nameOf, type Kind } from '../packaging/files.ts';
import { bundle, program } from '../packaging/macos.ts';
import {
  attested,
  changesOf,
  digestOf,
  files,
  folderProblems,
  machines,
  packages,
  pageProblems,
  readmeCommands,
  readRuns,
  readSums,
  repository,
  requiredWorkflows,
  startedByGitHub,
  writeSums
} from '../packaging/release.ts';
import { changesBySigning, readArguments, stepNames } from '../packaging/sign.ts';
import { daysLeft, signatureOf, signatureProblems } from '../packaging/signature.ts';
import { wixVersion } from '../packaging/windows.ts';
import { fuzz } from './support/random.ts';

const root = path.join(import.meta.dirname, '..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

test('the changes of a release come from its part of the changelog, and none are forgotten', () => {
  const log = (unreleased = '', mine = '### Added\n\n- One.\n') =>
    `# Changelog\n\nText.\n\n## [Unreleased]\n${unreleased}\n## [1.2.0] - 2027-01-02\n\n${mine}\n## [1.1.0] - 2026-12-01\n\n- Old.\n\n[Unreleased]: https://x.example/a\n[1.2.0]: https://x.example/b\n`;
  assert.equal(changesOf(log(), '1.2.0'), '### Added\n\n- One.');
  assert.equal(changesOf(log().replaceAll('\n', '\r\n'), '1.2.0'), '### Added\n\n- One.');
  assert.equal(changesOf(log(), '1.1.0'), '- Old.', 'the links at the end are not a change');
  assert.throws(() => changesOf(log('\n- Forgotten.\n'), '1.2.0'), /still has changes/);
  assert.throws(() => changesOf(log('', ''), '1.2.0'), /says nothing about 1\.2\.0/);
  assert.throws(() => changesOf(log(), '1.3.0'), /no part/);
  assert.throws(() => changesOf(log().replace(' - 2027-01-02', ''), '1.2.0'), /no part/, 'without a date it is not finished');
});

test('a commit is released only after every check of it on main', () => {
  const run = (workflowName: string, more = {}) => ({
    workflowName,
    status: 'completed',
    conclusion: 'success',
    headBranch: 'main',
    event: 'push',
    ...more
  });
  const good = [...requiredWorkflows.map(name => run(name)), run(startedByGitHub, { event: 'dynamic' })];
  assert.deepEqual(readRuns(good), { waiting: [], failed: [] });
  assert.deepEqual(
    readRuns([run('ci', { status: 'in_progress', conclusion: '' }), ...good]),
    { waiting: ['ci'], failed: [] },
    'the newest run decides'
  );
  assert.deepEqual(readRuns([run('lint', { conclusion: 'cancelled' }), ...good]).failed, ['lint: cancelled']);
  // The same workflow for a pull request, or for another branch, says nothing about main.
  for (const other of [{ event: 'pull_request' }, { headBranch: 'x' }]) {
    assert.match(readRuns([run('ci', other), ...good.slice(1)]).failed[0], /^ci: it has not run/);
  }
  assert.equal(readRuns([]).failed.length, requiredWorkflows.length + 1);
  for (const name of requiredWorkflows) {
    assert.match(
      read(`.github/workflows/${name}.yml`),
      new RegExp(`^name: ${name}\\n[\\s\\S]*^on:\\n {2}push:\\n {4}branches: \\[main\\]`, 'm')
    );
  }
});

test('a missing, exchanged, or additional file is noticed', async t => {
  const signed = { a: '1'.repeat(64), b: '2'.repeat(64) };
  const page = (...assets: [string, string | null][]) => ({ isDraft: true, assets: assets.map(([name, digest]) => ({ name, digest })) });
  const good: [string, string] = ['a', `sha256:${signed.a}`];
  assert.deepEqual(pageProblems(page(good, ['b', `sha256:${signed.b}`], ['c', null]), signed, ['c']), []);
  assert.deepEqual(pageProblems(page(good, ['b', `sha256:${signed.a}`], ['d', null]), signed, ['c']), [
    'c is missing.',
    'd does not belong there.',
    'b is not the file that was signed.'
  ]);
  assert.deepEqual(
    pageProblems(page(good, ['b', null]), signed),
    ['b is not the file that was signed.'],
    'a file without a checksum is not taken for the right one'
  );

  const folder = mkdtempSync(path.join(tmpdir(), 'my-ai-tokens-release-'));
  const at = (name: string) => path.join(folder, name);
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const name of [...packages, files.contents]) writeFileSync(at(name), name);
  const sums = Object.fromEntries([...packages, files.contents].map(name => [name, digestOf(at(name))]));
  writeFileSync(at(files.sums), writeSums(sums));
  assert.deepEqual(folderProblems(folder), []);
  const [first, second] = packages;
  appendFileSync(at(first), '!');
  assert.deepEqual(folderProblems(folder), [`${first} is not the file that was signed.`]);
  writeFileSync(at(files.sums), writeSums({ [second]: sums[second] }));
  assert.ok(folderProblems(folder).includes(`The list of checksums does not name ${first}.`));

  await fuzz(random => {
    const list = Object.fromEntries(
      Array.from({ length: random.between(1, 5) }, (_, at) => [`file-${at}.x`, random.pick('0123456789abcdef'.split('')).repeat(64)])
    );
    const text = writeSums(list);
    assert.deepEqual(readSums(text), list);
    assert.deepEqual(readSums(text.replaceAll('\n', '\r\n')), list);
    // A damaged list is refused, or says something else. It never says the same.
    const at = random.between(0, text.length - 1);
    const damaged = text.slice(0, at) + random.pick(['', '\0', 'x', '/', ' ', '\n']) + text.slice(at + 1);
    let answer: unknown;
    try {
      answer = readSums(damaged);
    } catch {
      return;
    }
    if (damaged.trimEnd() !== text.trimEnd()) assert.notDeepEqual(answer, list);
  });
  for (const bad of ['', 'nothing', `${'1'.repeat(64)}  ../a`, `${writeSums(signed)}${writeSums(signed)}`]) {
    assert.throws(() => readSums(bad), /checksums/);
  }
});

test('the README gives the commands that a release is checked with', () => {
  const [command, ...more] = readmeCommands(read('README.md'), '9.8.7');
  assert.equal(more.length, 0);
  assert.deepEqual(command, attested(nameOf('windows-x64.msi', '9.8.7')));
  // The table of the README names a file for every package.
  for (const name of packages) assert.ok(read('README.md').includes(`\`...${name.split(/v[\d.]+-/)[1]}\``), name);
  assert.ok(read('README.md').includes(`https://github.com/${repository}/releases`));
  for (const name of ['ci', 'release', 'verify-release']) {
    assert.ok(read(`.github/workflows/${name}.yml`).includes(`--global wix --version ${wixVersion}\n`), name);
  }
});

test('the description of the contents names all parts, and belongs to these packages', () => {
  const {
    packages: parts,
    relationships,
    creationInfo
  } = describeContents(Object.fromEntries(packages.map((name, at) => [name, String(at).repeat(64)])), new Date('2027-01-02T03:04:05.678Z'));
  assert.equal(creationInfo.created, '2027-01-02T03:04:05Z');
  assert.deepEqual(
    parts.map(({ name }) => name),
    [...packages, 'My AI Tokens', ...Array(5).fill('Node.js')]
  );
  // Each package has the Node.js for its system.
  const inside = (kind: Kind) =>
    relationships
      .filter(
        ({ spdxElementId, relationshipType }) =>
          relationshipType === 'CONTAINS' && spdxElementId === parts.find(({ name }) => name === nameOf(kind))!.SPDXID
      )
      .map(({ relatedSpdxElement }) => parts.find(({ SPDXID }) => SPDXID === relatedSpdxElement)!.downloadLocation)
      .at(-1);
  for (const kind of kinds) {
    const [system, processor] = kind.split('.')[0].split('-');
    const node = { windows: 'win', macos: 'darwin', linux: 'linux' }[system];
    assert.ok(inside(kind)!.includes(`-${node}-${processor}.`), `${kind}: ${inside(kind)}`);
  }
  const ids = new Set(['SPDXRef-DOCUMENT', ...parts.map(({ SPDXID }) => SPDXID)]);
  assert.equal(relationships.length, 3 * packages.length);
  for (const { spdxElementId, relatedSpdxElement } of relationships) assert.ok(ids.has(spdxElementId) && ids.has(relatedSpdxElement));
});

test('every package is built and tried on a computer of its kind, and signing takes all of them', () => {
  for (const name of ['release', 'verify-release']) {
    assert.ok(read(`.github/workflows/${name}.yml`).includes(`\n        os: [${machines.join(', ')}]\n`), name);
  }
  // Every change is tried on the same computers, and not only a release.
  const [, checks] = read('.github/workflows/ci.yml').split('\njobs:\n');
  for (const machine of machines) assert.ok(new RegExp(`(os: \\[|runs-on: |, )${machine}[,\\]\\n]`).test(checks), machine);
});

test('what is typed for signing is a known step, and a Mac is only a name', async () => {
  assert.deepEqual(
    [readArguments(['ready']), readArguments(['page']), readArguments(['release', '--mac', 'me@mac.example'])],
    [{ step: 'ready' }, { step: 'page' }, { step: 'release', mac: 'me@mac.example' }]
  );
  for (const bad of [
    [],
    ['Release'],
    ['constructor'],
    ['release'],
    ['release', '--mac'],
    ['release', 'me@mac'],
    ['local', '--mac', 'me@mac', 'more'],
    ['ready', '--mac', '']
  ]) {
    assert.throws(() => readArguments(bad), /^Error: Say /, bad.join(' '));
  }
  await fuzz(random => {
    const typed = Array.from({ length: random.between(0, 4) }, () =>
      random.pick([...stepNames, '--mac', '-oProxyCommand=x', '-l', 'a@-b', 'a b', 'a;b', '$(x)', 'me@mac', '192.0.2.7', ''])
    );
    let answer;
    try {
      answer = readArguments(typed);
    } catch {
      return;
    }
    // Whatever comes through can be given to ssh.
    if (answer.mac !== undefined) assert.ok(['me@mac', '192.0.2.7', ...stepNames].includes(answer.mac), answer.mac);
    else assert.equal(typed.length, 1);
  });
});

test('a signed app differs from the one GitHub has built only by its signature', t => {
  const work = mkdtempSync(path.join(tmpdir(), 'my-ai-tokens-signed-'));
  const at = (side: string, name: string) => path.join(work, side, bundle, name);
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const write = (side: string, name: string, text: string) => {
    mkdirSync(path.dirname(at(side, name)), { recursive: true });
    writeFileSync(at(side, name), text);
  };
  for (const side of ['before', 'after']) {
    for (const name of [program, 'Contents/Info.plist', 'Contents/Resources/app/server.ts']) write(side, name, 'same');
  }
  const changes = () => changesBySigning(path.join(work, 'before'), path.join(work, 'after'));
  write('after', program, 'signed');
  write('after', 'Contents/_CodeSignature/CodeResources', 'x');
  write('after', 'Contents/CodeResources', 'x');
  assert.deepEqual(changes(), []);
  write('after', 'Contents/Resources/app/server.ts', 'other');
  write('after', 'Contents/Resources/more', 'x');
  rmSync(at('after', 'Contents/Info.plist'));
  assert.deepEqual(
    changes().sort(),
    ['Contents/Info.plist', 'Contents/Resources/app/server.ts', 'Contents/Resources/more'].map(name => `${bundle}/${name}`)
  );
  rmSync(at('after', program));
  assert.ok(changes().includes(`${bundle}/${program}`), 'a missing program is never fine');
});

test('only a valid signature of our certificate, with a timestamp, is enough', async t => {
  const ours = 'a'.repeat(64);
  const good = { status: 'Valid', certificate: ours, timestamped: true };
  assert.deepEqual(signatureProblems('x', good, ours), []);
  assert.match(signatureProblems('x', { ...good, status: 'HashMismatch' }, ours).join(), /"HashMismatch"/);
  assert.match(signatureProblems('x', { ...good, certificate: 'b'.repeat(64) }, ours).join(), /another certificate/);
  assert.match(signatureProblems('x', { ...good, timestamped: false }, ours).join(), /no timestamp/);
  assert.deepEqual(
    [
      daysLeft('2027-01-03T00:00:00Z', Date.parse('2027-01-01T12:00:00Z')),
      daysLeft('2027-01-01T00:00:00Z', Date.parse('2027-01-02T12:00:00Z'))
    ],
    [1, -2]
  );
  if (process.platform !== 'win32') return;
  // Node.js for Windows is signed, by somebody else.
  const folder = mkdtempSync(path.join(tmpdir(), "my-ai-tokens-'signed & $x-"));
  const copy = path.join(folder, 'node.exe');
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  cpSync(process.execPath, copy);
  const theirs = await signatureOf(copy);
  assert.deepEqual([theirs.status, theirs.timestamped], ['Valid', true]);
  assert.match(theirs.certificate, /^[0-9a-f]{64}$/);
  assert.match(signatureProblems('node.exe', theirs).join(), /another certificate/);
  assert.deepEqual(signatureProblems('node.exe', theirs, theirs.certificate), []);
  const bytes = readFileSync(copy);
  bytes[bytes.length >> 1] ^= 1;
  writeFileSync(copy, bytes);
  assert.equal((await signatureOf(copy)).status, 'HashMismatch');
  writeFileSync(copy, 'no program');
  assert.notEqual((await signatureOf(copy)).status, 'Valid');
});
