// Everything the routes share: the database, the connection, the running tasks, and the rules about what may change while they run.
import { stat } from 'node:fs/promises';
import manifest from '../../package.json' with { type: 'json' };
import type { TakeScreenshot } from '../agent/turn-context.ts';
import { pollAll } from '../conversation/batch.ts';
import { Runs, type Run } from '../conversation/runs.ts';
import { startOfToday } from '../costs/budget.ts';
import { bundledPrices } from '../costs/pricing.ts';
import { Processes } from '../project/processes.ts';
import type { AppSummary, Money, StorageView } from '../page-data.ts';
import { SAFETY_PROMPT } from '../safety.ts';
import { Store } from '../data/store.ts';
import type { Action, Emit, Session } from '../types.ts';
import { Approvals, forPage } from './approvals.ts';
import type { Connections } from './connection.ts';
import { fail } from './http.ts';
import { LocalSession } from './local-session.ts';

export class AppState {
  readonly store: Store;
  readonly connections: Connections;
  readonly screenshot: TakeScreenshot;
  readonly approvals: Approvals;
  readonly session = new LocalSession();
  // Conversations can run at the same time, each as a background run that does not depend on any browser connection.
  readonly runs = new Runs();
  // Background processes (dev servers, watchers) that the model started. They outlive the turn, never the app.
  readonly processes = new Processes();
  constructor({ dataDir, connections, screenshot }: { dataDir: string; connections: Connections; screenshot: TakeScreenshot }) {
    this.connections = connections; this.screenshot = screenshot;
    this.store = new Store(dataDir);
    this.approvals = new Approvals(this.store);
    // A new installation starts with a model that the key in .env can be used for.
    const model = this.store.hasSettings ? '' : connections.startingModel();
    if (model && !connections.connected(this.store.settings().model)) this.store.saveSettings({ ...this.store.settings(), model });
  }

  // Reserved money of requests in flight counts for the spending guard but is not spent yet; the screen shows what is settled.
  settled(total: number) { return Math.max(0, total - this.runs.reservedTotal()); }
  money(): Money { return { spent: this.settled(this.store.spent()), inFlight: this.runs.reservedTotal() }; }
  emitFor(run: Run): Emit {
    return (type, data) => { this.runs.emit(run, type, type === 'usage' || type === 'estimate' ? { ...data, ...this.money() } : type === 'action' ? forPage(data as Action) as typeof data : data); };
  }
  finish(run: Run) { this.runs.finish(run, () => ({ ...this.money() })); }

  // Changes that affect every conversation wait until nothing is running; a change to one conversation only waits for that one.
  requireNoRuns() { if (this.runs.size) throw fail('Stop the running tasks before making this change.', 409); }
  requireIdle(id: string) { if (this.runs.has(id)) throw fail('This conversation is busy. Wait for it to finish or press Stop.', 409); }
  conversation(id: string): Session {
    const session = this.store.session(id);
    if (!session) throw fail('Conversation not found.', 404);
    return session;
  }

  async storage(): Promise<StorageView> {
    const { file } = this.store, size = (name: string) => stat(name).then(info => info.size, () => 0);
    const sizes = await Promise.all([file, `${file}-wal`, `${file}-shm`].map(size));
    return { file, databaseBytes: sizes.reduce((sum, bytes) => sum + bytes, 0), ...this.store.storageStats() };
  }
  // Batches that the provider has finished are read and added to their conversation. This also runs after a restart of the app.
  async pollBatches(minimumMs = 0): Promise<string[]> {
    const { store, connections, runs } = this;
    return pollAll({ store, models: connections, busy: id => runs.has(id), minimumMs });
  }

  // What the page needs to draw itself.
  summary(): AppSummary {
    const { store, connections, runs, session } = this, settings = store.settings(), prices = bundledPrices();
    const known = new Set([...connections.models.map(model => model.id), ...Object.keys(prices), settings.model]);
    return {
      version: manifest.version, previewToken: session.previewToken, settings, sessions: store.sessions(), ...this.money(), spentToday: this.settled(store.spentSince(startOfToday())),
      configured: connections.configured, providers: connections.summary(), models: connections.models, catalogue: [...known].map(id => connections.describe(id)),
      smallModels: connections.smallModels(), prices, activeSessions: runs.brief(), safetyPrompt: SAFETY_PROMPT
    };
  }
}
