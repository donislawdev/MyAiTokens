// Projects that come with their own Git settings: looking at one runs none of the programs that those settings name.
import assert from 'node:assert/strict';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { capture } from '../src/project/commands.ts';
import { listFiles } from '../src/project/file-list.ts';
import { inTurn, ownFilters, parseSettings, type Entry } from '../src/project/git-command.ts';
import { gitChanges, gitCommit, gitDiff, gitReview, gitStatus } from '../src/project/git.ts';
import { rootPath } from '../src/project/paths.ts';
import { installed } from '../src/project/programs.ts';
import { appFolder } from '../src/project/runtime.ts';
import { searchFiles } from '../src/project/search.ts';
import { Workspace } from '../src/project/workspace.ts';
import { fixture } from './support/app.ts';
import { fuzz } from './support/random.ts';

async function project(t: TestContext, settings = '') {
  const root = await rootPath(await fixture(t));
  const git = async (...args: string[]) => {
    const run = await capture('git', args, root);
    assert.equal(run.code, 0, run.output);
    return run.output;
  };
  await git('init', '--quiet');
  await fs.appendFile(
    path.join(root, '.git/config'),
    '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n[core]\n\tautocrlf = false\n'
  );
  await fs.writeFile(path.join(root, 'a.txt'), 'one\n');
  await fs.writeFile(path.join(root, 'same.txt'), 'same\n');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'first');
  await fs.writeFile(path.join(root, 'a.txt'), 'two\n');
  if (settings) await fs.appendFile(path.join(root, '.git/config'), settings);
  return { root, git, mark: path.join(root, 'it-ran') };
}
// Git runs these through its own shell, on Windows as well.
const program = "sh -c 'echo x > it-ran; cat'";
// Everything in the app that looks at a project with Git.
const look = (root: string) =>
  Promise.all([
    gitStatus(root),
    gitDiff(root),
    gitDiff(root, 'a.txt'),
    gitReview(root, {}),
    gitReview(root, { view: 'stat' }),
    gitReview(root, { view: 'log' }),
    gitReview(root, { view: 'log', path: 'a.txt' }),
    gitReview(root, { view: 'log', contains: 'one' }),
    gitReview(root, { view: 'lines', path: 'a.txt', start_line: 1 }),
    listFiles(new Workspace(root)),
    searchFiles(new Workspace(root), 'two')
  ]);
const planted: Record<string, { settings: string; attributes?: string; trigger: string[]; commits?: boolean }> = {
  'a program that watches the files': { settings: `[core]\n\tfsmonitor = "${program}"\n`, trigger: ['status'] },
  'a filter': { settings: `[filter "x"]\n\tclean = "${program}"\n`, attributes: '* filter=x\n', trigger: ['diff'], commits: true },
  'a filter with a name that has dots': {
    settings: `[filter "a.b c"]\n\tclean = "${program}"\n\trequired = true\n`,
    attributes: '* filter=a.b\n* filter=x\n[attr]y filter=x\n',
    trigger: ['status']
  },
  'a filter with the name of Git LFS': {
    settings: `[filter "lfs"]\n\tprocess = "${program}"\n\trequired = false\n`,
    attributes: '* filter=lfs\n',
    trigger: ['diff']
  },
  'a program that makes files readable for a comparison': {
    settings: `[diff "x"]\n\ttextconv = "sh -c 'echo x > it-ran; cat $0'"\n`,
    attributes: '* diff=x\n',
    trigger: ['log', '-Sone']
  },
  'hooks in another folder': { settings: '[core]\n\thooksPath = hooks\n', trigger: ['status'] }
};

describe('a project with its own Git settings', { concurrency: true }, () => {
  for (const [name, { settings, attributes, trigger, commits }] of Object.entries(planted)) {
    test(`${name} does not run by looking at the project`, async t => {
      const { root, mark } = await project(t, settings);
      if (attributes) await fs.writeFile(path.join(root, '.gitattributes'), attributes);
      // Git writes its index when a file has another time than the last time it looked, and that starts this hook.
      await fs.mkdir(path.join(root, 'hooks'));
      await fs.writeFile(path.join(root, 'hooks/post-index-change'), '#!/bin/sh\necho x > it-ran\n', { mode: 0o755 });
      const touch = (time: number) => fs.utimes(path.join(root, 'same.txt'), time, time);
      await touch(1e9);
      const [status] = await look(root);
      assert.ok(!existsSync(mark));
      assert.ok(status.available);
      assert.ok(status.files.some(file => file.path === 'a.txt'));
      const filter = /^\[filter "(.*)"/.exec(settings)?.[1];
      assert.deepEqual(status.skippedFilters, filter === undefined ? undefined : [filter]);
      if (commits) {
        // A commit is the decision of the person, and without its filter a file would be stored in another form than the project wants.
        await gitCommit(root, 'second', ['a.txt']);
        assert.ok(existsSync(mark));
        await fs.rm(mark);
      }
      // Without this protection it does run. Otherwise this test would look for something that never happens.
      if (name !== 'a filter with a name that has dots') {
        await fs.writeFile(path.join(root, 'a.txt'), 'three\n');
        await touch(1.1e9);
        await capture('git', trigger, root);
        assert.ok(existsSync(mark), 'the canary');
      }
    });
  }

  // Git LFS writes its own hooks into whatever folder is set for them, also when it only compares a file.
  test(
    'Git LFS does its work and writes no hooks, neither in the project nor in the app',
    { skip: !installed('git-lfs').length && 'Git LFS is not on this computer' },
    async t => {
      const { root } = await project(
        t,
        '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n'
      );
      await fs.writeFile(path.join(root, '.gitattributes'), 'a.txt filter=lfs diff=lfs\n');
      const hooks = path.join(root, '.git/hooks/pre-push');
      const folders = [appFolder, path.join(appFolder, 'src/project')];
      const inside = () => Promise.all(folders.map(folder => fs.readdir(folder)));
      const before = await inside();
      const [status, diff] = await look(root);
      assert.ok(status.available);
      assert.equal(status.skippedFilters, undefined);
      assert.match(diff, /\+oid sha256:/);
      assert.deepEqual(await inside(), before);
      assert.ok(!existsSync(hooks));
      await capture('git', ['diff'], root);
      assert.ok(existsSync(hooks), 'the canary');
    }
  );

  test('comparisons that need a filter wait for each other in one folder, also after one that failed', async () => {
    let running = 0;
    let most = 0;
    const work =
      (fails = false) =>
      async () => {
        most = Math.max(most, ++running);
        await new Promise(resolve => setTimeout(resolve, 5));
        running--;
        if (fails) throw new Error('no');
        return most;
      };
    const all = await Promise.allSettled([inTurn('a', work()), inTurn('a', work(true)), inTurn('a', work())]);
    assert.deepEqual([all.map(({ status }) => status), most], [['fulfilled', 'rejected', 'fulfilled'], 1]);
    await Promise.all([inTurn('a', work()), inTurn('b', work())]);
    assert.equal(most, 2, 'two folders do not wait for each other');
  });

  test('settings that point to another folder do not show the files there', async t => {
    const { root } = await project(t);
    const other = await rootPath(await fixture(t));
    await fs.writeFile(path.join(other, 'a.txt'), 'a private diary\n');
    await fs.appendFile(path.join(root, '.git/config'), `[core]\n\tworktree = "${other.replaceAll('\\', '/')}"\n`);
    await Promise.all([gitDiff(root), gitReview(root, {}), gitChanges(root)].map(attempt => assert.rejects(attempt, /another folder/)));
    const status = await gitStatus(root);
    assert.ok(!status.available);
    assert.match(status.message, /another folder/);
  });

  test('a setting that points to the project itself changes nothing', async t => {
    const { root } = await project(t);
    await fs.appendFile(path.join(root, '.git/config'), `[core]\n\tworktree = "${root.replaceAll('\\', '/')}"\n`);
    assert.match(await gitDiff(root), /\+two/);
  });

  test('a commit runs the hooks of the project', async t => {
    const { root } = await project(t);
    await fs.writeFile(path.join(root, '.git/hooks/pre-commit'), '#!/bin/sh\necho no thanks\nexit 1\n', { mode: 0o755 });
    await assert.rejects(gitCommit(root, 'second', ['a.txt']), /no thanks/);
  });
});

test('every filter of a project is replaced, and those of the person stay as they are', () =>
  fuzz(random => {
    const names = ['x', 'lfs', 'a.b', 'A "q"', 'ż\\'];
    const parts = ['clean', 'smudge', 'process', 'required'];
    const scopes = ['system', 'global', 'local', 'worktree', 'command'];
    const entries: Entry[] = Array.from({ length: random.between(0, 8) }, () => ({
      scope: random.pick(scopes),
      key: random.pick([`filter.${random.pick(names)}.${random.pick(parts)}`, 'core.worktree', 'lfs.extension.z.clean']),
      value: random.pick(['evil', 'a\nb', '', 'true', 'git-lfs clean -- %f', 'git-lfs filter-process'])
    }));
    const read = parseSettings(entries.map(({ scope, key, value }) => `${scope}\0${key}\n${value}\0`).join(''));
    assert.deepEqual(read, entries);
    const { replaced, names: skipped } = ownFilters(entries);
    const isOwn = ({ scope }: Entry) => scope === 'system' || scope === 'global';
    // What Git uses in the end: the replacement, or the last one that it finds.
    const used = (name: string, part: string) =>
      replaced[`filter.${name}.${part}`] ?? entries.findLast(({ key }) => key === `filter.${name}.${part}`)?.value;
    const own = (name: string, part: string) => entries.findLast(entry => isOwn(entry) && entry.key === `filter.${name}.${part}`)?.value;
    const lfsItself: Record<string, string> = { clean: 'git-lfs clean -- %f', process: 'git-lfs filter-process', required: 'true' };
    for (const name of names) {
      for (const part of parts) {
        const value = used(name, part);
        if (!value || value === 'false') continue;
        assert.ok(value === own(name, part) || (name === 'lfs' && value === lfsItself[part]), `${name}.${part}: ${value}`);
      }
    }
    if (entries.some(entry => entry.key.startsWith('lfs.extension.') && !isOwn(entry))) {
      assert.ok(!used('lfs', 'clean') && !used('lfs', 'process'));
    }
    // A filter that Git requires can do its work, or is not required any more.
    for (const name of skipped.filter(name => used(name, 'required') === 'true')) {
      assert.ok(used(name, 'process') || !entries.some(({ key }) => key === `filter.${name}.process`), name);
    }
    // Without anything from the project, nothing is touched.
    if (entries.every(isOwn)) {
      assert.deepEqual(replaced, {});
      assert.deepEqual(skipped, []);
    }
  }));

test('settings that cannot be read end as text without meaning, not as an error', () =>
  fuzz(random => {
    const text = Array.from({ length: random.between(0, 12) }, () =>
      random.pick(['\0', '\n', 'filter.', 'x', '.clean', 'local', '=', 'ż'])
    ).join('');
    for (const { scope, key, value } of parseSettings(text)) {
      assert.ok([scope, key, value].every(part => typeof part === 'string' && !part.includes('\0')));
    }
    ownFilters(parseSettings(text));
  }));
