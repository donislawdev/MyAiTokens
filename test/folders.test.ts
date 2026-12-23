// Choosing a project folder, and other folders of a conversation.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { tools } from '../src/agent/tools.ts';
import { browseFolders } from '../src/project/browse.ts';
import { cleanFolders, folderName, FolderSet } from '../src/project/folders.ts';
import { rootPath } from '../src/project/paths.ts';
import { appFixture, fixture, textResponse, toolResponse, turn } from './support/app.ts';
import { toolResults } from './support/helpers.ts';

test('the folder browser lists visible folders only, sorted, and says when a folder looks like a project', async t => {
  const root = await fixture(t);
  for (const name of ['beta', 'Alpha', '.hidden', 'node_modules', 'gamma 10', 'gamma 2']) await fs.mkdir(path.join(root, name));
  await fs.writeFile(path.join(root, 'file.txt'), 'not a folder');
  const listing = await browseFolders(root);
  assert.deepEqual(
    listing.folders.map(folder => folder.name),
    ['Alpha', 'beta', 'gamma 2', 'gamma 10']
  );
  assert.equal(listing.path, await fs.realpath(root));
  assert.equal(listing.parent, path.dirname(await fs.realpath(root)));
  assert.equal(listing.project, false);
  await fs.writeFile(path.join(root, 'package.json'), '{}');
  assert.equal((await browseFolders(root)).project, true);
  // Sub-folders that look like projects are marked, so the picker can show them.
  await fs.mkdir(path.join(root, 'beta', '.git'));
  const marked = await browseFolders(root);
  assert.deepEqual(
    marked.folders.filter(folder => folder.project).map(folder => folder.name),
    ['beta']
  );
  assert.equal((await browseFolders(path.join(root, 'file.txt'))).path, await fs.realpath(root));
  assert.equal((await browseFolders(root, { limit: 2 })).truncated, true);
  await assert.rejects(browseFolders(path.join(root, 'missing')), /does not exist/);
  await assert.rejects(browseFolders('relative/path'), /absolute/);
});

test('the folder browser is part of the protected API and remembers recent projects', async t => {
  const app = await appFixture(t);
  await fs.mkdir(path.join(app.root, 'project'));
  assert.equal((await fetch(`${app.base}/api/browse`)).status, 401);
  const session = await (await app.request('/api/sessions', { mode: 'code', repo: path.join(app.root, 'project') })).json();
  const listing = await (await app.request('/api/browse')).json();
  assert.equal(listing.path, session.repo);
  assert.deepEqual(listing.recent, [session.repo]);
  const parent = await (await app.request(`/api/browse?path=${encodeURIComponent(app.root)}`)).json();
  assert.ok(parent.folders.some(folder => folder.name === 'project'));
  assert.equal((await app.request('/api/browse?path=relative')).status, 400);
  assert.equal((await app.request(`/api/browse?path=${encodeURIComponent(path.join(app.root, 'missing'))}`)).status, 400);
});

test('added folders get short unique names, and paths are routed to the folder they belong to', async t => {
  const project = await rootPath(await fixture(t));
  const shared = await rootPath(await fixture(t));
  await fs.mkdir(path.join(project, 'inner'));
  assert.equal(folderName('C:\\work\\my lib!'.replace(/\\/g, path.sep), ['my-lib']), 'my-lib-2');
  const folders = await cleanFolders([{ path: shared }, { path: shared, write: true }], project);
  assert.equal(folders.length, 1);
  assert.equal(folders[0].write, false);
  assert.equal(folders[0].path, shared);
  await assert.rejects(cleanFolders([{ path: project }], project), /inside it/);
  await assert.rejects(cleanFolders([{ path: path.join(project, 'inner') }], project), /inside it/);
  await assert.rejects(cleanFolders([{ path: path.join(shared, 'missing') }], project), /does not exist/);
  await assert.rejects(
    cleanFolders(
      Array.from({ length: 11 }, () => ({ path: shared })),
      project
    ),
    /at most 10/
  );
  const set = new FolderSet(project, folders);
  const name = folders[0].name;
  assert.equal(set.locate(`@${name}/src/a.js`).path, 'src/a.js');
  assert.equal(set.locate(`@${name}/src/a.js`).folder!.name, name);
  assert.equal(set.locate(path.join(shared, 'b.js')).folder!.name, name);
  assert.equal(set.locate(path.join(project, 'c.js')).folder, null);
  assert.equal(set.locate('c.js').path, 'c.js');
  assert.throws(() => set.locate('@nothing/x'), /no added folder/);
  assert.throws(() => set.locate(path.join(os.tmpdir(), 'elsewhere', 'x.js')), /request_folder_access/);
  assert.match(set.describe(), new RegExp(`@${name} = .*read only`));
});

test('Claude reads an added folder, changes it only when allowed, and a change there can be reverted', async t => {
  const app = await appFixture(t);
  const shared = await rootPath(await fixture(t));
  await fs.writeFile(path.join(shared, 'lib.js'), 'export const x = 1;\n');
  await fs.writeFile(path.join(shared, '.env'), 'SECRET=1');
  const session = await app.create('code');
  assert.equal((await app.request(`/api/sessions/${session.id}`, { folders: [{ path: app.root }] }, { method: 'PATCH' })).status, 400);
  const patched = await (await app.request(`/api/sessions/${session.id}`, { folders: [{ path: shared }] }, { method: 'PATCH' })).json();
  const name = patched.folders[0].name;
  assert.equal(patched.folders[0].write, false);
  app.queue.push(
    toolResponse('read_file', { path: `@${name}/lib.js` }, 't1'),
    toolResponse('edit_file', { path: `@${name}/lib.js`, old_text: '1', new_text: '2' }, 't2'),
    toolResponse('read_file', { path: `@${name}/.env` }, 't3'),
    toolResponse('list_files', { directory: `@${name}` }, 't4'),
    textResponse('Done.')
  );
  await turn(app, session, { text: 'Look at the library' });
  const first = app.bodies.at(-1);
  assert.ok(first.messages[0].content.some(block => block.type === 'text' && /changed the folders you can use/.test(block.text)));
  const [readResult, editResult, secretResult, listResult] = toolResults(first);
  assert.match(readResult.text, new RegExp(`\\[@${name}/lib\\.js · lines 1-1 of 1\\]`));
  assert.equal(editResult.is_error, true);
  assert.match(editResult.text, /read only/);
  assert.equal(secretResult.is_error, true);
  assert.match(listResult.text, new RegExp(`@${name}/lib\\.js`));
  assert.doesNotMatch(listResult.text, /\.env/);
  assert.equal(await fs.readFile(path.join(shared, 'lib.js'), 'utf8'), 'export const x = 1;\n');

  await app.request(`/api/sessions/${session.id}`, { folders: [{ ...patched.folders[0], write: true }] }, { method: 'PATCH' });
  app.queue.push(
    toolResponse('edit_file', { path: path.join(shared, 'lib.js'), old_text: '1', new_text: '2' }, 't5'),
    textResponse('Changed.')
  );
  await turn(app, session, { text: 'Change it' });
  assert.equal(await fs.readFile(path.join(shared, 'lib.js'), 'utf8'), 'export const x = 2;\n');
  const edit = app.store.actions.of(session.id).find(action => action.kind === 'file');
  assert.equal(edit.payload.folder, name);
  assert.equal(edit.payload.repo, shared);
  assert.equal(edit.result, `Saved @${name}/lib.js`);
  // Once the folder is read only again, the change can no longer be undone from here.
  await app.request(`/api/sessions/${session.id}`, { folders: [{ ...patched.folders[0], write: false }] }, { method: 'PATCH' });
  assert.equal((await app.request(`/api/actions/${edit.id}/revert`, {})).status, 409);
  await app.request(`/api/sessions/${session.id}`, { folders: [{ ...patched.folders[0], write: true }] }, { method: 'PATCH' });
  assert.equal((await app.request(`/api/actions/${edit.id}/revert`, {})).status, 200);
  assert.equal(await fs.readFile(path.join(shared, 'lib.js'), 'utf8'), 'export const x = 1;\n');
});

test('Claude can ask for another folder, and gets it only when the user agrees', async t => {
  const app = await appFixture(t);
  const wanted = await rootPath(await fixture(t));
  const refused = await rootPath(await fixture(t));
  await fs.writeFile(path.join(wanted, 'notes.md'), 'hello\n');
  const session = await app.create('code');
  const name = folderName(wanted);
  app.queue.push(
    toolResponse('request_folder_access', { path: refused, reason: 'Not this one.' }, 't1'),
    toolResponse('request_folder_access', { path: wanted, reason: 'The notes live there.' }, 't2'),
    toolResponse('read_file', { path: `@${name}/notes.md` }, 't3'),
    textResponse('Read it.')
  );
  await turn(app, session, { text: 'Read my notes' }, action => action.kind !== 'folder' || action.payload.path === wanted);
  const [denied, granted, read] = toolResults(app.bodies.at(-1));
  assert.equal(denied.is_error, true);
  assert.match(denied.text, /denied/);
  assert.match(granted.text, new RegExp(`available as @${name} \\(read only\\)`));
  assert.match(read.text, /hello/);
  assert.deepEqual(app.store.conversations.get(session.id).folders, [{ name, path: wanted, write: false }]);
  assert.ok(tools.some(tool => tool.name === 'request_folder_access'));
});
