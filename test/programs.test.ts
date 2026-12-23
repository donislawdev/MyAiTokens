// Starting other programs: which file really starts, and what is left of it afterwards.
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { capture, runCommand, watchEnd } from '../src/project/commands.ts';
import { Processes } from '../src/project/processes.ts';
import { findProgram, installed, type Computer } from '../src/project/programs.ts';
import { fixture } from './support/app.ts';
import { until } from './support/helpers.ts';
import { fuzz } from './support/random.ts';

test('only a full folder of PATH can hold a program, and the first one that has it wins', () =>
  fuzz(random => {
    const windows = random.pick([true, false]);
    const { join, delimiter, isAbsolute } = windows ? path.win32 : path.posix;
    const folders = windows
      ? ['C:\\tools', '"C:\\Program Files\\Git\\cmd"', '', '.', 'bin', '\\\\server\\share', 'C:bin']
      : ['/usr/bin', '/opt/a b', '', '.', 'bin', '~/bin'];
    const searched = Array.from({ length: random.between(0, 6) }, () => random.pick(folders));
    const extensions = windows ? ['.exe', '.com', '.cmd', ''] : [''];
    const files = new Set(
      folders.flatMap(folder =>
        extensions.filter(() => random.between(0, 1)).map(extension => join(folder.replaceAll('"', ''), `tool${extension}`))
      )
    );
    const computer: Computer = {
      platform: windows ? 'win32' : 'linux',
      searched: random.pick([searched.join(delimiter), undefined]),
      exists: file => files.has(file)
    };
    const found = installed('tool', computer);
    for (const file of found) {
      assert.ok(isAbsolute(file) && files.has(file), file);
      if (windows) assert.match(file, /\.(exe|com)$/);
    }
    const first = (computer.searched === undefined ? [] : searched)
      .map(folder => folder.replaceAll('"', ''))
      .find(folder => isAbsolute(folder) && (windows ? ['tool.exe', 'tool.com'] : ['tool']).some(name => files.has(join(folder, name))));
    if (first === undefined) {
      assert.deepEqual(found, []);
      assert.throws(() => findProgram('tool', computer), { code: 'ENOENT' });
    } else {
      assert.equal(
        windows ? path.win32.dirname(found[0]) : path.posix.dirname(found[0]),
        path[windows ? 'win32' : 'posix'].dirname(join(first, 'tool'))
      );
    }
  }));

test('a program in the project with the name of a usual one is never started', async t => {
  const root = await fixture(t);
  const windows = process.platform === 'win32';
  // Any small program will do. If it was started, it would answer something else than Git.
  await fs.copyFile(
    windows ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe') : '/bin/echo',
    path.join(root, windows ? 'git.exe' : 'git')
  );
  // Some tools set this for the programs they start, and then Windows does not look into the current folder by itself.
  const kept = process.env.NoDefaultCurrentDirectoryInExePath;
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  t.after(() => {
    if (kept !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = kept;
  });
  assert.match((await capture('git', ['--version'], root)).output, /^git version \d/);
  await assert.rejects(capture('no-such-program-anywhere', [], root), { code: 'ENOENT' });
});

const alive = (id: number) => {
  try {
    process.kill(id, 0);
    return true;
  } catch {
    return false;
  }
};
// A program that starts another one, which holds on to the same output.
const parent = (after: string, detached = false, work = '') =>
  `const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {${work}}, 200)'], { detached: ${detached}, stdio: ['ignore', 'inherit', 'inherit'] }); console.log('child ' + child.pid); child.unref(); ${after}`;
const talks = 'console.log(1)';
// Ends the program in the background. It has started in the folder of its test, which cannot be deleted before that. One that talks may end by
// itself, because nobody reads it any more.
async function endChild(output: string) {
  const child = Number(/child (\d+)/.exec(output)?.[1]);
  assert.ok(child);
  try {
    process.kill(child);
  } catch {
    // It has ended already.
  }
  await until(() => !alive(child), 'the end of the program in the background');
}

test('stopping a command also stops what it has started', async t => {
  const result = await capture(process.execPath, ['-e', parent('setInterval(() => {}, 1000);')], await fixture(t), { timeout: 1500 });
  assert.equal(result.timedOut, true);
  const child = Number(/child (\d+)/.exec(result.output)?.[1]);
  assert.ok(child);
  await until(() => !alive(child), 'the end of the program that the command started');
});

test('a command that leaves a program running in the background still ends, and says so', async t => {
  const root = await fixture(t);
  const started = Date.now();
  const result = await runCommand({ executable: 'node', args: ['-e', parent('process.exit(0);', true)], ...{ reason: 'x' } }, root);
  await endChild(result.output);
  assert.equal(result.code, 0);
  assert.match(result.output, /still running, and its output is not read any more/);
  assert.ok(Date.now() - started < 30000);
});

test('a program in the background that never stops talking cannot keep a command from ending at its time limit', async t => {
  const started = Date.now();
  const result = await capture(process.execPath, ['-e', parent('process.exit(0);', true, talks)], await fixture(t), { timeout: 1500 });
  await endChild(result.output);
  assert.deepEqual([result.timedOut, result.left], [true, true]);
  assert.ok(Date.now() - started < 20000);
});

test('a background process that is stopped, or ends, is over, and what it left behind is not hidden', async t => {
  const root = await fixture(t);
  const processes = new Processes();
  const start = (script: string) => processes.start('a', { executable: 'node', args: ['-e', script], ...{ reason: 'x' } }, root);
  // Stopping reaches everything that the process started, and what that started. A program in between that has ended breaks this chain.
  const between = JSON.stringify(parent('process.exit(0);', true, talks));
  const [stopped, ended] = await Promise.all([
    start(`require('node:child_process').spawn(process.execPath, ['-e', ${between}], { stdio: 'inherit' }); setInterval(() => {}, 1000);`),
    start(parent('process.exit(3);', true))
  ]);
  await until(() => /child \d+\s+1\s+1/.test(processes.output(stopped.id)?.output ?? ''), 'the program in the background');
  const after = await processes.stop(stopped.id);
  await until(() => !processes.output(ended.id)?.running, 'the end of the other process');
  for (const { id } of [stopped, ended]) await endChild(processes.output(id)?.output ?? '');
  assert.deepEqual([after?.running, after?.left], [false, true]);
  assert.deepEqual([processes.output(ended.id)?.code, processes.output(ended.id)?.left], [3, true]);
  assert.deepEqual(processes.running(), []);
  assert.equal(await processes.stop('unknown'), null);
});

test('nobody waits for ever for a program that cannot be stopped, and nothing is done to one that is over', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const watched = () => {
    const child = new EventEmitter().on('error', () => {});
    let abandoned = 0;
    const ending = watchEnd(child as ChildProcess, () => abandoned++);
    return { child, ending, count: () => abandoned };
  };
  const stubborn = watched();
  stubborn.ending.stop();
  stubborn.child.emit('error', new Error('not allowed'));
  const over = watched();
  over.child.emit('exit');
  over.child.emit('close');
  over.ending.stop();
  t.mock.timers.tick(60000);
  assert.deepEqual([stubborn.count(), over.count()], [1, 0]);
});
