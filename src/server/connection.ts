// The connections to the providers: their keys and the models they offer. A key typed into Settings lives here,
// in memory, and in the safe of the system if the user wants to have it again after the next start.
import type { OnlineProvider, ProviderClient, ProviderDefinition } from '../providers/contract.ts';
import { modelName, providers, smallModel } from '../providers/registry.ts';
import type { ProviderSummary } from '../page-data.ts';
import type { Auth, ModelInfo, Settings } from '../types.ts';
import { isInteger, isObject, isText, type JsonObject } from '../values.ts';
import { fail } from './http.ts';
import { Access, isConnected, summaryOf, type Link } from './model-access.ts';
import { SavedKeys } from './saved-keys.ts';

const noAuth: Auth = { key: '', workspace: '' };
interface Options {
  // Replaces the part that talks to an API, by the id of the provider. The tests and the demo use it.
  clients?: Record<string, ProviderClient>;
  saved?: SavedKeys;
  // The providers that can be used here.
  offered?: readonly ProviderDefinition[];
}

export class Connections extends Access {
  readonly saved: SavedKeys;
  private room = 0;
  constructor(environment: Record<string, string | undefined>, options: Options = {}) {
    const { clients = {}, saved = new SavedKeys(null), offered = providers } = options;
    super(
      offered.map(provider => {
        const { key, workspace }: Partial<OnlineProvider['environment']> = provider.local ? {} : provider.environment;
        const auth = { key: (key && environment[key]) || '', workspace: (workspace && environment[workspace]) || '' };
        return {
          provider,
          client: clients[provider.id] ?? provider.connect(),
          auth,
          source: auth.key ? 'environment' : null,
          inEnvironment: !!auth.key,
          models: [],
          answers: false
        };
      })
    );
    this.saved = saved;
  }

  get configured() {
    return this.links.some(isConnected);
  }
  // All models that can be used with what is connected so far.
  get models(): ModelInfo[] {
    return this.links.flatMap(link => link.models);
  }
  summary(): ProviderSummary[] {
    return this.links.map(summaryOf);
  }
  // The model that each connected provider uses for simple work, unless the user chose one.
  smallModels(): Record<string, string> {
    return Object.fromEntries(
      this.links
        .filter(isConnected)
        .map(({ provider, models }) => [provider.id, smallModel(provider, models)])
        .filter(([, model]) => model)
    );
  }
  // Takes the saved keys, for the providers that have none yet.
  async openSaved(): Promise<void> {
    await this.saved.open();
    for (const link of this.links) {
      const auth = isConnected(link) || link.provider.local ? null : this.saved.of(link.provider.id);
      if (auth) Object.assign(link, { auth, source: 'safe' });
    }
  }
  // Takes the programs on this computer from Settings: the ones that the user connected, and how much room their models get. The limits of a
  // model depend on that room, so the models have to be loaded again.
  usePrograms({ localPorts, localRoom }: Pick<Settings, 'localPorts' | 'localRoom'>) {
    this.room = localRoom;
    for (const link of this.links.filter(({ provider }) => provider.local)) {
      const port: unknown = isObject(localPorts) ? localPorts[link.provider.id] : undefined;
      link.auth = isPort(port) ? { ...noAuth, local: { port, room: localRoom } } : noAuth;
      if (!link.auth.local) link.models = [];
    }
  }
  async loadPrograms(): Promise<void> {
    await Promise.allSettled(this.links.filter(({ auth }) => auth.local).map(link => this.loadModels(link)));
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
  // does not answer does not keep the others waiting. The error says which one it was. A program on this computer that was not started yet is
  // no error.
  async load(): Promise<void> {
    const [results] = await Promise.all([
      Promise.allSettled(this.links.filter(({ auth }) => auth.key).map(link => this.loadModels(link))),
      this.loadPrograms()
    ]);
    const failed = results.flatMap(result => (result.status === 'rejected' ? [result.reason] : []));
    if (failed.length) throw failed[0];
  }
  // Tries a key, or a program on this computer, by asking for the models. Nothing changes until `use` is called, so a wrong key does not
  // replace a working one. `port` is what Settings has to remember about a program.
  async check(input: JsonObject): Promise<{ use: () => ModelInfo[]; port?: Record<string, number> }> {
    const link = this.find(input.provider);
    const { provider } = link;
    const auth = provider.local ? readPort(input, link, provider.local.port, this.room) : readKey(input, link);
    const models = await this.listModels(link, auth);
    return {
      ...(auth.local ? { port: { [provider.id]: auth.local.port } } : {}),
      use: () => {
        // A saved key with another workspace is not the saved one any more, until `remember` saves it.
        if (input.key || (link.source === 'safe' && auth.workspace !== link.auth.workspace)) link.source = 'memory';
        Object.assign(link, { auth, models, answers: true });
        return models;
      }
    };
  }
  disconnect(provider?: unknown) {
    Object.assign(this.find(provider), { auth: noAuth, source: null, models: [], answers: false });
  }

  // The model to start with at a provider that is connected (the first one, unless one is named). Empty when there is none at all.
  startingModel(id?: unknown): string {
    const link = id === undefined ? this.links.find(isConnected) : this.find(id);
    if (!link || !isConnected(link)) return '';
    const { provider, models } = link;
    const best = [provider.defaultModel, ...provider.modelIds].filter(Boolean).map(name => modelName(provider, name));
    const known = best.find(name => models.some(model => model.id === name));
    // Of the models on this computer, one that can also work on a project.
    return known ?? (models.find(({ tools }) => tools !== false) ?? models[0])?.id ?? best[0] ?? '';
  }

  // The page may leave the provider out as long as it knows only one.
  private find(id: unknown): Link {
    const link = id === undefined ? this.links[0] : this.links.find(item => item.provider.id === id);
    if (!link) throw fail('Unknown provider.');
    return link;
  }
}

function readKey(input: JsonObject, { auth, provider: { company } }: Link): Auth {
  const key = input.key || auth.key;
  const workspace = input.workspaceId ?? auth.workspace;
  if (!isText(key) || key.length < 10 || key.length > 500 || /\s/.test(key)) throw fail(`Enter a valid ${company} API key.`);
  if (!isText(workspace) || workspace.length > 200 || /[\r\n]/.test(workspace)) throw fail('Invalid workspace ID.');
  return { key, workspace };
}
const isPort = (value: unknown): value is number => isInteger(value) && value >= 1 && value <= 65535;
function readPort(input: JsonObject, { auth }: Link, usual: number, room: number): Auth {
  const port = input.port ?? auth.local?.port ?? usual;
  if (!isPort(port)) throw fail('Enter a port from 1 to 65535.');
  return { ...noAuth, local: { port, room } };
}
