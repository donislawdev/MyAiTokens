// Conversations: creating, changing, copying, importing, exporting, summarizing, and reviewing many files at once.
import { previewBatch, submitBatch } from '../../conversation/batch.ts';
import { compactSession, summaryModel } from '../../conversation/compact.ts';
import { estimateTurn } from '../../agent/estimate.ts';
import { conversationMarkdown } from '../../conversation/export.ts';
import { validateImport } from '../../conversation/importer.ts';
import { getPrice } from '../../costs/pricing.ts';
import { usageStats } from '../../costs/stats.ts';
import { cleanFolders, FolderSet } from '../../project/folders.ts';
import { rootPath } from '../../project/paths.ts';
import { isModelName, providers } from '../../providers/registry.ts';
import { searchConversations } from '../../conversation/search.ts';
import { forkConversation, saveImport } from '../../conversation/copy.ts';
import { cleanTags } from '../../conversation/tags.ts';
import type { BatchView, ConversationView } from '../../page-data.ts';
import type { Session } from '../../types.ts';
import { errorCode, errorMessage, isText, type JsonObject } from '../../values.ts';
import { forPage } from '../approvals.ts';
import { readMessage } from '../message.ts';
import { fail, route, sendFile, type Call, type Route } from '../http.ts';
import type { AppState } from '../state.ts';

const requireComputer = ({ device }: AppState) => {
  if (device === 'phone') throw fail('Code works with a project folder, so it needs the app on a computer. On a phone there is only Chat.');
};
// What a new conversation would be like. Everything the page sent is checked here.
async function planned(state: AppState, input: JsonObject): Promise<Pick<Session, 'mode' | 'repo' | 'instructions'>> {
  if (input.mode !== 'chat' && input.mode !== 'code') throw fail('Choose Chat or Code mode.');
  if (input.mode === 'code') requireComputer(state);
  const repo = input.mode === 'code' ? await rootPath(input.repo) : '';
  const instructions = isText(input.instructions) ? input.instructions.trim() : '';
  if (instructions.length > 16000) throw fail('Conversation instructions must be at most 16,000 characters.');
  return { mode: input.mode, repo, instructions };
}
async function create(state: AppState, { body, send }: Call) {
  const { mode, repo, instructions } = await planned(state, await body());
  send(state.store.conversations.create(mode, repo, { instructions }), 201);
}

function open(state: AppState, { params: [id] }: Call): ConversationView {
  const { store, runs, processes } = state;
  const session = state.conversation(id);
  const compaction = store.messages.compaction(id);
  // The run snapshot is taken in the same step as the messages, so a client can continue from exactly this point.
  return {
    session,
    messages: store.messages.of(id),
    actions: store.actions.of(id).map(forPage),
    compaction,
    contextTokens: store.spending.lastInputTokens(id, compaction?.created || ''),
    cacheSaved: usageStats(store.spending.ledger(id), store.settings().priceOverrides).total.saved,
    run: runs.snapshot(id),
    lastRun: runs.recent.get(id) || null,
    processes: processes.list(id)
  };
}

async function readChange(input: JsonObject, session: Session) {
  const title = isText(input.title) ? input.title.trim().replace(/\s+/g, ' ') : '';
  if (input.title !== undefined && (!title || title.length > 120)) throw fail('Enter a title of 1 to 120 characters.');
  if (input.pinned !== undefined && typeof input.pinned !== 'boolean') throw fail('Invalid pin value.');
  const tags = input.tags === undefined ? null : cleanTags(input.tags, true);
  if (input.model !== undefined && input.model !== '' && !isModelName(input.model)) throw fail('Invalid model ID.');
  if (input.folders !== undefined && session.mode !== 'code') throw fail('Only Code conversations can use folders.');
  const folders = input.folders === undefined ? null : await cleanFolders(input.folders, session.repo);
  return { title, pinned: input.pinned, tags, model: input.model, folders };
}

// Everything is checked before anything is saved, so a rejected change never leaves the others half applied.
async function change(state: AppState, { params: [id], body }: Call) {
  const { store } = state;
  const session = state.conversation(id);
  const input = await body();
  if (input.model !== undefined || input.folders !== undefined) state.requireIdle(id);
  const { title, pinned, tags, model, folders } = await readChange(input, session);
  if (title) store.conversations.rename(id, title);
  if (pinned !== undefined) store.conversations.setPinned(id, pinned);
  if (tags) store.conversations.setTags(id, tags);
  if (model !== undefined) store.conversations.setModel(id, model);
  if (folders && JSON.stringify(folders) !== JSON.stringify(session.folders)) {
    store.conversations.setFolders(id, folders);
    // Recorded like an action, so the next message tells the model and the Activity tab shows it.
    const record = store.actions.add(id, 'folder', { source: 'user', folders });
    store.actions.setStatus(record.id, 'completed', new FolderSet(session.repo, folders).describe());
  }
  return store.conversations.get(id);
}

function remove(state: AppState, { params: [id] }: Call) {
  const { store, runs, processes } = state;
  state.conversation(id);
  if (runs.has(id)) throw fail('Stop this conversation before deleting it.', 409);
  processes.stopSession(id);
  store.conversations.remove(id);
  runs.recent.delete(id);
  return { ok: true };
}

async function fork(state: AppState, { params: [id], body, send }: Call) {
  const { store, runs } = state;
  state.conversation(id);
  if (runs.has(id)) throw fail('Wait for the current task to finish before forking.', 409);
  const input = await body();
  // A fork ends at one of the model's answers, so the copy never contains a tool call without its result.
  const target = store.messages.of(id).find(message => message.id === input.messageId);
  if (target?.role !== 'assistant' || target.content.some(block => block.type === 'tool_use')) {
    throw fail('Fork from one of the model’s answers.');
  }
  send(forkConversation(store, id, target.id), 201);
}

async function importConversation(state: AppState, { body, send }: Call) {
  const data = validateImport(await body(30e6));
  if (data.mode === 'code') requireComputer(state);
  const repo =
    data.mode === 'code'
      ? await rootPath(data.repo).catch(() => {
          throw fail(
            `The project folder "${data.repo}" does not exist on this computer. Create it, or change "repo" in the file, and import again.`
          );
        })
      : '';
  send(saveImport(state.store, { ...data, repo }), 201);
}

function exportConversation(state: AppState, { params: [id], url, response }: Call) {
  const { store } = state;
  const session = state.conversation(id);
  if (url.searchParams.get('format') === 'markdown') {
    sendFile(response, conversationMarkdown(session, store.messages.of(id)), 'text/markdown; charset=utf-8', {
      'content-disposition': `attachment; filename="conversation-${id}.md"`
    });
    return;
  }
  response.setHeader('Content-Disposition', `attachment; filename="conversation-${id}.json"`);
  return {
    session,
    context: store.conversations.context(id),
    compaction: store.messages.compaction(id),
    messages: store.messages.of(id),
    actions: store.actions.of(id),
    usage: store.spending.ledger(id)
  };
}

async function compact(state: AppState, { params: [id] }: Call) {
  const { store, connections, runs } = state;
  const session = state.conversation(id);
  state.requireIdle(id);
  const settings = store.settingsFor(session);
  // The summary is written by the summary model, so its key and its price are the ones that are needed.
  const model = summaryModel(settings);
  connections.require(model);
  if (!getPrice(model, settings.priceOverrides)) {
    throw fail(`No token prices are known for the summary model "${model}". Choose another summary model in Settings.`);
  }
  const run = runs.start(id, 'compact');
  try {
    const result = await compactSession({
      store,
      session,
      models: connections,
      signal: run.controller.signal,
      emit: state.emitFor(run),
      settings
    });
    return { ok: true, ...result, spent: state.settled(store.spending.total()) };
  } catch (error) {
    throw fail(errorMessage(error) || 'Summarizing failed.', errorCode(error) === 'NOTHING' ? 409 : 400);
  } finally {
    state.finish(run);
  }
}

// The cost of the next message, before it is sent. Token counting is free and nothing is recorded, so it also works for a conversation that
// does not exist yet. The page does not send images and PDFs for it, and says that they are not counted.
async function estimate(state: AppState, { params: [id], body }: Call) {
  const { store, connections } = state;
  const input = await body(5e6);
  const session = id ? state.conversation(id) : { ...(await planned(state, input)), id: '', model: '', folders: [] };
  const { model } = store.settingsFor(session);
  connections.require(model);
  const next = readMessage(store, session, { text: input.text, attachments: input.attachments }, connections.describe(model));
  const content = next.kind === 'new' ? next.message.content : [];
  return estimateTurn({ store, session, models: connections, content, serverTools: state.servers.offered() });
}

// Batch review: one request per file at a lower price. The reply is added to the conversation when the provider has finished it.
async function startBatch(state: AppState, { params: [id], body, send }: Call) {
  const { store, connections } = state;
  const session = state.conversation(id);
  connections.require(store.settingsFor(session).model);
  const input = await body();
  const review = {
    store,
    session,
    models: connections,
    instruction: input.instruction,
    scope: { mode: input.scope, filter: input.filter }
  };
  // A preview sends nothing: it only says how many files would go and what they would most likely cost.
  if (input.preview === true) return previewBatch(review);
  const { batch, skipped } = await submitBatch(review);
  send({ id: batch.id, files: batch.files.length, skipped }, 201);
}
async function listBatches(state: AppState, { params: [id] }: Call): Promise<{ finished: string[]; batches: BatchView[] }> {
  state.conversation(id);
  const finished = await state.pollBatches(15000);
  const batches = state.store.batches.list(id);
  return {
    finished: finished.filter(done => batches.some(batch => batch.id === done)),
    batches: batches.map(({ id: batchId, status, created, ended, note, files, instruction }) => ({
      id: batchId,
      status,
      created,
      ended,
      note,
      files: files.length,
      instruction
    }))
  };
}

function attachment({ store }: AppState, { params: [id, file], response }: Call) {
  const blob = store.attachments.get(file);
  if (blob?.session_id !== id) throw fail('Attachment not found.', 404);
  const data = Buffer.from(blob.data);
  // Attachments never change, so the browser may keep thumbnails instead of refetching them on every repaint.
  sendFile(response, data, blob.media_type, {
    'content-length': data.length,
    'cache-control': 'private, max-age=3600',
    'content-disposition': `${blob.media_type === 'application/pdf' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(blob.name)}`
  });
}

// Written by a provider, so it gets no more rights than a page from the internet: no scripts, no requests, no access to the app.
const noticePolicy =
  "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'";
function searchNotice({ store }: AppState, { params: [id, messageId], response }: Call) {
  const content = store.messages.of(id).find(message => message.id === messageId)?.content ?? [];
  const html = providers.map(provider => provider.searchNotice?.(content) ?? '').join('');
  if (!html) throw fail('This answer has no search suggestions.', 404);
  sendFile(response, `<!doctype html><meta charset="utf-8"><base target="_blank">${html}`, 'text/html; charset=utf-8', {
    'content-security-policy': noticePolicy
  });
}

export const conversationRoutes = (state: AppState): Route[] => [
  route('POST', '/api/sessions', call => create(state, call)),
  route('POST', '/api/import', call => importConversation(state, call)),
  route('GET', '/api/search', ({ url }) => {
    const query = (url.searchParams.get('q') || '').trim();
    if (query.length < 2 || query.length > 200) throw fail('Search for 2 to 200 characters.');
    return searchConversations(state.store, query);
  }),
  route('GET', '/api/sessions/:id', call => open(state, call)),
  route('PATCH', '/api/sessions/:id', call => change(state, call)),
  route('DELETE', '/api/sessions/:id', call => remove(state, call)),
  route('POST', '/api/sessions/:id/fork', call => fork(state, call)),
  route('GET', '/api/sessions/:id/comparison', ({ params: [id] }) => {
    state.conversation(id);
    return state.compare(state.store.spending.ledger(id));
  }),
  route('GET', '/api/sessions/:id/export', call => exportConversation(state, call)),
  route('POST', '/api/sessions/:id/compact', call => compact(state, call)),
  route('POST', '/api/sessions/:id/estimate', call => estimate(state, call)),
  route('POST', '/api/estimate', call => estimate(state, call)),
  route('POST', '/api/sessions/:id/batch', call => startBatch(state, call)),
  route('GET', '/api/sessions/:id/batches', call => listBatches(state, call)),
  route('GET', '/api/sessions/:id/attachments/:id', call => attachment(state, call)),
  route('GET', '/api/sessions/:id/search-notice/:id', call => searchNotice(state, call)),
  route('DELETE', '/api/sessions/:id/attachments', async ({ params: [id] }) => {
    state.conversation(id);
    state.requireIdle(id);
    const removed = state.store.attachments.removeFrom(id);
    state.store.shrinkDatabase();
    return { removed, ...(await state.storage()) };
  })
];
