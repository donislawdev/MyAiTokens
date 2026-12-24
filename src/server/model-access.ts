// How a conversation reaches a model: finds whose it is, and asks that provider. What is needed for that (a key, or the port of a program on
// this computer) stays in here.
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
import { describeModel, findProvider, modelName, providerOf } from '../providers/registry.ts';
import type { ProviderSummary } from '../page-data.ts';
import type { Auth, ModelInfo } from '../types.ts';
import { fail } from './http.ts';

export interface Link {
  provider: ProviderDefinition;
  client: ProviderClient;
  auth: Auth;
  source: 'environment' | 'safe' | 'memory' | null;
  inEnvironment: boolean;
  models: ModelInfo[];
  // Whether a program on this computer answered when it was asked last.
  answers: boolean;
}
// Whether the user connected this provider: with a key, or by choosing the program on this computer.
export const isConnected = ({ auth }: Pick<Link, 'auth'>) => !!(auth.key || auth.local);
const notConnected = ({ provider: { local, company } }: Pick<Link, 'provider'>) =>
  fail(local ? `Connect ${company} in Settings first.` : `Connect your ${company} API key in Settings first.`);

export class Access implements ModelAccess {
  protected readonly links: Link[];
  constructor(links: Link[]) {
    this.links = links;
  }

  require(model: string) {
    this.ready(model);
  }
  connected(model: string) {
    const link = this.linkOf(model);
    return !!link && isConnected(link);
  }
  describe(model: string): ModelInfo {
    return this.siblings(model).find(item => item.id === model) ?? describeModel(model);
  }
  siblings(model: string): ModelInfo[] {
    return this.linkOf(model)?.models ?? [];
  }
  // A program on this computer can be closed, started, or given other models at any time, so it is asked again before a message. The others
  // were asked when their key was connected.
  async prepare(model: string): Promise<void> {
    const link = this.linkOf(model);
    if (!link?.auth.local) return;
    await this.loadModels(link);
    if (!link.models.some(({ id }) => id === model)) {
      throw fail(`${link.provider.company} has no model called ${providerOf(model).id} that this app can use. Choose another model.`);
    }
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
  batchState(model: string, id: string, size: number) {
    const { batches, auth } = this.batches(model);
    return batches.status(id, auth, size);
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
  protected async loadModels(link: Link): Promise<void> {
    link.answers = false;
    link.models = await this.listModels(link, link.auth);
    link.answers = true;
  }
  protected async listModels({ provider, client }: Link, auth: Auth): Promise<ModelInfo[]> {
    return (await client.models(auth)).map(model => ({ ...model, id: modelName(provider, model.id) }));
  }
  private linkOf(model: string) {
    const found = findProvider(model);
    return found ? this.links.find(link => link.provider === found.provider) : undefined;
  }
  private ready(model: string): Link & { id: string } {
    const { id, provider } = providerOf(model);
    const link = this.linkOf(model);
    if (!link || !isConnected(link)) throw notConnected({ provider });
    return { ...link, id };
  }
}

export function summaryOf(link: Link): ProviderSummary {
  const { provider, auth, source, inEnvironment, answers } = link;
  const { id, assistant, company, checked, batch, searchNotice, noWebSearch, showsAllReasoning } = provider;
  const shared = {
    id,
    assistant,
    company,
    checked,
    batchRate: batch?.rate,
    searchNotice: !!searchNotice,
    noWebSearch: !!noWebSearch,
    showsAllReasoning: !!showsAllReasoning,
    configured: isConnected(link)
  };
  if (provider.local) return { ...shared, local: { ...provider.local, port: auth.local?.port ?? provider.local.port, answers } };
  const { keyPage, pricingPage, dataUse, environment } = provider;
  return {
    ...shared,
    keyPage,
    pricingPage,
    dataUse,
    keySource: source,
    inEnvironment,
    hasWorkspace: !!environment.workspace,
    workspaceId: auth.workspace
  };
}
