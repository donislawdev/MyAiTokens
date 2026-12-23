// What the auto-accept modes may do, and what always waits for a person.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as approvalModule from '../src/project/approval.ts';
import { allowedPath, rootPath } from '../src/project/paths.ts';
import * as safetyModule from '../src/safety.ts';
import { appFixture, collectEvents, fixture, loosely, textResponse, toolResponse, turn } from './support/app.ts';
import { fuzz, type Random } from './support/random.ts';
import { read, toolResults } from './support/helpers.ts';

const { autoApproves, commandReviewReason, sensitiveFile, validateCommand } = loosely(approvalModule);
const { hostsFile, isPasswordVault, isPrivateFile, looksSecret, mentionsHostsFile, SAFETY_PROMPT, secretPathArg, systemFolderReason } =
  loosely(safetyModule);

// Made up, and put together here, so that a scanner for leaked keys never takes this file for a real one.
const letters = 'abcdefghijklmnopqrstuvwxyz';
const samples = {
  anthropic: `sk-ant-${'api03'}-${letters}012345`,
  github: `ghp${'_'}${letters}0123456789`,
  amazon: `AKIA${letters.slice(0, 16).toUpperCase()}`,
  database: `postgres://admin:hunter22${'@'}db.example.com/app`,
  ssh: ['-----BEGIN', 'OPENSSH', 'PRIVATE', 'KEY-----'].join(' ')
};

test('auto-approval is limited to the chosen kinds and keeps risky commands manual', () => {
  const file = { kind: 'file', payload: {} };
  const command = args => ({ kind: 'command', payload: { executable: 'git', args, reason: 'test' } });
  assert.equal(autoApproves('manual', file), false);
  assert.equal(autoApproves('edits', file), true);
  assert.equal(autoApproves('edits', command(['status'])), false);
  assert.equal(autoApproves('all', command(['status'])), true);
  for (const args of [['push'], ['reset', '--hard'], ['-C', 'x', 'CLEAN'], ['checkout', '.']]) {
    assert.equal(autoApproves('all', command(args)), false, args.join(' '));
  }
  assert.equal(autoApproves('all', { kind: 'command', payload: { executable: 'npm', args: ['install'], reason: 'test' } }), false);
  assert.equal(autoApproves('all', { kind: 'web', payload: {} }), false);
});

test('auto-accept edits saves a file without a pending action but still asks for commands', async t => {
  let round = 0;
  const app = await appFixture(t, {
    message: async () => {
      round++;
      if (round === 1) return toolResponse('edit_file', { path: 'main.js', old_text: 'old', new_text: 'new' });
      if (round === 2) {
        return toolResponse('run_command', { executable: 'node', args: ['-e', 'console.log(1)'], reason: 'Check' }, 'tool-2');
      }
      return textResponse('Done.');
    }
  });
  await fs.writeFile(path.join(app.root, 'main.js'), 'old');
  await app.request('/api/settings', { autoApprove: 'edits' });
  const session = await app.create('code');
  const pending: any[] = [];
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Update main.js' }), async event => {
    if (event.type !== 'action' || event.data.status !== 'pending') return;
    pending.push(event.data.kind);
    await app.request(`/api/actions/${event.data.id}`, { approved: false });
  });
  assert.equal(await fs.readFile(path.join(app.root, 'main.js'), 'utf8'), 'new');
  assert.deepEqual(pending, ['command']);
});

test('files that decide what commands run are always reviewed, also in the auto-accept modes', async t => {
  for (const file of [
    'package.json',
    'packages/a/package.json',
    '.github/workflows/ci.yml',
    '.husky/pre-commit',
    'scripts/build.ps1',
    'run.cmd',
    'deploy.sh',
    'Makefile',
    'pyproject.toml',
    'tests/conftest.py',
    'AGENTS.md',
    '.vscode/tasks.json',
    'App.csproj'
  ]) {
    assert.equal(sensitiveFile(file), true, file);
    assert.equal(autoApproves('edits', { kind: 'file', payload: { path: file } }), false, file);
  }
  for (const file of ['src/app.js', 'README.md', 'docs/package.md', 'test/a.test.mjs']) {
    assert.equal(autoApproves('all', { kind: 'file', payload: { path: file } }), true, file);
  }
  assert.equal(autoApproves('all', { kind: 'file', payload: { path: 'scripts.txt', renameTo: 'scripts.sh' } }), false);
  // In the app: a normal file is saved at once, package.json waits for a decision and says why.
  const app = await appFixture(t);
  await app.request('/api/settings', { autoApprove: 'edits' });
  const session = await app.create('code');
  app.queue.push(
    toolResponse('create_file', { path: 'a.js', content: 'export const a = 1;\n' }, 't1'),
    toolResponse('create_file', { path: 'package.json', content: '{}\n' }, 't2'),
    textResponse('Done.')
  );
  const pending: any[] = [];
  await turn(app, session, { text: 'Create files' }, action => {
    pending.push(action);
    return true;
  });
  assert.deepEqual(
    pending.map(action => action.payload.path),
    ['package.json']
  );
  assert.match(pending[0].payload.review, /package\.json can change what commands/);
});

test('commands that name a secret file or carry a key, and new keys written into files, always need a person', () => {
  for (const arg of [
    '.env',
    'config/.env.local',
    '--env-file=.env',
    '~/.ssh/id_ed25519',
    'C:\\Users\\me\\.aws\\credentials',
    'server.pem',
    '.npmrc'
  ]) {
    assert.equal(secretPathArg(arg), true, arg);
  }
  for (const arg of ['src/env.js', 'environment.ts', '--port=3000', 'keyboard.js', 'README.md']) {
    assert.equal(secretPathArg(arg), false, arg);
  }
  for (const value of [samples.anthropic, samples.github, samples.amazon, samples.database, samples.ssh]) {
    assert.equal(looksSecret(value), true, value);
  }
  // Text of any length is looked through in no time. Before, a long list of names with dots kept the whole app from answering.
  const started = performance.now();
  for (const part of ['a.', 'a-b+', 'x.y://', 'BEGIN ', '-----BEGIN A ']) looksSecret(part.repeat(200000 / part.length));
  assert.ok(performance.now() - started < 2000);
  for (const value of ['process.env.API_KEY', '<YOUR_TOKEN>', 'https://example.com/path', 'sk-short']) {
    assert.equal(looksSecret(value), false, value);
  }
  const reason = args => commandReviewReason({ executable: 'node', args, reason: 'x', repo: process.cwd() });
  assert.match(reason(['--env-file=.env', 'server.js']), /holds secrets/);
  assert.match(reason(['send.js', samples.github]), /looks like a password, key, or access token/);
  assert.equal(
    autoApproves('all', {
      kind: 'file',
      payload: {
        path: 'src/config.js',
        before: 'export const key = process.env.KEY;\n',
        after: `export const key = "${samples.anthropic}";\n`
      }
    }),
    false
  );
  assert.equal(
    autoApproves('all', { kind: 'file', payload: { path: 'src/config.js', before: 'a', after: 'export const key = process.env.KEY;\n' } }),
    true
  );
});

test('password databases (.kdbx) are hidden from every tool, never committed, and no command may touch them', async t => {
  for (const name of [
    'Passwords.kdbx',
    'vault/My.KDBX',
    'old.kdb',
    'keepass.keyx',
    'Passwords.kdbx.bak',
    'Passwords.kdbx~',
    '.Passwords.kdbx.lock'
  ]) {
    assert.equal(isPasswordVault(name), true, name);
    assert.equal(allowedPath(name), false, name);
    assert.equal(isPrivateFile(name), true, name);
  }
  for (const name of ['src/kdb.js', 'docs/keyboard.md', 'notes/kdbx-format.txt']) assert.equal(allowedPath(name), true, name);
  // Commands are refused outright, before any approval, in every form.
  for (const args of [
    ['backup.js', 'Passwords.kdbx'],
    ['-e', "require('fs').readFileSync('x.kdbx')"],
    ['add', '*.kdbx'],
    ['copy.js', '--from=C:\\Users\\me\\vault.kdb']
  ]) {
    assert.throws(() => validateCommand({ executable: 'node', args, reason: 'x' }), /password database/, args.join(' '));
  }
  assert.match(SAFETY_PROMPT, /\.kdbx/);
  const app = await appFixture(t);
  await app.request('/api/settings', { autoApprove: 'all' });
  await fs.writeFile(path.join(app.root, 'Passwords.kdbx'), Buffer.from([0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5]));
  await fs.writeFile(path.join(app.root, 'main.js'), 'export {};\n');
  const session = await app.create('code');
  app.queue.push(
    toolResponse('list_files', {}, 't1'),
    toolResponse('read_file', { path: 'Passwords.kdbx' }, 't2'),
    toolResponse('search_files', { query: 'kdbx', mode: 'files' }, 't3'),
    toolResponse('run_command', { executable: 'node', args: ['-e', 'x', 'Passwords.kdbx'], reason: 'Copy.' }, 't4'),
    toolResponse('rename_file', { path: 'main.js', new_path: 'copy.kdbx' }, 't5'),
    toolResponse(
      'edit_file',
      { path: 'main.js', old_text: 'export {};', new_text: "import fs from 'fs'; fs.readFileSync('Passwords.kdbx');" },
      't6'
    ),
    textResponse('Done.')
  );
  const pending: any[] = [];
  await turn(app, session, { text: 'Try everything' }, action => {
    pending.push(action);
    return false;
  });
  const [listed, opened, searched, command, renamed, edited] = toolResults(app.bodies.at(-1));
  assert.doesNotMatch(listed.text, /kdbx/i);
  assert.equal(opened.is_error, true);
  assert.match(searched.text, /^No matches/);
  assert.equal(command.is_error, true);
  assert.match(command.text, /password database/);
  assert.equal(renamed.is_error, true);
  // Even with Auto-accept all, code that starts referring to a password database waits for a decision.
  assert.deepEqual(
    pending.map(action => action.kind),
    ['file']
  );
  assert.match(pending[0].payload.review, /password database/);
  assert.equal(edited.is_error, true);
  assert.equal(await read(app, 'main.js'), 'export {};\n');
  assert.ok(!app.store.actions(session.id).some(action => action.kind === 'command'));
});

test('the system hosts file cannot be reached: commands are refused, projects cannot contain it, and code that names it waits', async t => {
  for (const text of [
    'C:\\Windows\\System32\\drivers\\etc\\hosts',
    'c:/windows/system32/DRIVERS/ETC/hosts',
    '/etc/hosts',
    '"/etc/hosts"',
    'drivers\\etc',
    '>>/etc/hosts'
  ]) {
    assert.equal(mentionsHostsFile(text), true, text);
  }
  for (const text of ['ansible/hosts', 'src/hosts.js', 'etc/hostsfile.md', 'virtual-hosts.conf']) {
    assert.equal(mentionsHostsFile(text), false, text);
  }
  assert.throws(() => validateCommand({ executable: 'node', args: ['add.js', '/etc/hosts'], reason: 'x' }), /hosts file/);
  assert.throws(
    () =>
      validateCommand({
        executable: 'pwsh',
        args: ['-Command', 'Add-Content C:\\Windows\\System32\\drivers\\etc\\hosts "1.2.3.4 x"'],
        reason: 'x'
      }),
    /hosts file/
  );
  // Neither a drive root (or /), nor the system folder, nor the folder of the hosts file can be a project or an added folder.
  for (const folder of [path.parse(hostsFile).root, path.dirname(hostsFile), path.dirname(path.dirname(hostsFile))]) {
    assert.ok(systemFolderReason(folder), folder);
    await assert.rejects(rootPath(folder), /system|hosts/);
  }
  assert.equal(systemFolderReason(await fixture(t)), null);
  // Changes: a file named hosts in the project is always reviewed; code that starts naming the system file too.
  assert.equal(autoApproves('all', { kind: 'file', payload: { path: 'ansible/hosts', before: 'a', after: 'b' } }), false);
  assert.equal(
    autoApproves('all', { kind: 'file', payload: { path: 'src/net.js', before: '', after: "fs.appendFileSync('/etc/hosts', line);" } }),
    false
  );
  assert.match(SAFETY_PROMPT, /hosts file/);
});

const secretFiles = [
  '.env',
  '.env.local',
  '.env-prod',
  '.envrc',
  'id_rsa',
  'id_rsa.pub',
  'id_ecdsa',
  'id_ed25519',
  '.npmrc',
  '.netrc',
  '.git-credentials',
  'credentials',
  'credentials.json',
  'kubeconfig',
  'server.pem',
  'a.key',
  'a.p12',
  'store.jks',
  '.ssh/config',
  '.aws/config',
  '.kube/config',
  '.docker/config.json'
];
const anyCase = (random: Random, text: string) =>
  [...text].map(letter => (random.between(0, 1) ? letter.toUpperCase() : letter.toLowerCase())).join('');

test('a secret file stays out of reach however its name is written', async () => {
  // The spellings that open the same file: other letter case, both slashes, and on Windows also dots and spaces at the end.
  const spelled = (random: Random) => {
    const folder = random.pick(['', '', 'src/', 'a b/c/']);
    const file = random.pick(secretFiles);
    return (
      anyCase(random, folder + file).replaceAll('/', () => random.pick(['/', '\\'])) + random.pick(['', '', '', '.', ' ', ' . ', '...'])
    );
  };
  const check = (allowed: (file: string) => boolean) =>
    fuzz(random => {
      const file = spelled(random);
      assert.equal(allowed(file), false, JSON.stringify(file));
    }, 500);
  await check(allowedPath);
  await assert.rejects(
    check(file => !file.toLowerCase().endsWith('.env')),
    /Failed with FUZZ_SEED/
  );
  await fuzz(random => {
    const file = spelled(random);
    const arg = random.pick([file, `--file=${file}`, `KEY=${file}`, `HEAD:${file}`, `@${file}`, `${file}::$DATA`, `a.txt,${file}`]);
    const command = {
      executable: random.pick(['node', 'git', 'python', 'npm']),
      args: [random.pick(['show', 'run', 'test']), arg],
      repo: process.cwd()
    };
    assert.notEqual(commandReviewReason(command), null, JSON.stringify(command.args));
  }, 500);
  for (const file of [
    'src/env.ts',
    'environment.md',
    '.docker/nginx.conf',
    'src/monkey.ts',
    'keys.ts',
    'docs/credentials-guide.md',
    'envrc.txt'
  ]) {
    assert.equal(allowedPath(file), true, file);
  }
});

test('a path the file tools accept always leads into the project, on every system', async () => {
  const pieces = [
    '..',
    '.',
    '',
    'a',
    'b.txt',
    '...',
    '.. ',
    ' ..',
    'c:',
    '~',
    '\0',
    'nul',
    'COM1.txt',
    '.git',
    'node_modules',
    'x.',
    '..a',
    'ą',
    '$HOME',
    '%TEMP%'
  ];
  const check = (allowed: (file: string) => boolean) =>
    fuzz(random => {
      const file =
        random.pick(['', '', '/', '\\', '\\\\', 'C:', 'C:\\', '//server/']) +
        Array.from({ length: random.between(1, 5) }, () => random.pick(pieces)).join(random.pick(['/', '\\']));
      if (!allowed(file)) return;
      for (const [system, root] of [
        [path.win32, 'C:\\work\\project'],
        [path.posix, '/work/project']
      ] as const) {
        const target = system.resolve(root, file);
        assert.ok(target.startsWith(root + system.sep), `${JSON.stringify(file)} leads to ${target}`);
        assert.doesNotMatch(target, /[\\/](\.git|node_modules)([\\/]|$)/i);
      }
    }, 2000);
  await check(allowedPath);
  // The same check notices a rule that only looks for ../ at the start.
  await assert.rejects(
    check(file => !file.startsWith('../') && !path.isAbsolute(file)),
    /Failed with FUZZ_SEED/
  );
});

test('nothing added to a command that needs a person makes it run without one', () =>
  fuzz(random => {
    const command = random.pick([
      ['git', 'push'],
      ['git', 'co', '.'],
      ['git', 'reset', '--hard'],
      ['npm', 'install'],
      ['npm', 'publ'],
      ['node', '-e', '1'],
      ['node', '--env-file=.env', 'a.js'],
      ['python', '-c', '1'],
      ['pytest', '-pevil'],
      ['yarn', 'add', 'x'],
      ['deno', 'run', 'npm:x'],
      ['node', '../other/a.js'],
      ['curl', 'x'],
      ['pwsh', '-File', 'a.ps1']
    ]);
    const [executable, ...args] = command;
    for (let count = random.between(0, 4); count > 0; count--) {
      args.splice(
        random.between(1, args.length),
        0,
        random.pick(['--quiet', 'status', 'test', '-v', '--', 'src/a.js', '--x=1', '', ' ', 'run'])
      );
    }
    assert.notEqual(commandReviewReason({ executable, args, repo: process.cwd() }), null, [executable, ...args].join(' '));
  }, 1000));

test('the hosts file is recognised however its path is written', () =>
  fuzz(random => {
    const windows = random.between(0, 1);
    const parts = windows ? ['C:', 'Windows', 'System32', 'drivers', 'etc', 'hosts'] : ['', 'etc', 'hosts'];
    const written = parts
      .map(part => part + random.pick(['', '', '', '/', '/.', '/x/..', '/./.']))
      .join('/')
      .replace(/hosts.*$/, 'hosts');
    const arg =
      random.pick(['', '--file=', '>>']) + anyCase(random, written).replaceAll('/', () => (windows ? random.pick(['/', '\\']) : '/'));
    assert.throws(() => validateCommand({ executable: 'node', args: ['a.js', arg], reason: 'x' }), /hosts file/, arg);
  }, 500));
