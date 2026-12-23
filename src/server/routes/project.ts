// The project of a Code conversation: choosing its folder, looking at files, Git, and undoing a change.
import { reverseProposal } from '../../project/approval.ts';
import { browseFolders } from '../../project/browse.ts';
import { FolderSet } from '../../project/folders.ts';
import { gitCommit, gitDiff, gitStatus } from '../../project/git.ts';
import { listFiles } from '../../project/file-list.ts';
import { applyChange } from '../../project/proposal.ts';
import { Workspace } from '../../project/workspace.ts';
import type { Session } from '../../types.ts';
import { errorMessage } from '../../values.ts';
import { fail, route, type Call, type Route } from '../http.ts';
import type { AppState } from '../state.ts';

function codeConversation(state: AppState, id: string, message: string): Session {
  const session = state.conversation(id);
  if (session.mode !== 'code') throw fail(message);
  return session;
}
const workspaceOf = (state: AppState, id: string) => new Workspace(codeConversation(state, id, 'Select a Code workspace first.').repo);
const repositoryOf = (state: AppState, id: string) => codeConversation(state, id, 'Git is available in Code conversations.').repo;

async function browse({ store }: AppState, { url }: Call) {
  const recent = [
    ...new Set(
      store.conversations
        .list()
        .filter(item => item.mode === 'code' && item.repo)
        .map(item => item.repo)
    )
  ].slice(0, 8);
  const wanted = url.searchParams.get('path') || '';
  // Start where the user last worked, falling back to their home folder when that folder is gone.
  const listing = await browseFolders(wanted || recent[0] || '').catch(error => {
    if (wanted) throw error;
    return browseFolders('');
  });
  return { ...listing, recent };
}

async function commit(state: AppState, { params: [id], body }: Call) {
  const repo = repositoryOf(state, id);
  state.requireIdle(id);
  const input = await body();
  state.requireIdle(id);
  const run = state.runs.start(id, 'git');
  try {
    return { output: await gitCommit(repo, input.message, input.paths) };
  } finally {
    state.finish(run);
  }
}

async function revert(state: AppState, { params: [id] }: Call) {
  const { store, runs } = state;
  const action = store.actions.get(id);
  if (action?.kind !== 'file') throw fail('Action not found.', 404);
  const { payload } = action;
  if (action.status !== 'completed' || payload.revertOf) throw fail('Only a saved file change can be reverted, and only once.', 409);
  const owner = state.conversation(action.session_id);
  state.requireIdle(owner.id);
  // A change in an added folder is undone there, as long as the conversation may still change that folder.
  const added = payload.folder ? new FolderSet(owner.repo, owner.folders).find(payload.repo) : null;
  if (payload.folder && !added?.write) {
    throw fail(
      'This change was made in a folder that this conversation can no longer change. Add the folder again with changes allowed, or undo it by hand.',
      409
    );
  }
  const root = added ? added.path : owner.repo;
  const reverse = reverseProposal({ ...payload, repo: root });
  const record = store.actions.add(owner.id, 'file', { ...reverse, revertOf: action.id, ...(added ? { folder: added.name } : {}) });
  const run = runs.start(owner.id, 'revert');
  try {
    store.actions.setStatus(record.id, 'running');
    const result = await applyChange(new Workspace(root), reverse);
    store.actions.setStatus(record.id, 'completed', result);
    store.actions.setStatus(action.id, 'reverted', action.result || '');
    return { ok: true, result };
  } catch (error) {
    const message = errorMessage(error);
    store.actions.setStatus(record.id, 'failed', message);
    throw fail(/changed/.test(message) ? `${message} Revert later changes to this file first, or undo it by hand.` : message, 409);
  } finally {
    state.finish(run);
  }
}

export const projectRoutes = (state: AppState): Route[] => [
  route('GET', '/api/browse', call => browse(state, call)),
  route('GET', '/api/sessions/:id/files', ({ params: [id] }) => listFiles(workspaceOf(state, id))),
  route('GET', '/api/sessions/:id/file', async ({ params: [id], url }) => ({
    text: await workspaceOf(state, id).read(url.searchParams.get('path'))
  })),
  route('GET', '/api/sessions/:id/git', ({ params: [id] }) => gitStatus(repositoryOf(state, id))),
  route('GET', '/api/sessions/:id/git/diff', async ({ params: [id], url }) => ({
    diff: await gitDiff(repositoryOf(state, id), url.searchParams.get('path') ?? undefined)
  })),
  route('POST', '/api/sessions/:id/git/commit', call => commit(state, call)),
  route('POST', '/api/actions/:id/revert', call => revert(state, call))
];
