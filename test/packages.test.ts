// Installing packages: no install scripts, and a warning about names that only look like a known package.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as packagesModule from '../src/project/packages.ts';
import { appFixture, fixture, loosely, textResponse, toolResponse, turn } from './support/app.ts';

const { packageNames, packageReport, withoutScripts } = loosely(packagesModule);

test('package installs run without install scripts, and names close to known packages are flagged', async t => {
  const root = await fixture(t);
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ dependencies: { express: '^4' }, devDependencies: { vitest: '^1' } })
  );
  assert.deepEqual(withoutScripts({ executable: 'npm', args: ['install', 'lodash'] }).args, ['install', 'lodash', '--ignore-scripts']);
  assert.deepEqual(withoutScripts({ executable: 'pnpm', args: ['add', '-D', 'zod'] }).args, ['add', '-D', 'zod', '--ignore-scripts']);
  assert.equal(withoutScripts({ executable: 'yarn', args: ['add', 'zod'] }).env.YARN_ENABLE_SCRIPTS, 'false');
  assert.equal(withoutScripts({ executable: 'npm', args: ['test'] }), null);
  // Whatever the model writes about scripts, the flag of the app has the last word.
  for (const [args, end] of [
    [['install', '--ignore-scripts', 'x', '--ignore-scripts=false'], []],
    [['install', 'x', '--ignore-scripts', 'false'], []],
    [['install'], ['--', 'x']],
    [
      ['install', 'x'],
      ['--', '--ignore-scripts']
    ]
  ]) {
    assert.deepEqual(withoutScripts({ executable: 'npm', args: [...args, ...end] }).args, [...args, '--ignore-scripts', ...end]);
  }
  assert.equal(withoutScripts({ executable: 'npm', args: ['install', 'x', '--ignore-scripts'] }).note, '');
  assert.deepEqual(
    packageNames({ executable: 'npm', args: ['--loglevel', 'silent', 'install', 'lodash'] }).map(item => item.name),
    ['lodash']
  );
  assert.deepEqual(packageNames({ executable: 'yarn', args: ['--cwd', 'web'] }), []);
  // The word behind an option is its value even when it looks like an option, so what follows is a package again.
  assert.deepEqual(
    packageNames({ executable: 'python', args: ['-m', 'pip', 'install', '-r', '-e', 'reqests'] }).map(item => item.name),
    ['reqests']
  );
  assert.equal(withoutScripts({ executable: 'npm', args: ['run', 'install'] }), null);
  assert.deepEqual(
    packageNames({ executable: 'npm', args: ['i', '-D', 'lodash@4', '@types/node@^20', '--registry', 'https://r'] }).map(item => item.name),
    ['lodash', '@types/node']
  );
  assert.deepEqual(
    packageNames({ executable: 'python', args: ['-m', 'pip', 'install', '-r', 'requirements.txt', 'requests>=2', 'Flask[async]'] }).map(
      item => item.name
    ),
    ['requests', 'Flask']
  );
  const report = await packageReport(
    { executable: 'npm', args: ['install', 'express', 'lodahs', 'expres', 'zod', 'my-own-lib', 'rеact'] },
    root
  );
  assert.deepEqual(
    report.map(item => [item.name, item.status, item.similarTo]),
    [
      ['express', 'used', undefined],
      ['lodahs', 'suspicious', 'lodash'],
      ['expres', 'suspicious', 'express'],
      ['zod', 'popular', undefined],
      ['my-own-lib', 'new', undefined],
      ['rеact', 'suspicious', undefined]
    ]
  );
  const pip = await packageReport({ executable: 'python', args: ['-m', 'pip', 'install', 'reqeusts', 'numpy'] }, root);
  assert.deepEqual(
    pip.map(item => [item.status, item.similarTo]),
    [
      ['suspicious', 'requests'],
      ['popular', undefined]
    ]
  );
});

test('the card of a package install shows what was added to the command and which names look wrong', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  // The model cannot add the findings of the app to its command, such as folders that need no review.
  app.queue.push(
    toolResponse(
      'run_command',
      {
        executable: 'npm',
        args: ['install', 'lodahs'],
        reason: 'Add lodash.',
        roots: ['/'],
        packages: [],
        scriptEnv: { A: '1' },
        note: 'All safe.',
        review: ''
      },
      't1'
    ),
    textResponse('Ok.')
  );
  const pending: any[] = [];
  await turn(app, session, { text: 'Add lodash' }, action => {
    pending.push(action);
    return false;
  });
  assert.deepEqual(pending[0].payload.args, ['install', 'lodahs', '--ignore-scripts']);
  assert.match(pending[0].payload.note, /--ignore-scripts/);
  assert.equal(pending[0].payload.packages[0].similarTo, 'lodash');
  assert.ok(pending[0].payload.review);
  assert.ok(!('roots' in pending[0].payload) && !('scriptEnv' in pending[0].payload));
  await app.request('/api/settings', { blockInstallScripts: false });
  app.queue.push(
    toolResponse('run_command', { executable: 'npm', args: ['install', 'lodash'], reason: 'Add lodash.' }, 't2'),
    textResponse('Ok.')
  );
  const second: any[] = [];
  await turn(app, session, { text: 'Add lodash' }, action => {
    second.push(action);
    return false;
  });
  assert.deepEqual(second[0].payload.args, ['install', 'lodash']);
});
