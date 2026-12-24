// Settings, the connections to the providers, spending, and storage.
import { recent } from '../../costs/comparison.ts';
import { usageCsv, usageStats } from '../../costs/stats.ts';
import { defaults } from '../../data/default-settings.ts';
import { commandReviewReason, removeRule } from '../../project/approval.ts';
import { isText, isTextList } from '../../values.ts';
import { fail, route, sendFile, type Call, type Route } from '../http.ts';
import { validateSettings } from '../settings.ts';
import type { AppState } from '../state.ts';

// Every request reads these choices once, when it starts, so they can change while other conversations run.
// Limits, prices, and timeouts cannot: a request that is already running would not see them.
const safeWhileRunning = new Set([
  'sessionId',
  'thinkingLevel',
  'webAccess',
  'autoApprove',
  'templates',
  'model',
  'systemPrompt',
  'openAtStart'
]);

async function saveSettings(state: AppState, { body }: Call) {
  const { store, connections } = state;
  const input = await body();
  if (Object.keys(input).some(name => !safeWhileRunning.has(name))) state.requireNoRuns();
  const target = isText(input.sessionId) ? input.sessionId : null;
  if (target && input.thinkingLevel !== undefined) state.requireIdle(target);
  const before = store.settings();
  const saved = store.saveSettings(
    validateSettings(input, before, model => connections.describe(model), target ? store.conversations.get(target)?.model : '')
  );
  if (saved.localRoom !== before.localRoom) {
    connections.usePrograms(saved);
    await connections.loadPrograms();
  }
  return saved;
}

async function connect(state: AppState, { body }: Call) {
  const { store, connections } = state;
  state.requireNoRuns();
  const input = await body();
  const { use, port } = await connections.check(input);
  state.requireNoRuns();
  const models = use();
  const settings = store.settings();
  const { model } = settings;
  // Whoever never chose a model gets one that works now. A choice stays, also while its provider is not connected.
  const usable = model !== defaults.model || connections.connected(model) ? model : connections.startingModel(input.provider) || model;
  store.saveSettings({
    ...validateSettings({ model: usable }, settings, model => connections.describe(model)),
    localPorts: { ...settings.localPorts, ...port }
  });
  // The key works either way, so a computer that could not save it is a part of the answer and not an error.
  return { models, saved: typeof input.remember === 'boolean' ? await connections.remember(input.provider, input.remember) : null };
}
async function remember({ connections }: AppState, { body }: Call) {
  const { provider, remember: wanted } = await body();
  if (typeof wanted !== 'boolean') throw fail('Choose whether to remember the key.');
  return { saved: await connections.remember(provider, wanted) };
}
async function disconnect(state: AppState, { body }: Call) {
  const { provider } = await body();
  state.requireNoRuns();
  state.connections.disconnect(provider);
  const settings = state.store.settings();
  if (isText(provider) && Object.hasOwn(settings.localPorts, provider)) {
    const { [provider]: _port, ...localPorts } = settings.localPorts;
    state.store.saveSettings({ ...settings, localPorts });
  }
  return { saved: await state.connections.remember(provider, false) };
}

// The project check: a command that ran in a project becomes the check run after the model's changes there.
async function setCheck({ store }: AppState, { body }: Call) {
  const input = await body();
  const settings = store.settings();
  if (input.remove !== undefined) {
    if (!isText(input.remove)) throw fail('Invalid project.');
    const { [input.remove]: removed, ...rest } = settings.checkCommands || {};
    return store.saveSettings({ ...settings, checkCommands: rest }).checkCommands;
  }
  const action = isText(input.actionId) ? store.actions.get(input.actionId) : null;
  if (action?.kind !== 'command' || action.payload.background || !['completed', 'failed'].includes(action.status)) {
    throw fail('Choose a command that has finished.');
  }
  const owner = store.conversations.get(action.session_id);
  const { executable, args, repo } = action.payload;
  if (owner?.mode !== 'code' || repo !== owner.repo) throw fail('Only a command that ran in the project folder itself can be its check.');
  // Words such as push or install, inline code, and paths outside the project never run without a person reading them.
  const reason = commandReviewReason({ ...action.payload, executable: executable === 'npx' ? 'npm' : executable });
  if (reason) throw fail(`This command cannot run automatically: ${reason}`);
  return store.saveSettings({ ...settings, checkCommands: { ...settings.checkCommands, [owner.repo]: { executable, args: [...args] } } })
    .checkCommands;
}

async function forgetCommand({ store }: AppState, { body }: Call) {
  const { repo, executable, args } = await body();
  const settings = store.settings();
  if (!isText(repo) || !isText(executable) || !isTextList(args)) throw fail('Invalid command rule.');
  return store.saveSettings({ ...settings, commandRules: removeRule(settings.commandRules, repo, { executable, args }) }).commandRules;
}

async function correctCost({ store, runs }: AppState, { params: [id], body }: Call) {
  const { cost } = await body();
  // A request that is still running settles itself. Only finished ones can be corrected by hand.
  if (runs.isReserved(id)) throw fail('This request is still running.', 409);
  if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0 || cost > 10000) throw fail('Enter a valid verified cost in USD.');
  store.spending.reconcile(id, cost);
  return { ok: true };
}

export const settingsRoutes = (state: AppState): Route[] => [
  route('GET', '/api/state', () => state.summary()),
  route('POST', '/api/settings', call => saveSettings(state, call)),
  route('POST', '/api/connection', call => connect(state, call)),
  route('POST', '/api/connection/remember', call => remember(state, call)),
  route('POST', '/api/disconnect', call => disconnect(state, call)),
  route('POST', '/api/checks', call => setCheck(state, call)),
  route('POST', '/api/rules/remove', call => forgetCommand(state, call)),
  route('GET', '/api/usage', () => state.store.spending.ledger()),
  route('GET', '/api/usage/comparison', () => state.compare(recent(state.store.spending.rows()))),
  route('GET', '/api/usage/stats', () => usageStats(state.store.spending.rows(), state.store.settings().priceOverrides)),
  // The byte-order mark lets spreadsheet programs read non-ASCII conversation titles correctly.
  route('GET', '/api/usage/export.csv', ({ response }) =>
    sendFile(response, `${String.fromCodePoint(0xfeff)}${usageCsv(state.store.spending.rowsWithTitle())}`, 'text/csv; charset=utf-8', {
      'content-disposition': 'attachment; filename="usage.csv"'
    })
  ),
  route('POST', '/api/usage/:id', call => correctCost(state, call)),
  route('GET', '/api/storage', () => state.storage()),
  route('POST', '/api/storage/shrink', () => {
    state.requireNoRuns();
    state.store.shrinkDatabase();
    return state.storage();
  })
];
