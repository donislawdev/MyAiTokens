// The connections to the providers: their keys and the models they offer. A key typed into Settings lives only here, in memory.
import type { BatchClient, BatchRequest, ModelAccess, ModelRequest, ProviderClient, ProviderDefinition, StreamHandlers, TokenCount } from '../providers/contract.ts';
import { describeModel, findProvider, modelName, providerOf, providers, smallModel } from '../providers/registry.ts';
import type { ProviderSummary } from '../page-data.ts';
import type { Auth, ModelInfo } from '../types.ts';
import { isText, type JsonObject } from '../values.ts';
import { fail } from './http.ts';

interface Link { provider: ProviderDefinition; client: ProviderClient; auth: Auth; source: 'environment' | 'memory' | null; models: ModelInfo[] }

export class Connections implements ModelAccess {
  private links: Link[];
  // `clients` replaces the part that talks to an API; the tests and the demo use it.
  constructor(environment: Record<string, string | undefined>, clients: Record<string, ProviderClient> = {}) {
    this.links = providers.map(provider => {
      const { key, workspace } = provider.environment, auth = { key: environment[key] ?? '', workspace: workspace && environment[workspace] || '' };
      return { provider, client: clients[provider.id] ?? provider.connect(), auth, source: auth.key ? 'environment' : null, models: [] };
    });
  }

  // --- For the server and the page ---
  get configured() { return this.links.some(link => link.auth.key); }
  // All models that can be used with the keys entered so far.
  get models(): ModelInfo[] { return this.links.flatMap(link => link.models); }
  summary(): ProviderSummary[] {
    return this.links.map(({ provider: { id, assistant, company, keyPage, pricingPage, checked, environment, batchRate, dataUse, searchNotice }, auth, source }) =>
      ({ id, assistant, company, keyPage, pricingPage, checked, batchRate, dataUse, searchNotice: !!searchNotice, configured: !!auth.key, keySource: source, hasWorkspace: !!environment.workspace, workspaceId: auth.workspace }));
  }
  // The model that each connected provider uses for simple work, unless the user chose one.
  smallModels(): Record<string, string> {
    return Object.fromEntries(this.links.filter(({ auth }) => auth.key).map(({ provider, models }) => [provider.id, smallModel(provider, models)]));
  }
  // Keys from the environment never go through the Connect button, so the models (and their limits) load here. One provider that
  // does not answer does not keep the others waiting; the error says which one it was.
  async load(): Promise<void> {
    const connected = this.links.filter(link => link.auth.key);
    const results = await Promise.allSettled(connected.map(async link => { link.models = await this.listModels(link, link.auth); }));
    const failed = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (failed.length) throw failed[0];
  }
  // Tries a key by asking for the models. Nothing changes until `use` is called, so a wrong key does not replace a working one.
  async check(input: JsonObject): Promise<{ use: () => ModelInfo[] }> {
    const link = this.find(input.provider), { company } = link.provider;
    const key = input.key || link.auth.key, workspace = input.workspaceId ?? link.auth.workspace;
    if (!isText(key) || key.length < 10 || key.length > 500 || /\s/.test(key)) throw fail(`Enter a valid ${company} API key.`);
    if (!isText(workspace) || workspace.length > 200 || /[\r\n]/.test(workspace)) throw fail('Invalid workspace ID.');
    const auth = { key, workspace }, models = await this.listModels(link, auth);
    return { use: () => {
      if (input.key) link.source = 'memory';
      link.auth = auth;
      return link.models = models;
    } };
  }
  disconnect(provider?: unknown) { Object.assign(this.find(provider), { auth: { key: '', workspace: '' }, source: null, models: [] }); }

  // The model to start with at a provider whose key is there (the first one, unless one is named). Empty when there is no key at all.
  startingModel(id?: unknown): string {
    const link = id === undefined ? this.links.find(({ auth }) => auth.key) : this.find(id);
    if (!link?.auth.key) return '';
    const { provider, models } = link, best = [provider.defaultModel, ...provider.modelIds].map(name => modelName(provider, name));
    return best.find(name => models.some(model => model.id === name)) ?? models[0]?.id ?? best[0];
  }

  // --- For conversations ---
  require(model: string) { this.ready(model); }
  connected(model: string) { return !!this.linkOf(model)?.auth.key; }
  describe(model: string): ModelInfo { return this.siblings(model).find(item => item.id === model) ?? describeModel(model); }
  siblings(model: string): ModelInfo[] { return this.linkOf(model)?.models ?? []; }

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
    return batches.create(requests.map(item => ({ ...item, request: { ...item.request, model: providerOf(item.request.model).id } })), auth);
  }
  batchState(model: string, id: string) { const { batches, auth } = this.batches(model); return batches.status(id, auth); }
  batchResults(model: string, id: string) { const { batches, auth } = this.batches(model); return batches.results(id, auth); }

  private batches(model: string): { batches: BatchClient; auth: Auth } {
    const { client: { batches }, auth, provider } = this.ready(model);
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
    const { id } = providerOf(model), link = this.linkOf(model);
    if (!link?.auth.key) throw fail(`Connect your ${providerOf(model).provider.company} API key in Settings first.`);
    return { ...link, id };
  }
}
