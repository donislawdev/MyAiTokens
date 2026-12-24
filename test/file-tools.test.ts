// File changes proposed by the model, and undoing them.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { tools } from '../src/agent/tools.ts';
import * as approvalModule from '../src/project/approval.ts';
import * as checksModule from '../src/project/checks.ts';
import { rootPath } from '../src/project/paths.ts';
import { applyChange, proposeChange } from '../src/project/proposal.ts';
import { Workspace } from '../src/project/workspace.ts';
import { errorMessage } from '../src/values.ts';
import { appFixture, fixture, loosely, textResponse, toolResponse, turn } from './support/app.ts';
import { read, toolResults, wait } from './support/helpers.ts';

const { reverseProposal } = loosely(approvalModule);
const { syntaxProblem } = loosely(checksModule);

const present = (app, file) =>
  fs.access(path.join(app.root, file)).then(
    () => true,
    () => false
  );

// Saves a change of "one" to "two" while the file is open, as in an editor or a virus scanner that is just reading it.
async function savedWhileOpen(t: TestContext, meanwhile: (open: FileHandle) => Promise<unknown>) {
  const root = await fixture(t);
  const workspace = new Workspace(await rootPath(root));
  const file = path.join(root, 'a.txt');
  const open = await fs.open(file, 'wx+');
  try {
    await open.writeFile('one\n');
    const edit = await proposeChange(workspace, 'edit_file', { path: 'a.txt', old_text: 'one', new_text: 'two' });
    const [outcome] = await Promise.all([applyChange(workspace, edit).catch(errorMessage), meanwhile(open)]);
    assert.deepEqual(await fs.readdir(root), ['a.txt']);
    return [outcome, await fs.readFile(file, 'utf8')];
  } finally {
    await open.close();
  }
}
test('a file that another program is just reading is saved once that program is done', async t => {
  const outcome = await savedWhileOpen(t, async open => {
    await wait(100);
    await open.close();
  });
  assert.deepEqual(outcome, ['Saved a.txt', 'two\n']);
});
test(
  'a file that stays open in another program is left alone, and so is what that program saves meanwhile',
  { skip: process.platform !== 'win32' && 'only Windows does not replace an open file' },
  async t => {
    const [reason, text] = await savedWhileOpen(t, async () => {});
    assert.match(reason, /open in another program/);
    assert.equal(text, 'one\n');
    const changed = await savedWhileOpen(t, async open => {
      await wait(100);
      await open.write('new', 0);
    });
    assert.match(changed[0], /changed/);
    assert.equal(changed[1], 'new\n');
  }
);

test('delete_file and rename_file are proposed, applied, and protected like other edits', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(await rootPath(root));
  await fs.writeFile(path.join(root, 'a.txt'), 'alpha\n');
  await fs.writeFile(path.join(root, 'b.txt'), 'beta\n');
  const removal = await proposeChange(workspace, 'delete_file', { path: 'a.txt' });
  assert.equal(removal.after, null);
  assert.equal(removal.before, 'alpha\n');
  assert.equal(await applyChange(workspace, removal), 'Deleted a.txt');
  await assert.rejects(fs.access(path.join(root, 'a.txt')));
  await assert.rejects(proposeChange(workspace, 'delete_file', { path: 'a.txt' }), /does not exist/);
  const move = await proposeChange(workspace, 'rename_file', { path: 'b.txt', new_path: 'sub/c.txt' });
  assert.equal(await applyChange(workspace, move), 'Moved b.txt to sub/c.txt');
  assert.equal(await fs.readFile(path.join(root, 'sub', 'c.txt'), 'utf8'), 'beta\n');
  await assert.rejects(fs.access(path.join(root, 'b.txt')));
  await fs.writeFile(path.join(root, 'd.txt'), 'delta');
  await assert.rejects(proposeChange(workspace, 'rename_file', { path: 'd.txt', new_path: 'sub/c.txt' }), /already exists/);
  await assert.rejects(proposeChange(workspace, 'rename_file', { path: 'd.txt', new_path: '../outside.txt' }), /outside|excluded/);
  await assert.rejects(proposeChange(workspace, 'rename_file', { path: 'd.txt', new_path: '.env' }), /excluded/);
  await assert.rejects(proposeChange(workspace, 'rename_file', { path: 'd.txt' }), /new_path/);
  const stale = await proposeChange(workspace, 'delete_file', { path: 'd.txt' });
  await fs.writeFile(path.join(root, 'd.txt'), 'changed since');
  await assert.rejects(applyChange(workspace, stale), /changed since/);
  assert.equal(await fs.readFile(path.join(root, 'd.txt'), 'utf8'), 'changed since');
});

test('edit_file can apply several edits in one proposal, each against the text left by the one before', async t => {
  const root = await fixture(t);
  const workspace = new Workspace(await rootPath(root));
  await fs.writeFile(path.join(root, 'm.js'), 'one\ntwo\nthree\n');
  const edit = await proposeChange(workspace, 'edit_file', {
    path: 'm.js',
    edits: [
      { old_text: 'one', new_text: '1' },
      { old_text: 'three', new_text: '3' }
    ]
  });
  assert.equal(edit.after, '1\ntwo\n3\n');
  const chained = await proposeChange(workspace, 'edit_file', {
    path: 'm.js',
    edits: [
      { old_text: 'one', new_text: 'two' },
      { old_text: 'two\ntwo', new_text: 'x' }
    ]
  });
  assert.equal(chained.after, 'x\nthree\n');
  await assert.rejects(
    proposeChange(workspace, 'edit_file', {
      path: 'm.js',
      edits: [
        { old_text: 'one', new_text: '1' },
        { old_text: 'missing', new_text: 'x' }
      ]
    }),
    /Edit 2 of 2/
  );
  await assert.rejects(proposeChange(workspace, 'edit_file', { path: 'm.js', edits: [] }), /between 1 and 50/);
  await assert.rejects(
    proposeChange(workspace, 'edit_file', { path: 'm.js', old_text: 'one', new_text: '1', edits: [{ old_text: 'two', new_text: '2' }] }),
    /not both/
  );
  await applyChange(workspace, edit);
  assert.equal(await fs.readFile(path.join(root, 'm.js'), 'utf8'), '1\ntwo\n3\n');
});

test('the agent offers delete, rename, and multi-edit tools', () => {
  const names = tools.map(tool => tool.name);
  for (const name of ['list_files', 'read_file', 'search_files', 'edit_file', 'create_file', 'delete_file', 'rename_file', 'run_command']) {
    assert.ok(names.includes(name), name);
  }
  assert.deepEqual(tools.find(tool => tool.name === 'edit_file')!.input_schema.required, ['path']);
  assert.ok(tools.find(tool => tool.name === 'edit_file')!.input_schema.properties.edits);
});

test('a saved file change can be reverted, and Claude is told once on the next message', async t => {
  const app = await appFixture(t);
  await fs.writeFile(path.join(app.root, 'main.js'), 'old');
  const session = await app.create('code');
  app.queue.push(toolResponse('edit_file', { path: 'main.js', old_text: 'old', new_text: 'new' }), textResponse('Done.'));
  await turn(app, session, { text: 'Update main.js' });
  assert.equal(await read(app, 'main.js'), 'new');
  const [action] = app.store.actions.of(session.id);
  assert.equal((await app.request(`/api/actions/${action.id}/revert`, {})).status, 200);
  assert.equal(await read(app, 'main.js'), 'old');
  assert.equal(app.store.actions.get(action.id).status, 'reverted');
  assert.equal((await app.request(`/api/actions/${action.id}/revert`, {})).status, 409);
  const actions = app.store.actions.of(session.id);
  assert.equal(actions.length, 2);
  assert.equal(actions[1].payload.revertOf, action.id);
  assert.equal(actions[1].status, 'completed');
  await turn(app, session, { text: 'Continue' });
  assert.ok(
    app.bodies
      .at(-1)
      .messages.at(-1)
      .content.some(block => block.type === 'text' && /reverted changes to main\.js/.test(block.text))
  );
  await turn(app, session, { text: 'And again' });
  assert.ok(
    !app.bodies
      .at(-1)
      .messages.at(-1)
      .content.some(block => /reverted changes/.test(block.text ?? ''))
  );
});

test('a revert refuses to overwrite later changes to the same file', async t => {
  const app = await appFixture(t);
  await fs.writeFile(path.join(app.root, 'main.js'), 'old');
  const session = await app.create('code');
  app.queue.push(toolResponse('edit_file', { path: 'main.js', old_text: 'old', new_text: 'newer' }), textResponse('Done.'));
  await turn(app, session, { text: 'Update' });
  const [action] = app.store.actions.of(session.id);
  await fs.writeFile(path.join(app.root, 'main.js'), 'edited by hand');
  const blocked = await app.request(`/api/actions/${action.id}/revert`, {});
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /changed since/);
  assert.equal(await read(app, 'main.js'), 'edited by hand');
  assert.equal(app.store.actions.get(action.id).status, 'completed');
  assert.equal((await app.request('/api/actions/not-an-action/revert', {})).status, 404);
});

test('reverting a created file removes it, and reverting a delete or rename restores the original', async t => {
  const app = await appFixture(t);
  await fs.writeFile(path.join(app.root, 'keep.txt'), 'keep me\n');
  await fs.writeFile(path.join(app.root, 'move.txt'), 'move me\n');
  const session = await app.create('code');
  app.queue.push(
    toolResponse('create_file', { path: 'made.txt', content: 'hello\n' }, 't1'),
    toolResponse('delete_file', { path: 'keep.txt' }, 't2'),
    toolResponse('rename_file', { path: 'move.txt', new_path: 'moved/there.txt' }, 't3'),
    textResponse('All done.')
  );
  await turn(app, session, { text: 'Do three things' });
  assert.equal(await present(app, 'made.txt'), true);
  assert.equal(await present(app, 'keep.txt'), false);
  assert.equal(await present(app, 'move.txt'), false);
  assert.equal(await read(app, 'moved/there.txt'), 'move me\n');
  const originals = app.store.actions.of(session.id).filter(action => !action.payload.revertOf);
  assert.equal(originals.length, 3);
  for (const action of originals) assert.equal((await app.request(`/api/actions/${action.id}/revert`, {})).status, 200);
  assert.equal(await present(app, 'made.txt'), false);
  assert.equal(await read(app, 'keep.txt'), 'keep me\n');
  assert.equal(await read(app, 'move.txt'), 'move me\n');
  assert.equal(await present(app, 'moved/there.txt'), false);
  assert.deepEqual(reverseProposal({ repo: 'r', path: 'a', before: 'x', after: 'y' }), { repo: 'r', path: 'a', before: 'y', after: 'x' });
  assert.deepEqual(reverseProposal({ repo: 'r', path: 'a', renameTo: 'b', before: 'x', after: 'x' }), {
    repo: 'r',
    path: 'b',
    renameTo: 'a',
    before: 'x',
    after: 'x'
  });
});

test('read_files, file_outline, copy_file, and create_directory work like the other file tools, and can be undone', async t => {
  const app = await appFixture(t);
  await fs.writeFile(path.join(app.root, 'a.js'), 'export function a() {}\n');
  await fs.writeFile(path.join(app.root, 'b.md'), '# Title\n');
  await fs.writeFile(path.join(app.root, '.env'), 'SECRET=1');
  const session = await app.create('code');
  app.queue.push(
    toolResponse('read_files', { paths: ['a.js', 'b.md', '.env', 'missing.txt'] }, 't1'),
    toolResponse('file_outline', { path: 'a.js' }, 't2'),
    toolResponse('copy_file', { path: 'a.js', new_path: 'copy/a.js' }, 't3'),
    toolResponse('create_directory', { path: 'empty' }, 't4'),
    toolResponse('copy_file', { path: 'a.js', new_path: 'b.md' }, 't5'),
    textResponse('Done.')
  );
  await turn(app, session, { text: 'Use the tools' });
  const [many, outline, copied, made, refused] = toolResults(app.bodies.at(-1));
  assert.match(many.text, /\[a\.js · lines 1-1 of 1\][\s\S]*\[b\.md · lines 1-1 of 1\]/);
  assert.match(many.text, /\[\.env: .*excluded/);
  assert.match(many.text, /\[missing\.txt: /);
  assert.doesNotMatch(many.text, /SECRET/);
  assert.match(outline.text, /outline .*\n1\texport function a\(\) \{\}/);
  assert.equal(copied.text, 'Saved copy/a.js');
  assert.equal(await read(app, 'copy/a.js'), 'export function a() {}\n');
  assert.equal(made.text, 'Created folder empty');
  assert.ok((await fs.stat(path.join(app.root, 'empty'))).isDirectory());
  assert.equal(refused.is_error, true);
  assert.match(refused.text, /already exists/);
  const actions = app.store.actions.of(session.id).filter(action => action.kind === 'file');
  for (const action of actions) assert.equal((await app.request(`/api/actions/${action.id}/revert`, {})).status, 200);
  assert.equal(await present(app, 'copy/a.js'), false);
  assert.equal(await present(app, 'empty'), false);
});

test('a syntax error is reported only when the edit introduced it', async () => {
  assert.match(await syntaxProblem('src/a.js', 'const a = ;\n', 'const a = 1;\n'), /SyntaxError/);
  assert.match(await syntaxProblem('src/new.mjs', 'export const = 1;\n', null), /SyntaxError/);
  assert.equal(await syntaxProblem('src/a.js', 'const a = 2;\n', 'const a = 1;\n'), null);
  // JSX in a .js file fails the plain check before and after: no false alarm.
  assert.equal(await syntaxProblem('src/view.js', 'const v = <div>2</div>;\n', 'const v = <div>1</div>;\n'), null);
  assert.match(await syntaxProblem('data.json', '{"a": }', '{"a": 1}'), /JSON/);
  assert.equal(await syntaxProblem('tsconfig.json', '{ // comment\n}', '{}'), null);
  assert.equal(await syntaxProblem('notes.txt', '((', ''), null);
});
