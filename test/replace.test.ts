// One text replaced by another in many files: which places are found, and that nobody's file changes before every one has a decision.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ActionStatus } from '../src/types.ts';
import { rootPath } from '../src/project/paths.ts';
import { proposeReplacement } from '../src/project/replace.ts';
import { Workspace } from '../src/project/workspace.ts';
import { appFixture, collectEvents, fixture, textResponse, toolResponse, turn } from './support/app.ts';
import { read, toolResults } from './support/helpers.ts';
import { fuzz } from './support/random.ts';

async function project(t: TestContext, files: Record<string, string>) {
  const root = await fixture(t);
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), text);
  }
  return new Workspace(await rootPath(root));
}
const after = ({ changes }: Awaited<ReturnType<typeof proposeReplacement>>) =>
  Object.fromEntries(changes.map(({ payload, count }) => [payload.path, [payload.after, count]]));

test('every occurrence is found, literally and with its upper and lower case, and secrets are never touched', async t => {
  const workspace = await project(t, {
    'a.js': 'load(x);\r\nreload(load);\r\n',
    'sub/b.md': 'Call load, or preload, or load_all, or żload.\n',
    'c.txt': 'LOAD and Load\n',
    'd.bin': 'load\0load',
    '.env': 'load=1\n'
  });
  const everywhere = await proposeReplacement(workspace, { old_text: 'load', new_text: '$&-$1' }, '');
  assert.deepEqual(after(everywhere), {
    'a.js': ['$&-$1(x);\r\nre$&-$1($&-$1);\r\n', 3],
    'sub/b.md': ['Call $&-$1, or pre$&-$1, or $&-$1_all, or ż$&-$1.\n', 4]
  });
  assert.deepEqual(everywhere.otherCase, ['c.txt']);
  const words = await proposeReplacement(workspace, { old_text: 'load', new_text: 'open', whole_word: true }, '');
  assert.deepEqual(after(words), {
    'a.js': ['open(x);\r\nreload(open);\r\n', 2],
    'sub/b.md': ['Call open, or preload, or load_all, or żload.\n', 1]
  });
  const inFolder = await proposeReplacement(workspace, { old_text: 'load', new_text: 'open' }, 'sub/');
  assert.deepEqual(Object.keys(after(inFolder)), ['sub/b.md']);
});

test('a replacement that makes no sense, or that is too large to look at, is refused', async t => {
  const workspace = await project(t, Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`f${index}.txt`, 'here\n'])));
  const refused: [object, RegExp][] = [
    [{ old_text: '', new_text: 'x' }, /non-empty old_text/],
    [{ old_text: 'here' }, /new_text/],
    [{ old_text: ['here'], new_text: 'x' }, /old_text/],
    [{ old_text: 'here', new_text: 'here' }, /the same/],
    [{ old_text: 'here', new_text: 'a\nb' }, /one line each/],
    [{ old_text: 'here', new_text: 'there' }, /101 files would change/]
  ];
  for (const [input, reason] of refused) await assert.rejects(proposeReplacement(workspace, input, ''), reason);
  assert.equal((await proposeReplacement(workspace, { old_text: 'here', new_text: '' }, 'f10')).changes.length, 2);
});

test('only the files that would change count toward the size that can be changed at once', async t => {
  const text = `LOAD\n${'a line of a file that is long enough\n'.repeat(25000)}`;
  const large = Array.from({ length: 12 }, (_, index) => [`large${index}.txt`, text]);
  const workspace = await project(t, { ...Object.fromEntries(large), 'small.txt': 'load\n' });
  const { changes, otherCase } = await proposeReplacement(workspace, { old_text: 'load', new_text: 'open' }, '');
  assert.deepEqual([changes.length, otherCase.length], [1, 12]);
  await assert.rejects(proposeReplacement(workspace, { old_text: 'LOAD', new_text: 'OPEN' }, ''), /too large to change at once/);
});

test('fuzz: a literal replacement is the same as cutting the text and joining it again', async t => {
  const workspace = await project(t, {});
  const file = path.join(workspace.root, 'a.txt');
  const letters = ['a', 'b', 'A', '.', '*', '$', '\\', '(', '🦊', 'ż', ' ', '\n'];
  await fuzz(async random => {
    const word = (most: number) => Array.from({ length: random.between(1, most) }, () => random.pick(letters)).join('');
    const text = word(60);
    const from = word(2).replaceAll('\n', 'a');
    const to = word(3).replaceAll('\n', 'b');
    if (from === to) return;
    await fs.writeFile(file, text);
    const { changes, otherCase } = await proposeReplacement(workspace, { old_text: from, new_text: to }, '');
    assert.equal(changes[0]?.payload.after ?? text, text.split(from).join(to));
    assert.equal(changes.length === 0 && otherCase.length === 0, !text.toLowerCase().includes(from.toLowerCase()));
  }, 60);
});

const files = { 'a.js': 'old();\n', 'b.js': 'old(1);\n', 'c.js': 'old(2);\n' };
async function app(t: TestContext) {
  const answers = [toolResponse('replace_in_files', { old_text: 'old', new_text: 'fresh' }), textResponse('Done.')];
  const started = await appFixture(t, { message: async () => answers.shift() });
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(started.root, name), text);
  return { app: started, session: await started.create('code') };
}
const contents = (app: { root: string }) => Promise.all(Object.keys(files).map(name => read(app, name)));

test('one answer decides about all files, only what was agreed to is saved, and every file can be undone', async t => {
  const { app: started, session } = await app(t);
  let asked = 0;
  await turn(started, session, { text: 'Rename it.' }, async action => {
    asked++;
    // The first file is rejected by itself. The answer to the second one is for the rest too.
    if (action.payload.path === 'a.js') return false;
    if (action.payload.path !== 'b.js') return true;
    assert.deepEqual(await contents(started), Object.values(files));
    assert.equal((await started.request(`/api/actions/${action.id}`, { approved: true, all: true })).status, 200);
    return true;
  });
  assert.equal(asked, 3);
  assert.deepEqual(await contents(started), ['old();\n', 'fresh(1);\n', 'fresh(2);\n']);
  const [result] = toolResults(started.bodies.at(-1));
  assert.match(result.text, /Replaced in 2 of 3 files \(places in each\): b\.js \(1\), c\.js \(1\)\./);
  assert.match(result.text, /rejected the change of: a\.js/);
  const saved = started.store.actions.of(session.id).filter(action => action.status === 'completed');
  for (const { id } of saved) assert.equal((await started.request(`/api/actions/${id}/revert`, {})).status, 200);
  assert.deepEqual(await contents(started), Object.values(files));
});

test('a task that is stopped while files are saved says which ones were saved, and asks the model nothing more', async t => {
  const { app: started, session } = await app(t);
  const setStatus = started.store.actions.setStatus.bind(started.store.actions);
  started.store.actions.setStatus = (id: string, status: ActionStatus, result?: string) => {
    setStatus(id, status, result);
    if (status === 'completed') started.runs.stopAll('Stopped by the user.');
  };
  await turn(started, session, { text: 'Rename it.' }, async () => true);
  assert.deepEqual(await contents(started), ['fresh();\n', 'old(1);\n', 'old(2);\n']);
  assert.deepEqual(
    started.store.actions
      .of(session.id)
      .map(action => action.status)
      .sort(),
    ['completed', 'failed', 'failed']
  );
  assert.equal(started.bodies.length, 1);
  const saved = JSON.stringify(started.store.messages.of(session.id));
  assert.match(saved, /Replaced in 1 of 3 files \(places in each\): a\.js \(1\)\./);
  assert.match(saved, /b\.js: Stopped by the user\./);
});

test('a task that is stopped before every file has a decision changes none of them', async t => {
  const { app: started, session } = await app(t);
  const response = await started.request(`/api/sessions/${session.id}/run`, { text: 'Rename it.' });
  await collectEvents(response, async event => {
    if (event.type !== 'action' || event.data.status !== 'pending') return;
    if (event.data.payload.path === 'c.js') await started.request(`/api/sessions/${session.id}/stop`, {});
    else await started.request(`/api/actions/${event.data.id}`, { approved: true });
  });
  assert.deepEqual(await contents(started), Object.values(files));
  const statuses = started.store.actions.of(session.id).map(action => action.status);
  assert.ok(!statuses.includes('completed') && !statuses.includes('running'), statuses.join());
});
