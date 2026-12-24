// The keys that the user wants to have again after the next start, and the secret values of MCP servers. They are in the safe of the system,
// never in the database.
import { NoSafe, type KeySafe } from './key-safe.ts';
import type { SafeState, SavedKeysSummary } from '../page-data.ts';
import type { Auth } from '../types.ts';
import { asObject, isText, type JsonObject } from '../values.ts';

// Beside the providers, in a name that none of them can have.
const serverName = (id: string) => `mcp:${id}`;

interface Rules {
  isSaved: () => boolean;
  // Whether a safe that cannot be read may be written anew.
  mayReplace: boolean;
}

export class SavedKeys {
  private readonly safe: KeySafe | null;
  // As they were saved. A provider that only a newer version of the app knows keeps its key.
  private keys: JsonObject = {};
  private state: SafeState = 'none';
  // Reading and changes run one after another, because all keys are one text.
  private last: Promise<unknown> = Promise.resolve();
  constructor(safe: KeySafe | null) {
    this.safe = safe;
  }
  summary(): SavedKeysSummary {
    return { kind: this.safe?.kind ?? null, state: this.state };
  }

  open(): Promise<void> {
    return this.inTurn(() => this.read());
  }
  of(provider: string): Auth | null {
    const { key, workspace } = asObject(Object.hasOwn(this.keys, provider) ? this.keys[provider] : null);
    return isText(key) && key ? { key, workspace: isText(workspace) ? workspace : '' } : null;
  }
  // Saves a key, or forgets it when there is none. Resolves to false when that did not work.
  keep(provider: string, auth: Auth | null): Promise<boolean> {
    const isSaved = () => {
      const saved = this.of(provider);
      return auth?.key === saved?.key && auth?.workspace === saved?.workspace;
    };
    // What still cannot be read is replaced, which the page says before.
    return this.save(provider, auth && { key: auth.key, workspace: auth.workspace }, { isSaved, mayReplace: true });
  }
  // The secret values of an MCP server, by their names.
  valuesOf(id: string): Promise<Record<string, string>> {
    return this.inTurn(async () => {
      if (this.state === 'unreadable') await this.read();
      const values = Object.entries(asObject(this.keys[serverName(id)]));
      return Object.fromEntries(values.filter((entry): entry is [string, string] => isText(entry[1])));
    });
  }
  // What cannot be read is left alone here: the keys of all providers can be in it.
  keepValues(id: string, values: Record<string, string> | null): Promise<boolean> {
    const isSaved = () => !values && !Object.hasOwn(this.keys, serverName(id));
    return this.save(serverName(id), values, { isSaved, mayReplace: false });
  }
  private save(name: string, entry: JsonObject | null, { isSaved, mayReplace }: Rules): Promise<boolean> {
    return this.inTurn(async () => {
      // Somebody may have unlocked it since.
      if (this.state === 'unreadable') await this.read();
      if (this.state === 'ready' && isSaved()) return true;
      if (!this.safe || this.state === 'none') return !entry;
      if (this.state === 'unreadable' && !mayReplace) return false;
      const { [name]: _old, ...others } = this.keys;
      const next = entry ? { ...others, [name]: entry } : others;
      try {
        await this.safe.write(Object.keys(next).length ? JSON.stringify({ version: 1, keys: next }) : '');
      } catch {
        return false;
      }
      this.keys = next;
      this.state = 'ready';
      return true;
    });
  }

  private async read(): Promise<void> {
    if (!this.safe) return;
    this.state = 'opening';
    try {
      const text = await this.safe.read();
      const content: unknown = text === null ? { keys: {} } : JSON.parse(text);
      const { keys } = asObject(content);
      if (!keys || typeof keys !== 'object') throw new Error('This is not a list of keys.');
      this.keys = asObject(keys);
      this.state = 'ready';
    } catch (error) {
      this.keys = {};
      this.state = error instanceof NoSafe ? 'none' : 'unreadable';
    }
  }
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.last.then(work);
    this.last = result.catch(() => {});
    return result;
  }
}
