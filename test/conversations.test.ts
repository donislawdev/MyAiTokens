// Conversations: renaming, retrying, editing, forking, tags, and databases of older versions.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { promisify } from 'node:util';
import { cleanTags } from '../src/conversation/tags.ts';
import { readVersion, schemaVersion } from '../src/data/schema.ts';
import {
  appFixture,
  beforeCleanup,
  collectEvents,
  defaultModel,
  fixture,
  openStore,
  textResponse,
  toolResponse,
  turn
} from './support/app.ts';
import { png } from './support/helpers.ts';

test('conversations can be renamed, pinned, searched, and exported as Markdown', async t => {
  const app = await appFixture(t);
  const first = await app.create();
  const second = await app.create();
  await collectEvents(await app.request(`/api/sessions/${first.id}/run`, { text: 'Tell me about pineapples' }));
  await collectEvents(await app.request(`/api/sessions/${second.id}/run`, { text: 'Zażółć gęślą jaźń' }));
  app.store.messages.add(first.id, 'user', [{ type: 'tool_result', tool_use_id: 'x', content: 'hiddenneedle' }]);
  const search = async query => (await app.request(`/api/search?q=${encodeURIComponent(query)}`)).json();
  const found = await search('PINEAPPLE');
  assert.deepEqual(
    found.map(item => item.id),
    [first.id]
  );
  assert.match(found[0].snippet, /pineapples/);
  assert.equal(found[0].matches, 1);
  assert.deepEqual(
    (await search('GĘŚLĄ')).map(item => item.id),
    [second.id]
  );
  assert.deepEqual(await search('hiddenneedle'), []);
  assert.equal((await app.request('/api/search?q=x')).status, 400);
  const patch = (id, body) => app.request(`/api/sessions/${id}`, body, { method: 'PATCH' });
  assert.equal((await patch(first.id, { title: '  Fruit   notes ' })).status, 200);
  assert.equal((await patch(first.id, { title: '' })).status, 400);
  assert.deepEqual(
    (await search('fruit notes')).map(item => item.id),
    [first.id]
  );
  assert.equal((await patch(first.id, { pinned: 'yes' })).status, 400);
  assert.equal((await patch(first.id, { pinned: true })).status, 200);
  assert.equal((await (await app.request('/api/state')).json()).sessions[0].id, first.id);
  const markdown = await app.request(`/api/sessions/${first.id}/export?format=markdown`);
  assert.match(markdown.headers.get('content-type')!, /markdown/);
  const text = await markdown.text();
  assert.match(text, /^# Fruit notes/);
  assert.match(text, /## You\n\nTell me about pineapples/);
  assert.match(text, /## Claude\n\nAnswer\./);
  assert.ok(!text.includes('hiddenneedle'));
});

test('a database from before pinned conversations is upgraded in place', async t => {
  const root = await fixture(t);
  const old = new DatabaseSync(path.join(root, 'workbench.sqlite'));
  old.exec(
    "CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, mode TEXT NOT NULL, repo TEXT NOT NULL, created TEXT NOT NULL); INSERT INTO sessions VALUES ('a','Old chat','chat','','2020-01-01T00:00:00.000Z')"
  );
  old.close();
  const store = openStore(root);
  beforeCleanup(root, () => store.close());
  assert.equal(store.conversations.list()[0].pinned, 0);
  const created = store.conversations.create('chat');
  store.conversations.setPinned(created.id, true);
  assert.equal(store.conversations.list()[0].id, created.id);
});

test('retry reruns the newest turn, and edit replaces a message and everything after it', async t => {
  const app = await appFixture(t);
  const session = await app.create('chat');
  const run = body => app.request(`/api/sessions/${session.id}/run`, body);
  const texts = () => app.store.messages.of(session.id).map(message => message.content.find(block => block.type === 'text').text);
  assert.equal((await run({ retry: true })).status, 404);
  app.queue.push(textResponse('A1'), textResponse('A2'), textResponse('A3'), textResponse('A4'));
  await turn(app, session, { text: 'first question' });
  assert.deepEqual(texts(), ['first question', 'A1']);
  await turn(app, session, { retry: true });
  assert.deepEqual(texts(), ['first question', 'A2']);
  assert.equal(app.bodies.at(-1).messages.length, 1);
  await turn(app, session, { text: 'second question' });
  assert.deepEqual(texts(), ['first question', 'A2', 'second question', 'A3']);
  const [first, answer] = app.store.messages.of(session.id);
  assert.equal((await run({ editFrom: answer.id, text: 'x' })).status, 404);
  assert.equal((await run({ retry: true, editFrom: first.id, text: 'x' })).status, 400);
  assert.equal((await run({ editFrom: first.id, text: '   ' })).status, 400);
  await turn(app, session, { editFrom: first.id, text: 'first, edited' });
  assert.deepEqual(texts(), ['first, edited', 'A4']);
  assert.equal(app.bodies.at(-1).messages.length, 1);
  // First turn, retry, second turn, and the edit each made one model request.
  assert.equal(app.store.spending.ledger(session.id).length, 4);
});

test('an edited message keeps its attachments', async t => {
  const app = await appFixture(t);
  const session = await app.create('chat');
  await turn(app, session, { text: 'Look', attachments: [{ name: 'shot.png', data: png.toString('base64') }] });
  const original = app.store.messages.of(session.id)[0];
  await turn(app, session, { editFrom: original.id, text: 'Look closer' });
  const edited = app.store.messages.of(session.id)[0];
  assert.equal(
    edited.content.find(block => block.type === 'attachment').blob,
    original.content.find(block => block.type === 'attachment').blob
  );
  assert.equal(edited.content.find(block => block.type === 'text').text, 'Look closer');
  assert.ok(app.bodies.at(-1).messages[0].content.some(block => block.type === 'image'));
});

test('replacing a message keeps a summary that began there valid', async t => {
  const root = await fixture(t);
  const store = openStore(root);
  beforeCleanup(root, () => store.close());
  const session = store.conversations.create('chat');
  const text = (value): any => [{ type: 'text', text: value }];
  const first = store.messages.add(session.id, 'user', text('one'));
  const reply = store.messages.add(session.id, 'assistant', text('a'));
  const second = store.messages.add(session.id, 'user', text('two'));
  store.messages.add(session.id, 'assistant', text('b'));
  store.messages.saveCompaction(session.id, 'Summary', second.id);
  const fresh = store.messages.replaceFrom(session.id, second.id, text('two, edited'));
  assert.equal(store.messages.compaction(session.id).from_id, fresh.id);
  assert.deepEqual(
    store.messages.of(session.id).map(message => message.id),
    [first.id, reply.id, fresh.id]
  );
  assert.deepEqual(store.messages.truncate(session.id, first.id), [reply.id, fresh.id]);
  assert.throws(() => store.messages.truncate(session.id, 'nope'), /not found/);
});

test('a fork copies a conversation up to one answer, with its own attachments', async t => {
  const app = await appFixture(t);
  const session = await app.create('chat');
  app.queue.push(textResponse('A1'), textResponse('A2'));
  await turn(app, session, { text: 'Look', attachments: [{ name: 'shot.png', data: png.toString('base64') }] });
  await turn(app, session, { text: 'Next' });
  const messages = app.store.messages.of(session.id);
  const response = await app.request(`/api/sessions/${session.id}/fork`, { messageId: messages[1].id });
  assert.equal(response.status, 201);
  const copy = await response.json();
  assert.match(copy.title, /\(fork\)$/);
  assert.notEqual(copy.id, session.id);
  const copied = app.store.messages.of(copy.id);
  assert.equal(copied.length, 2);
  assert.equal(app.store.messages.of(session.id).length, 4);
  const oldBlob = messages[0].content.find(block => block.type === 'attachment').blob;
  const newBlob = copied[0].content.find(block => block.type === 'attachment').blob;
  assert.notEqual(oldBlob, newBlob);
  assert.equal((await app.request(`/api/sessions/${copy.id}/attachments/${newBlob}`)).status, 200);
  assert.equal((await app.request(`/api/sessions/${session.id}/attachments/${newBlob}`)).status, 404);
  assert.deepEqual(app.store.conversations.context(copy.id), app.store.conversations.context(session.id));
  assert.equal((await app.request(`/api/sessions/${session.id}/fork`, { messageId: messages[0].id })).status, 400);
  assert.equal((await app.request(`/api/sessions/${session.id}/fork`, { messageId: 'nope' })).status, 400);
  app.queue.push(textResponse('A3'));
  await turn(app, copy, { text: 'Branch' });
  assert.equal(app.store.messages.of(copy.id).length, 4);
  assert.equal(app.store.messages.of(session.id).length, 4);
  assert.equal(app.store.spending.ledger(copy.id).length, 1);
});

test('a fork cannot end in the middle of a tool call', async t => {
  const app = await appFixture(t);
  const session = await app.create('code');
  app.queue.push(toolResponse('create_file', { path: 'x.txt', content: 'x' }), textResponse('Created.'));
  await turn(app, session, { text: 'Make x' });
  const messages = app.store.messages.of(session.id);
  assert.equal(messages.length, 4);
  assert.equal((await app.request(`/api/sessions/${session.id}/fork`, { messageId: messages[1].id })).status, 400);
  assert.equal((await app.request(`/api/sessions/${session.id}/fork`, { messageId: messages[2].id })).status, 400);
  const copy = await (await app.request(`/api/sessions/${session.id}/fork`, { messageId: messages[3].id })).json();
  assert.equal(app.store.messages.of(copy.id).length, 4);
  assert.equal(copy.repo, session.repo);
});

test('tags are normalized, searchable, and limited', async t => {
  const app = await appFixture(t);
  const session = await app.create('chat');
  const patch = body => app.request(`/api/sessions/${session.id}`, body, { method: 'PATCH' });
  const ok = await patch({ tags: ['Bug Fix', 'bug  fix', ' UI '] });
  assert.deepEqual((await ok.json()).tags, ['bug fix', 'ui']);
  for (const tags of [['<script>'], 'ui', Array.from({ length: 9 }, (_, index) => `t${index}`), ['x'.repeat(25)]]) {
    assert.equal((await patch({ tags })).status, 400, JSON.stringify(tags));
  }
  assert.deepEqual(
    (await (await app.request('/api/search?q=bug')).json()).map(item => item.id),
    [session.id]
  );
  assert.deepEqual((await (await app.request('/api/state')).json()).sessions[0].tags, ['bug fix', 'ui']);
  assert.deepEqual((await (await patch({ tags: [] })).json()).tags, []);
  assert.deepEqual(cleanTags(['A', 'a', '', 5, 'ok-1']), ['a', 'ok-1']);
});

test('a conversation can use its own model and its own instructions', async t => {
  const app = await appFixture(t);
  const a = await app.create('chat');
  const b = await app.create('chat');
  const patch = (id, body) => app.request(`/api/sessions/${id}`, body, { method: 'PATCH' });
  const patched = await patch(a.id, { model: 'claude-haiku-5-5' });
  assert.equal(patched.status, 200);
  assert.equal((await patched.json()).model, 'claude-haiku-5-5');
  await turn(app, a, { text: 'Use haiku' });
  assert.equal(app.bodies.at(-1).model, 'claude-haiku-5-5');
  await turn(app, b, { text: 'Use the default' });
  assert.equal(app.bodies.at(-1).model, defaultModel);
  assert.equal(app.store.settings().model, defaultModel);
  assert.equal((await patch(a.id, { model: 'bad model!' })).status, 400);
  assert.equal((await patch(a.id, { model: '' })).status, 200);
  await turn(app, a, { text: 'Back to default' });
  assert.equal(app.bodies.at(-1).model, defaultModel);
  await patch(a.id, { model: 'future-model' });
  assert.equal((await app.request(`/api/sessions/${a.id}/run`, { text: 'No price known' })).status, 400);
  const custom = await (await app.request('/api/sessions', { mode: 'chat', instructions: '  Be terse.  ' })).json();
  assert.equal(custom.instructions, 'Be terse.');
  await turn(app, custom, { text: 'Hi' });
  assert.ok(app.store.conversations.context(custom.id).system.startsWith('Be terse.'));
  assert.ok(app.store.conversations.context(b.id).system.startsWith('You are a helpful assistant'));
  assert.equal((await app.request('/api/sessions', { mode: 'chat', instructions: 'x'.repeat(16001) })).status, 400);
});

test('a database from before tags, models, and instructions is upgraded in place', async t => {
  const root = await fixture(t);
  const old = new DatabaseSync(path.join(root, 'workbench.sqlite'));
  old.exec(
    "CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, mode TEXT NOT NULL, repo TEXT NOT NULL, created TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0); INSERT INTO sessions VALUES ('a','Old chat','chat','','2020-01-01T00:00:00.000Z',0)"
  );
  old.close();
  const store = openStore(root);
  beforeCleanup(root, () => store.close());
  const [session] = store.conversations.list();
  assert.deepEqual(session.tags, []);
  assert.equal(session.model, '');
  assert.equal(session.instructions, '');
  store.conversations.setTags('a', ['kept']);
  assert.deepEqual(store.conversations.get('a').tags, ['kept']);
  assert.equal(readVersion(store.db), schemaVersion);
});

test('a second copy of the app does not open the same conversations, and changes nothing in them', async t => {
  const root = await fixture(t);
  const store = openStore(root);
  const { id } = store.conversations.create('code', root);
  store.messages.add(id, 'assistant', [toolResponse('run_command', { executable: 'node', args: [], reason: 'test' }).content[0]]);
  store.actions.add(id, 'command', { executable: 'node', args: [], reason: 'test', repo: root });
  assert.throws(() => openStore(root), /already running with the same conversations/);
  // The same from another process, which is how it happens to a person.
  const script = `import { Store } from ${JSON.stringify(new URL('../src/data/store.ts', import.meta.url).href)}; try { new Store(process.argv[1]); console.log('opened'); } catch (error) { console.log(error.message); }`;
  const other = await promisify(execFile)(process.execPath, [
    '--disable-warning=ExperimentalWarning',
    '--input-type=module',
    '-e',
    script,
    root
  ]);
  assert.match(other.stdout, /^This app is already running/);
  assert.equal(store.messages.of(id).length, 1);
  assert.equal(store.actions.of(id)[0].status, 'pending');
  // Once the first one is closed, the next start finds the unfinished step.
  store.close();
  const next = openStore(root);
  beforeCleanup(root, () => next.close());
  assert.equal(next.messages.of(id).length, 2);
  assert.equal(next.actions.of(id)[0].status, 'interrupted');
});

test('what the app asks most often is answered from an index, in old databases too, and deleted text is gone from the file', async t => {
  const root = await fixture(t);
  const first = openStore(root);
  const marker = 'a-very-private-sentence';
  first.db.exec('DROP INDEX usage_session; DROP INDEX actions_open');
  first.close();
  const store = openStore(root);
  beforeCleanup(root, () => store.close());
  const plan = (sql: string) =>
    store.db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .map((row: any) => row.detail)
      .join('\n');
  // Reading past the content of every message takes seconds with a thousand conversations, and the page asks for this list after every change.
  assert.match(plan("SELECT SUM(cost) FROM usage WHERE session_id='x'"), /COVERING INDEX usage_session/);
  assert.match(plan("SELECT MAX(created) FROM messages WHERE session_id='x'"), /COVERING INDEX messages_created/);
  assert.match(plan("UPDATE actions SET status='x' WHERE status IN ('pending','running')"), /INDEX actions_open/);
  const session = store.conversations.create('chat');
  store.messages.add(session.id, 'user', [{ type: 'text', text: marker }]);
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const file = String(store.db.prepare('PRAGMA database_list').get()!.file);
  assert.ok((await fs.readFile(file)).includes(marker));
  store.conversations.remove(session.id);
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  assert.ok(!(await fs.readFile(file)).includes(marker));
});

test('a database from a newer version of the app is refused and stays as it is', async t => {
  const root = await fixture(t);
  const file = path.join(root, 'my-ai-tokens.sqlite');
  const store = openStore(root);
  store.conversations.create('chat');
  store.db.exec(`PRAGMA user_version=${schemaVersion + 1}`);
  store.close();
  const before = await fs.readFile(file);
  assert.throws(() => openStore(root), /made by a newer version of this app: .*my-ai-tokens\.sqlite[\s\S]*Install the newer version/);
  assert.deepEqual(await fs.readFile(file), before);
});

test('several changes are saved together or not at all, also when an old database is upgraded', async t => {
  const root = await fixture(t);
  const file = path.join(root, 'my-ai-tokens.sqlite');
  const names = (db: DatabaseSync) =>
    db
      .prepare('SELECT name FROM sqlite_schema ORDER BY name')
      .all()
      .map(row => row.name);
  // The upgrade fails half-way here: this messages table has no conversation to index.
  let old = new DatabaseSync(file);
  old.exec('CREATE TABLE messages (id TEXT PRIMARY KEY)');
  const before = names(old);
  old.close();
  assert.throws(() => openStore(root), /session_id/);
  old = new DatabaseSync(file);
  assert.deepEqual(names(old), before);
  assert.equal(readVersion(old), 0);
  old.close();
  await fs.rm(file);

  const store = openStore(root);
  beforeCleanup(root, () => store.close());
  assert.throws(
    () =>
      store.transaction(() => {
        store.conversations.create('chat');
        throw new Error('stopped here');
      }),
    /stopped here/
  );
  assert.equal(store.conversations.list().length, 0);
  // SQLite can undo everything on its own. The reason is still the error that is reported.
  assert.throws(
    () =>
      store.transaction(() => {
        store.db.exec('ROLLBACK');
        throw new Error('the disk is full');
      }),
    /the disk is full/
  );
  assert.ok(store.transaction(() => store.conversations.create('chat')).id);
  assert.equal(store.conversations.list().length, 1);
});

test('a damaged database is reported and left alone, and one damaged message does not hide the others', async t => {
  const root = await fixture(t);
  const file = path.join(root, 'my-ai-tokens.sqlite');
  const damaged = [Buffer.from('this is not a database, and it is long enough to be read as one'.repeat(20)), Buffer.alloc(4096, 1)];
  for (const data of damaged) {
    await fs.writeFile(file, data);
    assert.throws(
      () => openStore(root),
      error => /settings is damaged: .*my-ai-tokens\.sqlite[\s\S]*move it to another folder/.test((error as Error).message)
    );
    assert.deepEqual(await fs.readFile(file), data);
  }
  await fs.rm(file);
  let store = openStore(root);
  const { id } = store.conversations.create('chat');
  for (const text of ['one', 'two', 'three']) store.messages.add(id, 'user', [{ type: 'text', text }]);
  store.saveSettings({ ...store.settings(), budget: 3 });
  store.db.exec(`UPDATE messages SET content='[{"type":"te' WHERE rowid=2`);
  store.close();
  store = openStore(root);
  assert.deepEqual(
    store.messages.of(id).map(message => message.content[0].text),
    ['one', '[This message cannot be shown: its saved data is damaged.]', 'three']
  );
  // Falling back to the default settings would quietly raise the spending limit.
  store.db.exec(`UPDATE settings SET data='{"budget":3'`);
  store.close();
  assert.throws(() => openStore(root), /is damaged/);
});
