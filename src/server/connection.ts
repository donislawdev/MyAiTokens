// The connections to the providers: their keys and the models they offer. A key typed into Settings lives here,
// in memory, and in the safe of the system if the user wants to have it again after the next start.
import type {
  BatchClient,
  BatchRequest,
  ModelAccess,
  ModelRequest,
  ProviderClient,
  ProviderDefinition,
  StreamHandlers,
  TokenCount
} from '../providers/contract.ts';
import { describeModel, findProvider, modelName, providerOf, providers, smallModel } from '../providers/registry.ts';
import type { ProviderSummary } from '../page-data.ts';
import type { Auth, ModelInfo } from '../types.ts';
import { isText, type JsonObject } from '../values.ts';
import { fail } from './http.ts';
import { SavedKeys } from './saved-keys.ts';

interface Link {
  provider: ProviderDefinition;
  client: ProviderClient;
  auth: Auth;
  source: ProviderSummary['keySource'];
  inEnvironment: boolean;
  models: ModelInfo[];
}

export class Connections implements ModelAccess {
  private readonly links: Link[];
  readonly saved: SavedKeys;
  // `clients` replaces the part that talks to an API. The tests and the demo use it.
  constructor(environment: Record<string, string | undefined>, clients: Record<string, ProviderClient> = {}, saved = new SavedKeys(null)) {
    this.saved = saved;
    this.links = providers.map(provider => {
      const { key, workspace } = provider.environment;
      const auth = { key: environment[key] ?? '', workspace: (workspace && environment[workspace]) || '' };
      return {
        provider,
        client: clients[provider.id] ?? provider.connect(),
        auth,
        source: auth.key ? 'environment' : null,
        inEnvironment: !!auth.key,
        models: []
      };
    });
  }

  // --- For the server and the page ---
  get configured() {
    return this.links.some(link => link.auth.key);
  }
  // All models that can be used with the keys entered so far.
  get models(): ModelInfo[] {
    return this.links.flatMap(link => link.models);
  }
  summary(): ProviderSummary[] {
    return this.links.map(
      ({
        provider: { id, assistant, company, keyPage, pricingPage, checked, environment, batchRate, dataUse, searchNotice },
        auth,
        source,
        inEnvironment
      }) => ({
        id,
        assistant,
        company,
        keyPage,
        pricingPage,
        checked,
        batchRate,
        dataUse,
        searchNotice: !!searchNotice,
        configured: !!auth.key,
        keySource: source,
        inEnvironment,
        hasWorkspace: !!environment.workspace,
        workspaceId: auth.workspace
      })
    );
  }
  // The model that each connected provider uses for simple work, unless the user chose one.
  smallModels(): Record<string, string> {
    return Object.fromEntries(
      this.links.filter(({ auth }) => auth.key).map(({ provider, models }) => [provider.id, smallModel(provider, models)])
    );
  }
  // Takes the saved keys, for the providers that have none yet.
  async openSaved(): Promise<void> {
    await this.saved.open();
    for (const link of this.links) {
      const auth = link.auth.key ? null : this.saved.of(link.provider.id);
      if (auth) Object.assign(link, { auth, source: 'safe' });
    }
  }
  // Saves the key that is used now, or removes the saved one and goes on using it until the app is closed. Resolves to false when that did
  // not work.
  async remember(provider: unknown, wanted: boolean): Promise<boolean> {
    const link = this.find(provider);
    const {
      auth,
      provider: { id, company }
    } = link;
    if (wanted && !auth.key) throw fail(`Connect your ${company} API key first.`);
    if (wanted && link.inEnvironment) {
      throw fail(`The key of ${company} is in the .env file or the environment, and the app starts with that one.`);
    }
    const done = await this.saved.keep(id, wanted ? auth : null);
    if (done && link.auth === auth && auth.key && link.source !== 'environment') link.source = wanted ? 'safe' : 'memory';
    return done;
  }
  // Keys from the environment and saved ones never go through the Connect button, so the models (and their limits) load here. One provider that
  // does not answer does not keep the others waiting. The error says which one it was.
  async load(): Promise<void> {
    const connected = this.links.filter(link => link.auth.key);
    const results = await Promise.allSettled(
      connected.map(async link => {
        link.models = await this.listModels(link, link.auth);
      })
    );
    const failed = results.flatMap(result => (result.status === 'rejected' ? [result.reason] : []));
    if (failed.length) throw failed[0];
  }
  // Tries a key by asking for the models. Nothing changes until `use` is called, so a wrong key does not replace a working one.
  async check(input: JsonObject): Promise<{ use: () => ModelInfo[] }> {
    const link = this.find(input.provider);
    const { company } = link.provider;
    const key = input.key || link.auth.key;
    const workspace = input.workspaceId ?? link.auth.workspace;
    if (!isText(key) || key.length < 10 || key.length > 500 || /\s/.test(key)) throw fail(`Enter a valid ${company} API key.`);
    if (!isText(workspace) || workspace.length > 200 || /[\r\n]/.test(workspace)) throw fail('Invalid workspace ID.');
    const auth = { key, workspace };
    const models = await this.listModels(link, auth);
    return {
      use: () => {
        // A saved key with another workspace is not the saved one any more, until `remember` saves it.
        if (input.key || (link.source === 'safe' && workspace !== link.auth.workspace)) link.source = 'memory';
        link.auth = auth;
        link.models = models;
        return models;
      }
    };
  }
  disconnect(provider?: unknown) {
    Object.assign(this.find(provider), { auth: { key: '', workspace: '' }, source: null, models: [] });
  }

  // The model to start with at a provider whose key is there (the first one, unless one is named). Empty when there is no key at all.
  startingModel(id?: unknown): string {
    const link = id === undefined ? this.links.find(({ auth }) => auth.key) : this.find(id);
    if (!link?.auth.key) return '';
    const { provider, models } = link;
    const best = [provider.defaultModel, ...provider.modelIds].map(name => modelName(provider, name));
    return best.find(name => models.some(model => model.id === name)) ?? models[0]?.id ?? best[0];
  }

  // --- For conversations ---
  require(model: string) {
    this.ready(model);
  }
  connected(model: string) {
    return !!this.linkOf(model)?.auth.key;
  }
  describe(model: string): ModelInfo {
    return this.siblings(model).find(item => item.id === model) ?? describeModel(model);
  }
  siblings(model: string): ModelInfo[] {
    return this.linkOf(model)?.models ?? [];
  }

  async count(request: ModelRequest, signal?: AbortSignal): Promise<TokenCount> {
    const { client, auth, id } = this.ready(request.model);
    const counted = await client.count({ ...request, model: id }, { ...auth, signal });
    if (!Number.isFinite(counted.tokens) || counted.tokens < 0) throw new Error('The API returned an invalid token estimate.');
    return counted;
  }
  message(request: ModelRequest, handlers: StreamHandlers, signal?: AbortSignal) {
    const { client, auth, id } = this.ready(request.model);
    return client.message({ ...request, model: id }, { ...auth, signal }, handlers);
  }
  createBatch(model: string, requests: BatchRequest[]) {
    const { batches, auth } = this.batches(model);
    return batches.create(
      requests.map(item => ({ ...item, request: { ...item.request, model: providerOf(item.request.model).id } })),
      auth
    );
  }
  batchState(model: string, id: string) {
    const { batches, auth } = this.batches(model);
    return batches.status(id, auth);
  }
  batchResults(model: string, id: string) {
    const { batches, auth } = this.batches(model);
    return batches.results(id, auth);
  }

  private batches(model: string): { batches: BatchClient; auth: Auth } {
    const {
      client: { batches },
      auth,
      provider
    } = this.ready(model);
    if (!batches) throw fail(`${provider.company} has no batch processing.`);
    return { batches, auth };
  }
  private async listModels({ provider, client }: Link, auth: Auth): Promise<ModelInfo[]> {
    return (await client.models(auth)).map(model => ({ ...model, id: modelName(provider, model.id) }));
  }
  private linkOf(model: string) {
    const found = findProvider(model);
    return found ? this.links.find(link => link.provider === found.provider) : undefined;
  }
  // The page may leave the provider out as long as it knows only one.
  private find(id: unknown): Link {
    const link = id === undefined ? this.links[0] : this.links.find(item => item.provider.id === id);
    if (!link) throw fail('Unknown provider.');
    return link;
  }
  private ready(model: string): Link & { id: string } {
    const { id } = providerOf(model);
    const link = this.linkOf(model);
    if (!link?.auth.key) throw fail(`Connect your ${providerOf(model).provider.company} API key in Settings first.`);
    return { ...link, id };
  }
}
