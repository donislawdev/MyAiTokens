// The secret values that MCP servers need, such as an access token. They are kept with the saved keys, in the safe of the system. Without one
// they are only known until the app is closed.
import type { SecretValues } from '../mcp/programs.ts';
import type { Secrets } from '../mcp/servers.ts';
import type { McpServer } from '../mcp-types.ts';
import { fail } from './http.ts';
import type { SavedKeys } from './saved-keys.ts';

export class ServerSecrets implements Secrets {
  private readonly saved: SavedKeys;
  private readonly known = new Map<string, SecretValues>();
  constructor(saved: SavedKeys) {
    this.saved = saved;
  }
  // What was entered, with the known value in place of an empty one.
  async fill(id: string, entered: SecretValues): Promise<SecretValues> {
    const values = this.known.get(id) ?? (await this.saved.valuesOf(id));
    return Object.fromEntries(
      Object.entries(entered).map(([name, value]) => {
        const known = value || (Object.hasOwn(values, name) ? values[name] : '');
        if (!known) throw fail(`Enter the value of ${name}.`);
        return [name, known];
      })
    );
  }
  async of({ id, name, secrets }: Pick<McpServer, 'id' | 'name' | 'secrets'>): Promise<SecretValues> {
    if (!secrets.length) return {};
    const values = this.known.get(id) ?? (await this.saved.valuesOf(id));
    const missing = secrets.filter(secret => !Object.hasOwn(values, secret));
    if (missing.length) {
      throw new Error(`The MCP server ${name} needs these values again: ${missing.join(', ')}. Enter them in Settings, under MCP servers.`);
    }
    return Object.fromEntries(secrets.map(secret => [secret, values[secret]]));
  }
  keep(id: string, values: SecretValues): Promise<boolean> {
    const some = Object.keys(values).length > 0;
    if (some) this.known.set(id, values);
    else this.known.delete(id);
    return this.saved.keepValues(id, some ? values : null);
  }
  forget(id: string): Promise<boolean> {
    this.known.delete(id);
    return this.saved.keepValues(id, null);
  }
}
