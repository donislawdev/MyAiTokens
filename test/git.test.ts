// Git: the panel, diffs, and commits.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import * as commandsModule from '../src/project/commands.ts';
import { gitReview } from '../src/project/git.ts';
import * as gitModule from '../src/project/git.ts';
import { rootPath } from '../src/project/paths.ts';
import { listFiles } from '../src/project/file-list.ts';
import { searchFiles } from '../src/project/search.ts';
import { Workspace } from '../src/project/workspace.ts';
import { appFixture, fixture, loosely } from './support/app.ts';
import { fuzz } from './support/random.ts';

const { capture } = loosely(commandsModule);
const { gitCommit, gitDiff, gitStatus, parseStatus } = loosely(gitModule);

// Starting Git takes a fifth of a second on some computers, so the settings are written directly, and questions that change nothing are
// asked at the same time.
async function gitRepo(root) {
  assert.equal((await capture('git', ['init', '--quiet'], root)).code, 0);
  await fs.appendFile(path.join(root, '.git/config'), '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n');
}

describe('Git', { concurrency: true }, () => {
  test('git_diff shows uncommitted changes, a summary, and a range, pages long output, and keeps secrets and options out', async t => {
    const root = await fixture(t);
    const git = (...args) => capture('git', args, root);
    await gitRepo(root);
    await fs.writeFile(path.join(root, 'app.js'), 'one\n');
    await fs.writeFile(path.join(root, '.env'), 'SECRET=1\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'first');
    await fs.writeFile(path.join(root, 'app.js'), 'one\ntwo\n');
    await git('commit', '-q', '-am', 'second');
    await fs.writeFile(path.join(root, 'app.js'), 'one\ntwo\nthree\n');
    await fs.writeFile(path.join(root, '.env'), 'SECRET=2\n');
    const working = await gitReview(root, {});
    assert.match(working, /\+three/);
    assert.ok(!working.includes('SECRET'));
    await Promise.all(
      (
        [
          [{ view: 'stat' }, /app\.js \| 1 \+/],
          [{ base: 'HEAD~1', head: 'HEAD' }, /\+two/],
          [{ view: 'log', base: 'HEAD~1' }, /No differences|second/],
          [{ view: 'log' }, /second/],
          [{ path: 'app.js' }, /\+three/]
        ] as const
      ).map(async ([request, expected]) => assert.match(await gitReview(root, request), expected))
    );
    await assert.rejects(gitReview(root, { base: '--output=owned.txt' }), /Invalid base/);
    await assert.rejects(gitReview(root, { base: 'a..b' }), /Invalid base/);
    await assert.rejects(gitReview(root, { head: 'HEAD' }), /needs a base/);
    for (const path of [null, 5, ['a.txt'], {}, '', '../a.txt', '.env']) {
      for (const view of ['diff', 'log', 'lines'])
        await assert.rejects(gitReview(root, { view, path, start_line: 1 }), /outside the workspace/);
    }
    await assert.rejects(gitReview(root, { path: '.env' }), /excluded/);
    // Long output is paged and says how to continue.
    await fs.writeFile(path.join(root, 'app.js'), Array.from({ length: 6000 }, (_, index) => `line number ${index}`).join('\n'));
    const page = await gitReview(root, {});
    assert.match(page, /Call git_diff again with offset=\d+/);
    const offset = Number(page.match(/offset=(\d+)/)![1]);
    assert.match(await gitReview(root, { offset }), /characters \d+-\d+ of \d+/);
  });

  test('git_diff shows which commits changed a file, a text, or some lines, also under the name the file had before', async t => {
    const root = await fixture(t);
    const git = (...args) => capture('git', args, root);
    await gitRepo(root);
    const commit = async (name: string, text: string, message: string) => {
      await fs.writeFile(path.join(root, name), text);
      await git('add', '-A');
      await git('commit', '-q', '-m', message);
    };
    await commit('old.js', 'one\ntwo\nthree\n', 'Start');
    await commit('.env', 'SECRET=1\n', 'Add a secret');
    await commit('other.js', 'const other = 1;\n', 'Add the other one');
    await git('mv', 'old.js', 'app.js');
    await git('commit', '-q', '-m', 'Give it a better name');
    await commit('app.js', 'one\nTWO\nthree\n', 'Say it louder');
    const messages = async (request: object) =>
      (await gitReview(root, request))
        .split('\n')
        .filter(line => /^[a-f\d]{7,} \d{4}-\d\d-\d\d /.test(line))
        .map(line => line.replace(/^\S+ \S+ /, ''));
    assert.deepEqual(await messages({ view: 'log', path: 'app.js' }), ['Say it louder', 'Give it a better name', 'Start']);
    assert.deepEqual(await messages({ view: 'log', path: 'app.js', base: 'HEAD~1' }), ['Say it louder']);
    assert.deepEqual(await messages({ view: 'log', contains: 'other' }), ['Add the other one']);
    assert.deepEqual(await messages({ view: 'log', contains: 'SECRET' }), []);
    assert.deepEqual(await messages({ view: 'lines', path: 'app.js', start_line: 2, end_line: 2 }), ['Say it louder', 'Start']);
    assert.match(await gitReview(root, { view: 'lines', path: 'app.js', start_line: 2 }), /-two\n\+TWO/);
    const refused: [object, RegExp][] = [
      [{ view: 'log', path: '.env' }, /excluded/],
      [{ view: 'log', contains: '' }, /1 to 500/],
      [{ view: 'lines', path: '.env', start_line: 1 }, /excluded/],
      [{ view: 'lines', start_line: 1 }, /needs the path/],
      [{ view: 'lines', path: 'app.js', start_line: 0 }, /start_line/],
      [{ view: 'lines', path: 'app.js', start_line: 3, end_line: 2 }, /start_line/],
      [{ view: 'lines', path: 'app.js', start_line: 900 }, /has only 3 lines/]
    ];
    for (const [request, reason] of refused) await assert.rejects(gitReview(root, request), reason);
  });

  test('git status output is parsed, including renames and untracked files', () => {
    const parsed = parseStatus('## main...origin/main [ahead 1]\0 M src/a.js\0?? new file.txt\0R  new.js\0old.js\0A  .env\0');
    assert.equal(parsed.branch, 'main');
    assert.equal(parsed.tracking, 'origin/main [ahead 1]');
    assert.deepEqual(
      parsed.files.map(file => [file.status, file.path, file.original, file.sensitive]),
      [
        [' M', 'src/a.js', undefined, false],
        ['??', 'new file.txt', undefined, false],
        ['R ', 'new.js', 'old.js', false],
        ['A ', '.env', undefined, true]
      ]
    );
    assert.equal(parseStatus('## No commits yet on main\0').branch, 'No commits yet on main');
  });

  test('every changed file is listed under its own name, whatever characters it has', () =>
    fuzz(random => {
      const name = () =>
        Array.from({ length: random.between(1, 8) }, () => random.pick(['a', 'ż', ' ', '\n', '"', '\\', '/', '->', '##', 'R ', '?'])).join(
          ''
        );
      const files = Array.from({ length: random.between(0, 6) }, () => {
        const status = random.pick([' M', '??', 'A ', 'R ', ' D', 'C ', 'RM', 'UU']);
        return { status, path: name(), original: /[RC]/.test(status) ? name() : undefined };
      });
      const output = `## main\0${files.map(file => `${file.status} ${file.path}\0${file.original === undefined ? '' : `${file.original}\0`}`).join('')}`;
      const read = text => parseStatus(text).files.map(({ status, path: file, original }) => ({ status, path: file, original }));
      assert.deepEqual(read(output), files);
      // Output that was cut in the middle of a name does not show half of it.
      const cut = random.between(8, output.length);
      for (const file of read(output.slice(0, cut))) {
        assert.ok(
          files.some(item => item.path === file.path),
          JSON.stringify(file)
        );
      }
    }));

  test('files with secrets are left out of what the model sees of a diff, a listing, and a search', async t => {
    const root = await rootPath(await fixture(t));
    await gitRepo(root);
    const secrets = [
      '.ENV',
      '.env-prod',
      'Server.PEM',
      'id_ecdsa',
      'id_rsa.pub',
      '.git-credentials',
      '.envrc',
      'credentials.json',
      '.kube/config',
      '.docker/config.json',
      'data.db',
      'old.kdbx.bak',
      'a/.ssh/known'
    ];
    const write = async (text: string) => {
      for (const file of [...secrets, 'open.txt', '.docker/nginx.conf']) {
        await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
        await fs.writeFile(path.join(root, file), `${text} ${file}\n`);
      }
    };
    await write('first');
    await capture('git', ['add', '-A', '-f'], root);
    await capture('git', ['commit', '-q', '-m', 'x'], root);
    await write('second');
    const workspace = new Workspace(root);
    const [diff, stat, { files }, found] = await Promise.all([
      gitReview(root, {}),
      gitReview(root, { view: 'stat' }),
      listFiles(workspace),
      searchFiles(workspace, 'second')
    ]);
    assert.match(diff, /\+second open\.txt/);
    assert.match(diff, /\+second \.docker\/nginx\.conf/);
    for (const file of secrets) {
      assert.ok(!diff.includes(`second ${file}`), `diff shows ${file}`);
      assert.ok(!stat.includes(file), `summary shows ${file}`);
    }
    assert.deepEqual(files, ['.docker/nginx.conf', 'open.txt']);
    assert.deepEqual(found.matches.map(match => match.path).sort(), ['.docker/nginx.conf', 'open.txt']);
  });

  test('hundreds of files with long names are committed together', async t => {
    // More characters than Windows allows in one command.
    const root = await rootPath(await fixture(t));
    const folder = 'packages/a-rather-long-name-of-a-package/src';
    await gitRepo(root);
    await fs.mkdir(path.join(root, folder), { recursive: true });
    const files = Array.from({ length: 600 }, (_, index) => `${folder}/a-file-with-a-long-name-[${index}].txt`);
    for (let start = 0; start < files.length; start += 100) {
      await Promise.all(files.slice(start, start + 100).map(file => fs.writeFile(path.join(root, file), 'x')));
    }
    await fs.writeFile(path.join(root, 'left.txt'), 'x');
    assert.ok(files.join(' ').length > 32767);
    assert.match(await gitCommit(root, 'Add many', files), /600 files changed/);
    assert.deepEqual(
      (await gitStatus(root)).files.map(file => file.path),
      ['left.txt']
    );
  });

  test('the Git panel lists changes, shows diffs, and commits only the chosen files', async t => {
    const root = await rootPath(await fixture(t));
    await gitRepo(root);
    await fs.writeFile(path.join(root, 'a.txt'), 'one\n');
    await fs.writeFile(path.join(root, 'b.txt'), 'two\n');
    await fs.writeFile(path.join(root, '.env'), 'SECRET=1\n');
    let status = await gitStatus(root);
    assert.equal(status.available, true);
    assert.deepEqual(status.files.map(file => file.path).sort(), ['.env', 'a.txt', 'b.txt']);
    assert.equal(status.files.find(file => file.path === '.env').sensitive, true);
    await Promise.all([
      assert.rejects(gitCommit(root, 'x', ['.env']), /secret/),
      assert.rejects(gitCommit(root, 'x', ['missing.txt']), /no changes/),
      assert.rejects(gitCommit(root, '   ', ['a.txt']), /commit message/),
      assert.rejects(gitCommit(root, 'x', []), /at least one file/)
    ]);
    assert.match(await gitCommit(root, 'Add a', ['a.txt']), /Add a/);
    status = await gitStatus(root);
    assert.deepEqual(status.files.map(file => file.path).sort(), ['.env', 'b.txt']);
    await fs.writeFile(path.join(root, 'a.txt'), 'one\nchanged\n');
    const [one, all] = await Promise.all([
      gitDiff(root, 'a.txt'),
      gitDiff(root),
      assert.rejects(gitDiff(root, 'b.txt'), /not tracked/),
      assert.rejects(gitDiff(root, 'nope.txt'), /no changes/),
      assert.rejects(gitDiff(root, ':(top)a.txt'), /no changes/)
    ]);
    assert.match(one, /\+changed/);
    assert.match(all, /a\.txt/);
  });

  test('Git routes work for Code conversations only, and a plain folder is reported as not a repository', async t => {
    const app = await appFixture(t);
    const chat = await app.create('chat');
    const code = await app.create('code');
    const plain = await (await app.request(`/api/sessions/${code.id}/git`)).json();
    assert.equal(plain.available, false);
    assert.match(plain.message, /not a Git repository/);
    await gitRepo(app.root);
    await fs.writeFile(path.join(app.root, 'a.txt'), 'hello\n');
    assert.equal((await app.request(`/api/sessions/${chat.id}/git`)).status, 400);
    // The test app keeps its database inside the project folder, so other untracked files are listed too.
    const status = await (await app.request(`/api/sessions/${code.id}/git`)).json();
    assert.equal(status.available, true);
    assert.ok(status.files.some(file => file.path === 'a.txt'));
    assert.equal((await app.request(`/api/sessions/${code.id}/git/diff?path=nope`)).status, 400);
    assert.equal((await app.request(`/api/sessions/${code.id}/git/commit`, { message: 'First', paths: ['a.txt'] })).status, 200);
    assert.equal((await app.request(`/api/sessions/${code.id}/git/commit`, { message: 'Again', paths: ['a.txt'] })).status, 400);
    assert.ok(!(await (await app.request(`/api/sessions/${code.id}/git`)).json()).files.some(file => file.path === 'a.txt'));
  });
});
