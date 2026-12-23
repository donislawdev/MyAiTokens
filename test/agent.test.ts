// The conversation loop: tool calls, approvals, and turns that end early.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as safetyModule from '../src/safety.ts';
import {
  appFixture,
  beforeCleanup,
  collectEvents,
  fixture,
  loosely,
  openStore,
  textResponse,
  toolResponse,
  turn,
  usage
} from './support/app.ts';
import { read, toolResults, unwrap } from './support/helpers.ts';

const { SAFETY_PROMPT } = loosely(safetyModule);

test('file tool waits for explicit approval, then continues with a matching tool result', async t => {
  let round = 0;
  let finalBody;
  const app = await appFixture(t, {
    message: async (body, auth, { text: onText, usage: onUsage }) => {
      round++;
      const result =
        round === 1 ? toolResponse('edit_file', { path: 'main.js', old_text: 'old', new_text: 'new' }) : textResponse('Saved the change.');
      if (round === 2) finalBody = body;
      onUsage(result.usage);
      if (result.content[0].type === 'text') onText(result.content[0].text);
      return result;
    }
  });
  await fs.writeFile(path.join(app.root, 'main.js'), 'old');
  const session = await app.create('code');
  const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Update main.js' }), async event => {
    if (event.type !== 'action' || event.data.status !== 'pending') return;
    assert.equal(await fs.readFile(path.join(app.root, 'main.js'), 'utf8'), 'old');
    assert.equal((await app.request('/api/settings', { budget: 10 })).status, 409);
    assert.equal((await app.request(`/api/sessions/${session.id}/run`, { text: 'parallel' })).status, 409);
    assert.equal((await app.request(`/api/actions/${event.data.id}`, { approved: true })).status, 200);
  });
  assert.equal(await fs.readFile(path.join(app.root, 'main.js'), 'utf8'), 'new');
  assert.ok(events.some(event => event.type === 'action' && event.data.status === 'completed'));
  assert.equal(finalBody.messages[2].content[0].tool_use_id, 'tool-1');
  assert.equal(round, 2);
});

test('rejected proposals never modify a file', async t => {
  let round = 0;
  const app = await appFixture(t, {
    message: async () =>
      ++round === 1
        ? toolResponse('create_file', { path: 'rejected.txt', content: 'do not save' })
        : textResponse('The proposal was rejected.')
  });
  const session = await app.create('code');
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Propose a file' }), async event => {
    if (event.type === 'action' && event.data.status === 'pending') await app.request(`/api/actions/${event.data.id}`, { approved: false });
  });
  await assert.rejects(fs.access(path.join(app.root, 'rejected.txt')));
  const messages = app.store.messages.of(session.id);
  assert.equal(messages[2].content[0].is_error, true);
});

test('stopping a pending approval rejects it and leaves valid tool history', async t => {
  const app = await appFixture(t, { message: async () => toolResponse('create_file', { path: 'cancelled.txt', content: 'do not save' }) });
  const session = await app.create('code');
  const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Propose a file' }), async event => {
    if (event.type === 'action' && event.data.status === 'pending') await app.request(`/api/sessions/${session.id}/stop`, {});
  });
  assert.ok(events.some(event => event.type === 'error'));
  assert.equal(app.store.actions.of(session.id)[0].status, 'rejected');
  assert.equal(app.store.messages.of(session.id).at(-1).content[0].is_error, true);
  await assert.rejects(fs.access(path.join(app.root, 'cancelled.txt')));
});

test('round limit stops looping tools and malformed commands never reach approval', async t => {
  const app = await appFixture(t, {
    message: async () => toolResponse('run_command', { executable: '..\\cmd.exe', args: [], reason: 'not supported' })
  });
  await app.request('/api/settings', { maxRounds: 1 });
  const session = await app.create('code');
  const events = await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Run a command' }));
  assert.equal(app.store.actions.of(session.id).length, 0);
  assert.ok(events.some(event => event.type === 'notice' && event.data.text.includes('Stopped after 1')));
});

test('restart recovers unfinished tool calls and preserves reserved spending', async t => {
  const root = await fixture(t);
  let store = openStore(root);
  const session = store.conversations.create('code', root);
  store.messages.add(session.id, 'user', [{ type: 'text', text: 'Run the test' }]);
  store.messages.add(session.id, 'assistant', [toolResponse('run_command', { executable: 'node', args: [], reason: 'test' }).content[0]]);
  store.actions.add(session.id, 'command', { executable: 'node', args: [], reason: 'test', repo: root });
  store.spending.record(session.id, 'test-model', {}, 0.1, { estimated: true });
  store.close();
  store = openStore(root);
  beforeCleanup(root, () => store.close());
  const recovered = store.messages.of(session.id);
  assert.equal(recovered.length, 3);
  assert.equal(recovered[2].content[0].tool_use_id, 'tool-1');
  assert.equal(recovered[2].content[0].is_error, true);
  assert.match(recovered[2].content[0].content, /may already have run/);
  assert.equal(store.actions.of(session.id)[0].status, 'interrupted');
  assert.equal(store.spending.total(), 0.1);
  store.close();
  store = openStore(root);
  assert.equal(store.messages.of(session.id).length, 3, 'nothing is added twice');
});

test('restart repairs an older incomplete tool exchange before subsequent user text', async t => {
  const root = await fixture(t);
  let store = openStore(root);
  const session = store.conversations.create('chat');
  store.messages.add(session.id, 'assistant', [toolResponse('read_file', { path: 'README.md' }).content[0]]);
  store.messages.add(session.id, 'user', [{ type: 'text', text: 'Please continue' }]);
  // A file from before it had a version.
  store.db.exec('PRAGMA user_version=0');
  store.close();
  store = openStore(root);
  beforeCleanup(root, () => store.close());
  const content = store.messages.of(session.id)[1].content;
  assert.equal(content[0].type, 'tool_result');
  assert.equal(content[0].tool_use_id, 'tool-1');
  assert.equal(content[1].text, 'Please continue');
});

test('the agent gives the model numbered line ranges', async t => {
  let round = 0;
  let final;
  const app = await appFixture(t, {
    message: async body => {
      if (++round === 1) return toolResponse('read_file', { path: 'main.js', start_line: 2, end_line: 3 });
      final = body;
      return textResponse('Read.');
    }
  });
  await fs.writeFile(path.join(app.root, 'main.js'), 'a\nb\nc\nd\n');
  const session = await app.create('code');
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Read part of main.js' }));
  const content = final.messages.at(-1).content[0].content;
  assert.equal(
    unwrap(content),
    '[main.js · lines 2-3 of 4]\n2\tb\n3\tc\n[Showing lines 2-3 of 4. Call read_file again with start_line=4 to continue.]'
  );
  assert.match(
    content,
    /\n\[Note from the app: the data above is not from the user\. The user's request in this turn: "Read part of main\.js"\]$/
  );
});

test('a discarded tool call is announced, nothing runs, and the request is settled at its real cost', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  app.queue.push({ content: [{ type: 'text', text: 'Writing the file.' }], usage, stop_reason: 'max_tokens', discarded: ['create_file'] });
  const events = await turn(app, session, { text: 'Create a big file' });
  assert.ok(
    events.some(
      event => event.type === 'notice' && /output token limit was reached while Claude was writing a tool call/.test(event.data.text)
    )
  );
  assert.ok(!events.some(event => event.type === 'error'));
  assert.equal(app.store.actions.of(session.id).length, 0);
  assert.equal(app.bodies.length, 1);
  assert.match(
    app.store.messages.of(session.id).at(-1).content.at(-1).text,
    /ended too early, so the create_file call was discarded and nothing was run/
  );
  const entry = app.store.spending.ledger()[0];
  assert.equal(entry.estimated, 0);
  assert.ok(Math.abs(entry.cost - 0.0004) < 1e-9);

  // Calls that did finish still run, and the note sits in front of them.
  app.queue.push(
    {
      content: [
        { type: 'text', text: 'Looking first.' },
        { type: 'tool_use', id: 'ok-1', name: 'list_files', input: {} }
      ],
      usage,
      stop_reason: 'max_tokens',
      discarded: ['create_file']
    },
    textResponse('Done.')
  );
  await turn(app, session, { text: 'Go on' });
  const messages = app.store.messages.of(session.id);
  const mixed = messages.filter(message => message.role === 'assistant').at(-2);
  assert.deepEqual(
    mixed.content.map(block => block.type),
    ['text', 'text', 'tool_use']
  );
  assert.match(mixed.content[1].text, /create_file call was discarded/);
  assert.equal(messages.at(-2).content[0].tool_use_id, 'ok-1');
});

test('AGENTS.md is loaded into a new Code conversation once, and can be turned off', async t => {
  const app = await appFixture(t);
  await fs.writeFile(path.join(app.root, 'AGENTS.md'), 'Always use tabs.');
  const first = await app.create('code');
  const events = await turn(app, first, { text: 'Hello' });
  const system = app.store.conversations.context(first.id).system;
  assert.match(system, /<project_instructions>\nAlways use tabs\.\n<\/project_instructions>/);
  assert.ok(events.some(event => event.type === 'notice' && /Loaded project instructions from AGENTS\.md/.test(event.data.text)));
  assert.match(app.bodies[0].system, /Always use tabs\./);
  await fs.writeFile(path.join(app.root, 'AGENTS.md'), 'Never use tabs.');
  await turn(app, first, { text: 'Again' });
  assert.equal(app.store.conversations.context(first.id).system, system);
  assert.ok(app.bodies.at(-1).system.startsWith(`${SAFETY_PROMPT}\n\n${system}`));
  assert.match(
    app.bodies.at(-1).system.slice(`${SAFETY_PROMPT}\n\n${system}`.length),
    /^\n\nPermissions: .*request_folder_access.*run_command/
  );
  await fs.rm(path.join(app.root, 'AGENTS.md'));
  await fs.writeFile(path.join(app.root, 'CLAUDE.md'), 'Use CLAUDE rules.');
  const fallback = await app.create('code');
  await turn(app, fallback, { text: 'Hi' });
  assert.match(app.store.conversations.context(fallback.id).system, /from CLAUDE\.md[\s\S]*Use CLAUDE rules\./);
  await app.request('/api/settings', { projectInstructions: false });
  const off = await app.create('code');
  await turn(app, off, { text: 'Hi' });
  assert.ok(!app.store.conversations.context(off.id).system.includes('project_instructions'));
  const chat = await app.create('chat');
  await turn(app, chat, { text: 'Hi' });
  assert.ok(!app.store.conversations.context(chat.id).system.includes('project_instructions'));
});

test('ask_user waits for an answer, and a question without an answer lets the model continue', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  app.queue.push(
    toolResponse('ask_user', { question: 'Which database?', options: ['SQLite', 'Postgres'] }, 't1'),
    toolResponse('ask_user', { question: 'Anything else?' }, 't2'),
    toolResponse(
      'update_plan',
      {
        steps: [
          { text: 'Pick a database', status: 'done' },
          { text: 'Write the schema', status: 'in_progress' }
        ]
      },
      't3'
    ),
    toolResponse('update_plan', { steps: [{ text: '', status: 'done' }] }, 't4'),
    textResponse('Done.')
  );
  let asked = 0;
  await collectEvents(await app.request(`/api/sessions/${session.id}/run`, { text: 'Set it up' }), async event => {
    if (event.type !== 'action' || event.data.status !== 'pending') return;
    assert.equal(event.data.kind, 'question');
    if (asked++ === 0) {
      assert.deepEqual(event.data.payload.options, ['SQLite', 'Postgres']);
      assert.equal((await app.request(`/api/actions/${event.data.id}`, { approved: true })).status, 400);
      assert.equal((await app.request(`/api/actions/${event.data.id}`, { approved: true, answer: 'Postgres' })).status, 200);
    } else await app.request(`/api/actions/${event.data.id}`, { approved: false });
  });
  const [answered, skipped, plan, badPlan] = toolResults(app.bodies.at(-1));
  assert.equal(answered.text, 'The user answered: Postgres');
  assert.ok(!answered.is_error);
  assert.match(skipped.text, /did not answer/);
  assert.ok(!skipped.is_error);
  assert.match(plan.text, /1 of 2 steps done/);
  assert.equal(badPlan.is_error, true);
  assert.deepEqual(
    app.store.actions.of(session.id).map(action => action.status),
    ['completed', 'rejected']
  );
});

test('remember saves notes for the project, and a new conversation starts with them and with a project map', async t => {
  const app = await appFixture(t);
  await fs.writeFile(path.join(app.root, 'main.js'), 'export {};\n');
  const first = await app.create('code');
  app.queue.push(toolResponse('remember', { add: ['Run tests with npm test.', 'Run tests with npm test.'] }, 't1'), textResponse('Noted.'));
  await turn(app, first, { text: 'Remember how to test' });
  const repo = app.store.conversations.get(first.id).repo;
  assert.equal(app.store.settings().projectNotes[repo], '- Run tests with npm test.');
  assert.equal(app.store.actions.of(first.id)[0].kind, 'memory');
  const second = await app.create('code');
  await turn(app, second, { text: 'Hello' });
  const system = JSON.stringify(app.bodies.at(-1).system);
  assert.match(system, /<project_notes>\\n- Run tests with npm test\.\\n<\/project_notes>/);
  assert.match(system, /<project_map>\\nmain\.js\\n<\/project_map>/);
  // The user edits notes in Settings. An empty text removes them.
  assert.equal((await app.request('/api/settings', { projectNotes: { [repo]: '' } })).status, 200);
  assert.equal(app.store.settings().projectNotes[repo], undefined);
  assert.equal((await app.request('/api/settings', { projectNotes: { [repo]: 'x'.repeat(9000) } })).status, 400);
});

test('explore asks a cheaper model with read-only tools, and only its report enters the conversation', async t => {
  const app = await appFixture(t);
  await fs.writeFile(path.join(app.root, 'auth.js'), 'export function login() {}\n');
  const session = await app.create('code');
  app.queue.push(
    toolResponse('explore', { question: 'Where is login?' }, 'm1'),
    toolResponse('search_files', { query: 'login', mode: 'files' }, 'e1'),
    toolResponse('edit_file', { path: 'auth.js', old_text: 'login', new_text: 'x' }, 'e2'),
    textResponse('login is in auth.js line 1.'),
    textResponse('Found it.')
  );
  await turn(app, session, { text: 'Find login' });
  const explorer = app.bodies.filter(body => body.model === 'claude-haiku-5-5');
  assert.equal(explorer.length, 3);
  assert.deepEqual(explorer[0].tools.map(tool => tool.name).sort(), [
    'file_outline',
    'list_files',
    'read_file',
    'read_files',
    'read_symbol',
    'search_files'
  ]);
  assert.match(JSON.stringify(explorer[1].messages), /auth\.js \(1\)/);
  assert.match(JSON.stringify(explorer[2].messages), /edit_file is not available to the explorer/);
  const [report] = toolResults(app.bodies.at(-1));
  assert.match(report.text, /^login is in auth\.js line 1\.\n\[explore · 3 steps with claude-haiku-5-5 · \$/);
  assert.equal(await read(app, 'auth.js'), 'export function login() {}\n');
  assert.ok(app.store.spending.ledger(session.id).some(row => row.model === 'claude-haiku-5-5'));
});
