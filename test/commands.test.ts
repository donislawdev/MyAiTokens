// Commands: how they run, which ones always need a person, and what may be remembered.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as approvalModule from '../src/project/approval.ts';
import { Outputs } from '../src/project/checks.ts';
import * as commandsModule from '../src/project/commands.ts';
import * as packagesModule from '../src/project/packages.ts';
import { rootPath } from '../src/project/paths.ts';
import { appFixture, collectEvents, fixture, loosely, textResponse, toolResponse, turn, usage } from './support/app.ts';
import { toolResults, unwrap } from './support/helpers.ts';

const { addRule, autoApproves, commandReviewReason, isAllowlisted, needsManualReview, removeRule, validateCommand } =
  loosely(approvalModule);
const { capture, previewOutput, runCommand } = loosely(commandsModule);
const { offlineEnvironment, packageNames, packageReport, withoutScripts } = loosely(packagesModule);

test('approved commands have separate arguments and do not inherit the API key', async t => {
  const root = await fixture(t);
  const original = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'test-secret-do-not-inherit';
  try {
    const result = await runCommand(
      {
        executable: 'node',
        args: ['-e', 'console.log(process.env.ANTHROPIC_API_KEY || "no-key");console.log(process.argv[1])', 'a; echo unsafe'],
        reason: 'Test argument handling.'
      },
      root
    );
    assert.equal(result.code, 0);
    assert.match(result.output, /no-key/);
    assert.match(result.output, /a; echo unsafe/);
    assert.ok(!result.output.includes('test-secret'));
    assert.throws(() => validateCommand({ executable: '..\\cmd.exe', args: [], reason: 'test' }), /Unsupported/);
    assert.throws(() => validateCommand({ executable: 'node', args: 'bad', reason: 'test' }), /arguments/);
  } finally {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  }
});

test('a failed development command is returned as a tool error with its output', async t => {
  let round = 0;
  let finalBody;
  const app = await appFixture(t, {
    message: async body => {
      if (++round === 1) {
        return toolResponse('run_command', {
          executable: 'node',
          args: ['-e', 'console.log("Test failed");process.exitCode=1'],
          reason: 'Run the failing test.'
        });
      }
      finalBody = body;
      return textResponse('The test failed.');
    }
  });
  const session = await app.create('code');
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Run the test' }), async event => {
    if (event.type === 'action' && event.data.status === 'pending') await app.request(`/api/actions/${event.data.id}`, { approved: true });
  });
  assert.equal(app.store.actions(session.id)[0].status, 'failed');
  const result = finalBody.messages[2].content[0];
  assert.equal(result.is_error, true);
  assert.match(result.content, /Test failed/);
  assert.equal(JSON.parse(unwrap(result.content)).code, 1);
  // Command output is marked as untrusted data, with the user's request repeated after it.
  assert.match(result.content, /^<untrusted_data source="run_command \(node -e [^"]*\)" id="[0-9a-f]{8}">\n/);
});

test('command timeout terminates the child and reports a timeout', async t => {
  const root = await fixture(t);
  const result = await capture(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], root, { timeout: 150 });
  assert.equal(result.timedOut, true);
  assert.notEqual(result.code, 0);
});

test('commands that pass settings to Git or fetch and run new code need review', () => {
  const reason = (line: string) => {
    const [executable, ...args] = line.split(' ');
    return commandReviewReason({ executable, args, repo: process.cwd() });
  };
  for (const line of [
    'git -c core.fsmonitor=calc status',
    'git --config-env=core.pager=X log',
    'npm init some-package',
    'npm create vite',
    'npm in left-pad',
    'npm it',
    'npm rebuild',
    // An alias from the user's settings, shortened npm names, and yarn on its own, which installs.
    'git co .',
    'git --no-pager co .',
    'npm publ',
    'npm up',
    'npm unpub',
    'yarn',
    'pnpm up',
    'yarn global x',
    // Code in the command or loaded by it, however the option is spelled.
    'node -e 1',
    'node --eval=1',
    'node --experimental_loader ./x.js',
    'node --inspect=0.0.0.0 x.js',
    'python -c 1',
    'python -cprint(1)',
    'python -Bc 1',
    'pytest -pevil',
    'deno eval 1',
    'go test -exec=calc',
    'go build -toolexec calc',
    'cargo build --config x',
    'git grep -Ocalc x',
    'git grep --open-files-in-pager=calc x',
    // Code from the internet.
    'python -m timeit 1',
    'python -Bmpdb x.py',
    // Settings and certificates of the whole computer, and a file with any name that Git writes.
    'go env -w GOFLAGS=-toolexec=calc',
    'go env --u=GOFLAGS',
    'dotnet dev-certs https --trust',
    'dotnet workload restore',
    'pnpm setup',
    'git diff --output=src/a.js',
    'git log --outpu x',
    // An install behind an option that has a value.
    'npm --loglevel silent install x',
    'npm --prefix a ci',
    'pnpm -r --filter web install',
    'yarn --cwd web',
    'bun --cwd web add x',
    'deno run npm:cowsay',
    'deno run jsr:@x/y',
    'go run example.com/x@latest'
  ]) {
    assert.notEqual(reason(line), null, line);
  }
  for (const line of [
    'git status',
    'git --no-pager log --oneline',
    'git commit -m message',
    'npm test',
    'npm run build',
    'pnpm test',
    'yarn build',
    'python -m pytest -q',
    'python -W error x.py',
    'git log --output-indicator-new=x',
    'go env',
    'pytest -x -q',
    'go test ./...',
    'cargo test',
    'dotnet build /p:Configuration=Release',
    'node --test test/a.test.ts',
    'deno test'
  ]) {
    assert.equal(reason(line), null, line);
  }
  // Elsewhere than on Windows, a slash at the beginning is a path, also for dotnet when another one follows.
  if (process.platform !== 'win32') {
    for (const line of ['dotnet build /etc', 'dotnet build /p:OutDir=/etc', 'node /p:x']) {
      assert.match(reason(line) ?? '', /outside the project/, line);
    }
  }
});

test('command rules match exactly, per project, and never cover commands that need review', () => {
  const payload = { executable: 'npm', args: ['test'], reason: 'x', repo: '/project' };
  const action = { kind: 'command', payload };
  assert.equal(autoApproves('manual', action), false);
  const rules = addRule({}, '/project', payload);
  assert.deepEqual(rules, { '/project': [{ executable: 'npm', args: ['test'] }] });
  assert.equal(autoApproves('manual', action, rules), true);
  assert.equal(autoApproves('manual', { kind: 'command', payload: { ...payload, repo: '/other' } }, rules), false);
  assert.equal(autoApproves('manual', { kind: 'command', payload: { ...payload, args: ['test', '--watch'] } }, rules), false);
  assert.equal(autoApproves('manual', { kind: 'command', payload: { ...payload, executable: 'node' } }, rules), false);
  const install = { executable: 'npm', args: ['install'], repo: '/project' };
  assert.equal(isAllowlisted({ '/project': [{ executable: 'npm', args: ['install'] }] }, install), false);
  assert.equal(addRule(rules, '/project', payload), rules);
  assert.deepEqual(removeRule(rules, '/project', payload), {});
  assert.deepEqual(removeRule(rules, '/elsewhere', payload), rules);
  assert.equal(autoApproves('manual', { kind: 'file', payload: {} }, rules), false);
});

test('Always allow remembers one exact command for one project, and refuses risky ones', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  await fs.writeFile(path.join(app.root, 'check.js'), 'console.log("ok")');
  const command = { executable: 'node', args: ['check.js'], reason: 'Check output.' };
  app.queue.push(toolResponse('run_command', command), textResponse('Ran it.'));
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Run it' }), async event => {
    if (event.type === 'action' && event.data.status === 'pending') {
      assert.equal((await app.request(`/api/actions/${event.data.id}`, { approved: true, always: true })).status, 200);
    }
  });
  const repo = app.store.session(session.id).repo;
  assert.deepEqual(app.store.settings().commandRules[repo], [{ executable: 'node', args: command.args }]);
  app.queue.push(toolResponse('run_command', command, 't2'), textResponse('Again.'));
  const pending: any[] = [];
  const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Run it again' }), async event => {
    if (event.type === 'action' && event.data.status === 'pending') pending.push(event);
  });
  assert.equal(pending.length, 0);
  assert.ok(events.some(event => event.type === 'action' && event.data.status === 'completed'));
  app.queue.push(toolResponse('run_command', { executable: 'git', args: ['push'], reason: 'Publish.' }, 't3'), textResponse('Not run.'));
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Publish' }), async event => {
    if (event.type !== 'action' || event.data.status !== 'pending') return;
    assert.equal((await app.request(`/api/actions/${event.data.id}`, { approved: true, always: true })).status, 400);
    assert.equal((await app.request(`/api/actions/${event.data.id}`, { approved: false })).status, 200);
  });
  assert.equal(Object.values(app.store.settings().commandRules).flat().length, 1);
  assert.equal((await app.request('/api/rules/remove', { repo: 'x' })).status, 400);
  assert.equal((await app.request('/api/rules/remove', { repo, executable: 'node', args: command.args })).status, 200);
  assert.deepEqual(app.store.settings().commandRules, {});
});

test('a command approval says whether it may be remembered', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  app.queue.push(
    toolResponse('run_command', { executable: 'git', args: ['status'], reason: 'Look.' }),
    toolResponse('run_command', { executable: 'git', args: ['push'], reason: 'Publish.' }, 't2'),
    textResponse('Done.')
  );
  const flags: any[] = [];
  await turn(app, session, { text: 'Go' }, action => {
    flags.push(action.canRemember);
    return false;
  });
  assert.deepEqual(flags, [true, false]);
});

test('command output streams to the browser while the command runs', async t => {
  const app = await appFixture(t);
  await app.request('/api/settings', { autoApprove: 'all' });
  const session = await app.create('code');
  const script = "process.stdout.write('first\\n'); setTimeout(() => process.stdout.write('second\\n'), 200)";
  app.queue.push(
    toolResponse('run_command', { executable: 'node', args: ['-e', script], reason: 'Stream output.' }),
    textResponse('Done.')
  );
  const events = await turn(app, session, { text: 'Run it' });
  const output = events.filter(event => event.type === 'output');
  assert.ok(output.length >= 1);
  assert.equal(
    output
      .map(event => event.data.text)
      .join('')
      .replace(/\r/g, ''),
    'first\nsecond\n'
  );
  const finished = events.find(event => event.type === 'action' && event.data.status === 'completed');
  assert.ok(output.every(event => event.data.id === finished!.data.id));
  assert.ok(events.indexOf(output.at(-1)!) < events.indexOf(finished!));
});

test('new programs are accepted, and shells, npx, and web addresses always need a person', () => {
  for (const executable of ['npx', 'pnpm', 'yarn', 'bun', 'deno', 'pytest', 'powershell', 'pwsh']) {
    validateCommand({ executable, args: [], reason: 'Test.' });
  }
  // Programs outside the usual list can be requested, but a person always decides; paths and option-like names are never started.
  for (const executable of ['bash', 'sh', 'cmd', 'rg', 'make', 'curl', 'docker']) {
    validateCommand({ executable, args: ['x'], reason: 'Test.' });
    assert.match(commandReviewReason({ executable, args: ['x'] }), /usual development programs|always reviewed/, executable);
    assert.equal(autoApproves('all', { kind: 'command', payload: { executable, args: ['x'] } }, {}), false, executable);
  }
  assert.match(commandReviewReason({ executable: 'rg', args: ['x'] }), /usual development programs/);
  assert.match(commandReviewReason({ executable: 'bash', args: ['x'] }), /can download or run any code/);
  for (const executable of ['./run.exe', 'C:\\tools\\x.exe', '../x', '-rf', '', 'a b', undefined, 5]) {
    assert.throws(() => validateCommand({ executable, args: [], reason: 'Test.' }), /Unsupported/, String(executable));
  }
  assert.throws(() => validateCommand({ executable: 'node', args: [], reason: 'Test.', cwd: 5 }), /working directory/);
  for (const command of [
    { executable: 'npx', args: ['eslint'] },
    { executable: 'powershell', args: ['-Command', 'dir'] },
    { executable: 'pnpm', args: ['dlx', 'x'] },
    { executable: 'deno', args: ['run', 'https://example.com/x.ts'] }
  ]) {
    assert.equal(needsManualReview(command), true, command.executable);
  }
  assert.equal(needsManualReview({ executable: 'pnpm', args: ['test'] }), false);
  assert.equal(autoApproves('all', { kind: 'command', payload: { executable: 'npx', args: ['tsc'] } }, {}), false);
});

test('a background process keeps running after its step, Claude reads its output, and it can be stopped', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  const script = "console.log('ready on 4321'); setInterval(() => {}, 1000)";
  // The stop call needs the id the process got, so that response is built when the model is asked for it.
  const stopCall = {
    get content() {
      return [{ type: 'tool_use', id: 't3', name: 'stop_process', input: { id: app.processes.list(session.id)[0]?.id || 'none' } }];
    },
    usage,
    stop_reason: 'tool_use'
  };
  app.queue.push(
    toolResponse('start_process', { executable: 'node', args: ['-e', script], reason: 'Serve the app.' }, 't1'),
    toolResponse('read_process_output', {}, 't2'),
    stopCall,
    textResponse('Done.')
  );
  await turn(app, session, { text: 'Start the server' });
  const [started, listed, stopped] = toolResults(app.bodies.at(-1));
  assert.match(started.text, /Started background process [a-f0-9]{8}/);
  assert.match(started.text, /ready on 4321/);
  assert.match(listed.text, /running · node -e/);
  assert.match(stopped.text, /Stopped process/);
  const [item] = app.processes.list(session.id);
  for (let waited = 0; app.processes.list(session.id)[0].running && waited < 10000; waited += 100) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(app.processes.list(session.id)[0].running, false);
  const shown = await (await app.request(`/api/processes/${item.id}`)).json();
  assert.match(shown.output, /ready on 4321/);
  assert.equal((await app.request('/api/processes/00000000/stop', {})).status, 404);
  assert.equal(app.store.actions(session.id)[0].payload.background, true);
});

test('inline code, paths outside the project, and Git location options always need a person', async t => {
  const project = await rootPath(await fixture(t));
  const shared = await rootPath(await fixture(t));
  const command = (executable, args, extra = {}) => ({ executable, args, reason: 'Test.', repo: project, ...extra });
  for (const [executable, args] of [
    ['node', ['-e', 'x']],
    ['node', ['--eval=x']],
    ['node', ['-p', '1']],
    ['node', ['--require', 'hook.js', 'a.js']],
    ['node', ['--import=hook.mjs', 'a.js']],
    ['python', ['-c', 'x']],
    ['deno', ['eval', 'x']],
    ['bun', ['-e', 'x']],
    ['git', ['--git-dir=../other/.git', 'log']]
  ] as [string, string[]][]) {
    assert.match(commandReviewReason(command(executable, args)), /always reviewed/, `${executable} ${args.join(' ')}`);
  }
  assert.match(commandReviewReason(command('node', [path.join(shared, 'x.js')])), /outside the project/);
  assert.match(commandReviewReason(command('node', ['../outside.js'])), /outside the project/);
  assert.match(commandReviewReason(command('node', ['~/x.js'])), /outside the project/);
  assert.match(commandReviewReason(command('npm', ['test', `--prefix=${shared}`])), /outside the project/);
  assert.match(commandReviewReason(command('node', ['file:///x.js'])), /web address/);
  for (const args of [['test.js'], [path.join(project, 'test.js')], ['src/../test.js'], ['--test', 'test/a.test.mjs']]) {
    assert.equal(commandReviewReason(command('node', args)), null, args.join(' '));
  }
  // An added folder that allows changes counts as inside.
  assert.equal(commandReviewReason(command('node', [path.join(shared, 'x.js')], { roots: [project, shared] })), null);
  if (process.platform === 'win32') assert.equal(commandReviewReason(command('dotnet', ['build', '/p:Configuration=Release'])), null);
  const auto = payload => autoApproves('all', { kind: 'command', payload }, {});
  assert.equal(auto(command('node', ['-e', 'x'])), false);
  assert.equal(auto(command('node', ['test.js'])), true);
});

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
  // In the app: the card shows the flag and the package report; the user sees it before anything runs.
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

test('commands that run without review cannot reach the internet through proxy settings; approved ones can', async t => {
  const app = await appFixture(t);
  await app.request('/api/settings', { autoApprove: 'all' });
  await fs.writeFile(
    path.join(app.root, 'env.js'),
    'console.log(JSON.stringify({ proxy: process.env.HTTPS_PROXY || null, node: process.env.NODE_USE_ENV_PROXY || null, local: process.env.NO_PROXY || null }))'
  );
  const session = await app.create('code');
  app.queue.push(toolResponse('run_command', { executable: 'node', args: ['env.js'], reason: 'Show env.' }, 't1'), textResponse('Ok.'));
  await turn(app, session, { text: 'Run' });
  const auto = JSON.parse(toolResults(app.bodies.at(-1))[0].text);
  assert.deepEqual(JSON.parse(auto.output), { proxy: offlineEnvironment.HTTPS_PROXY, node: '1', local: 'localhost,127.0.0.1,::1' });
  assert.match(auto.network, /blocked/);
  // Read and approved by a person: the normal network.
  assert.equal((await app.request('/api/settings', { autoApprove: 'manual' })).status, 200);
  app.queue.push(toolResponse('run_command', { executable: 'node', args: ['env.js'], reason: 'Show env.' }, 't2'), textResponse('Ok.'));
  await turn(app, session, { text: 'Run again' });
  const manual = JSON.parse(toolResults(app.bodies.at(-1)).at(-1).text);
  assert.equal(JSON.parse(manual.output).proxy, null);
  assert.equal(manual.network, undefined);
});

test('long command output keeps its beginning and end, and the middle can be read by offset or text', async t => {
  const root = await fixture(t);
  const script = "for (let i = 0; i < 6000; i++) console.log('line ' + i + (i === 3000 ? ' FAIL here' : ''))";
  const result = await runCommand({ executable: 'node', args: ['-e', script], reason: 'Test.' }, root);
  assert.equal(result.code, 0);
  assert.match(result.output, /line 0\n/);
  assert.match(result.output, /line 5999/);
  assert.match(result.output, /FAIL here/);
  const outputs = new Outputs();
  const id = outputs.keep('s1', result.output);
  const preview = previewOutput(result.output, id);
  assert.ok(preview.length < 32000);
  assert.match(preview, /line 5999/);
  assert.doesNotMatch(preview, /FAIL here/);
  assert.match(preview, new RegExp(`read_command_output with id "${id}"`));
  assert.match(outputs.read('s1', id, { contains: 'fail' }), /^\[1 lines.*\]\n3001: line 3000 FAIL here$/m);
  assert.match(outputs.read('s1', id, { offset: 10, limit: 1000 }), /Continue with offset 1010/);
  assert.throws(() => outputs.read('other', id), /no longer available/);
  assert.equal(previewOutput('short'), 'short');
});

test('the project check runs after Claude changes files, and a failure goes back to Claude once per attempt', async t => {
  const app = await appFixture(t);
  await fs.writeFile(
    path.join(app.root, 'check.js'),
    "const fs = require('fs'); if (fs.readFileSync('state.txt', 'utf8').trim() !== 'good') { console.log('state is bad'); process.exit(1); }"
  );
  await fs.writeFile(path.join(app.root, 'state.txt'), 'good\n');
  const session = await app.create('code');
  // The check is chosen from a command that already ran in the project.
  app.queue.push(toolResponse('run_command', { executable: 'node', args: ['check.js'], reason: 'Check.' }, 't0'), textResponse('Passed.'));
  await turn(app, session, { text: 'Run the check' });
  const ran = app.store.actions(session.id).find(action => action.kind === 'command');
  assert.equal((await app.request('/api/checks', { actionId: ran.id })).status, 200);
  const repo = app.store.session(session.id).repo;
  assert.deepEqual(app.store.settings().checkCommands[repo], { executable: 'node', args: ['check.js'] });
  app.queue.push(
    toolResponse('edit_file', { path: 'state.txt', old_text: 'good', new_text: 'bad' }, 't1'),
    textResponse('Changed.'),
    toolResponse('edit_file', { path: 'state.txt', old_text: 'bad', new_text: 'good' }, 't2'),
    textResponse('Fixed.')
  );
  const events = await turn(app, session, { text: 'Break and fix it' });
  const messages = app.store.messages(session.id);
  const note = messages.find(message => message.role === 'user' && message.content[0]?.text?.startsWith('[Automatic project check'));
  assert.match(note.content[0].text, /`node check\.js` failed with exit code 1/);
  assert.match(note.content[0].text, /state is bad/);
  assert.equal(messages.at(-1).content[0].text, 'Fixed.');
  assert.ok(events.some(event => event.type === 'notice' && /Project check passed/.test(event.data.text)));
  // A turn without file changes runs no check.
  const before = app.store.actions(session.id).length;
  await turn(app, session, { text: 'Just talk' });
  assert.equal(app.store.actions(session.id).length, before);
  // Commands that are always reviewed cannot become checks.
  app.queue.push(toolResponse('run_command', { executable: 'git', args: ['push'], reason: 'x' }, 't3'), textResponse('Ok.'));
  await turn(app, session, { text: 'Push' });
  const push = app.store.actions(session.id).find(action => action.payload.args?.[0] === 'push');
  assert.equal((await app.request('/api/checks', { actionId: push.id })).status, 400);
  assert.equal((await app.request('/api/checks', { remove: repo })).status, 200);
  assert.equal(app.store.settings().checkCommands[repo], undefined);
});
