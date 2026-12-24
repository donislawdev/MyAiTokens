// Everything the routes share: the database, the connection, the running tasks, and the rules about what may change while they run.
import { stat } from 'node:fs/promises';
import manifest from '../../package.json' with { type: 'json' };
import { appName } from '../../public/core/brand.ts';
import type { TakeScreenshot } from '../agent/turn-context.ts';
import { pollAll } from '../conversation/batch.ts';
import { Runs, type Run } from '../conversation/runs.ts';
import { startOfMonth, startOfToday } from '../costs/budget.ts';
import { compareModels } from '../costs/comparison.ts';
import { bundledPrices } from '../costs/pricing.ts';
import { McpServers } from '../mcp/servers.ts';
import { Processes } from '../project/processes.ts';
import type { AppSummary, Comparison, Money, StorageView } from '../page-data.ts';
import { SAFETY_PROMPT } from '../safety.ts';
import { Store } from '../data/store.ts';
import type { Action, Device, Emit, ModelInfo, Session, UsageRow } from '../types.ts';
import { Approvals, forPage } from './approvals.ts';
import type { Connections } from './connection.ts';
import { fail } from './http.ts';
import { LocalSession } from './local-session.ts';
import { ServerSecrets } from './server-secrets.ts';

interface Options {
  dataDir: string;
  connections: Connections;
  screenshot: TakeScreenshot;
  device: Device;
}
export class AppState {
  readonly device: Device;
  readonly store: Store;
  readonly connections: Connections;
  readonly screenshot: TakeScreenshot;
  readonly approvals: Approvals;
  readonly session = new LocalSession();
  // Conversations can run at the same time, each as a background run that does not depend on any browser connection.
  readonly runs = new Runs();
  // Background processes (dev servers, watchers) that the model started. They outlive the turn, never the app.
  readonly processes = new Processes();
  // The MCP servers of the user. Their programs run until the app ends, for all conversations.
  readonly servers: McpServers;
  readonly secrets: ServerSecrets;
  constructor({ dataDir, connections, screenshot, device }: Options) {
    this.device = device;
    this.connections = connections;
    this.screenshot = screenshot;
    this.store = new Store(dataDir);
    this.secrets = new ServerSecrets(connections.saved);
    this.servers = new McpServers({
      storage: this.store.servers,
      secrets: this.secrets,
      about: { name: appName, version: manifest.version }
    });
    this.approvals = new Approvals(this.store, (server, tool) => this.servers.choose(server, [tool], { always: true }));
    connections.usePrograms(this.store.settings());
    // A new installation starts with a model that the key in .env can be used for.
    const model = this.store.hasSettings ? '' : connections.startingModel();
    if (model && !connections.connected(this.store.settings().model)) this.store.saveSettings({ ...this.store.settings(), model });
  }

  // Reserved money of requests in flight counts for the spending guard but is not spent yet. The screen shows what is settled.
  settled(total: number) {
    return Math.max(0, total - this.runs.reservedTotal());
  }
  money(): Money {
    const { store } = this;
    return {
      spent: this.settled(store.spending.total()),
      inFlight: this.runs.reservedTotal(),
      spentToday: this.settled(store.spending.since(startOfToday())),
      spentMonth: this.settled(store.spending.since(startOfMonth()))
    };
  }
  emitFor(run: Run): Emit {
    return (type, data) => {
      this.runs.emit(
        run,
        type,
        type === 'usage' || type === 'estimate'
          ? { ...data, ...this.money() }
          : type === 'action'
            ? (forPage(data as Action) as typeof data)
            : data
      );
    };
  }
  finish(run: Run) {
    this.runs.finish(run, () => ({ ...this.money() }));
  }

  // Changes that affect every conversation wait until nothing is running. A change to one conversation only waits for that one.
  requireNoRuns() {
    if (this.runs.size) throw fail('Stop the running tasks before making this change.', 409);
  }
  requireIdle(id: string) {
    if (this.runs.has(id)) throw fail('This conversation is busy. Wait for it to finish or press Stop.', 409);
  }
  conversation(id: string): Session {
    const session = this.store.conversations.get(id);
    if (!session) throw fail('Conversation not found.', 404);
    return session;
  }

  async storage(): Promise<StorageView> {
    const { file } = this.store;
    const size = (name: string) =>
      stat(name).then(
        info => info.size,
        () => 0
      );
    const sizes = await Promise.all([file, `${file}-wal`, `${file}-shm`].map(size));
    return { file, databaseBytes: sizes.reduce((sum, bytes) => sum + bytes, 0), ...this.store.attachments.sizes() };
  }
  // Batches that the provider has finished are read and added to their conversation. This also runs after a restart of the app.
  // Who asks while a check is running gets the result of that one.
  pollBatches(minimumMs = 0): Promise<string[]> {
    const { store, connections, runs } = this;
    this.polling ??= pollAll({ store, models: connections, busy: id => runs.has(id), minimumMs }).finally(() => {
      this.polling = null;
    });
    return this.polling;
  }
  private polling: Promise<string[]> | null = null;

  // Every model the app can say something about: the ones a key can use, the ones it brings along, and the chosen one.
  knownModels(): ModelInfo[] {
    const { store, connections } = this;
    return [...new Set([...connections.models.map(model => model.id), ...Object.keys(bundledPrices()), store.settings().model])].map(id =>
      connections.describe(id)
    );
  }
  compare(rows: UsageRow[]): Comparison {
    return compareModels(rows, this.knownModels(), this.store.settings().priceOverrides);
  }

  // What the page needs to draw itself.
  summary(): AppSummary {
    const { store, connections, runs, session } = this;
    const settings = store.settings();
    const prices = bundledPrices();
    return {
      version: manifest.version,
      device: this.device,
      previewToken: session.previewToken,
      settings,
      sessions: store.conversations.list(),
      ...this.money(),
      configured: connections.configured,
      providers: connections.summary(),
      savedKeys: connections.saved.summary(),
      models: connections.models,
      catalogue: this.knownModels(),
      smallModels: connections.smallModels(),
      prices,
      activeSessions: runs.brief(),
      serverTools: this.servers.toolsOn(),
      safetyPrompt: SAFETY_PROMPT
    };
  }
}
