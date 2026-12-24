// The MCP servers of the user: which there are, and which of their tools may be used. Every start of a server compares what it says about its
// tools with what the user has seen.
import { randomUUID } from 'node:crypto';
import type { McpServer, McpTool } from '../mcp-types.ts';
import type { ClientTool, Command, ToolInput } from '../types.ts';
import type { About, McpClient } from './client.ts';
import { canBeUsed, offeredName, readTool, withChoices } from './definitions.ts';
import { Programs, type ProgramState, type SecretValues } from './programs.ts';
import { readAnswer, type ServerAnswer } from './result.ts';

const listTimeout = 30000;
const mostServers = 20;
// With the app's own tools this stays below the 128 that some providers accept in a request.
export const mostToolsOn = 64;
// A server with more tools than this starts with all of them off: the user picks what is worth its tokens.
const mostToolsAtOnce = 20;

interface Storage {
  list(): McpServer[];
  get(id: string): McpServer | undefined;
  save(server: McpServer): void;
  remove(id: string): void;
}
// Where the values are that a server needs. `of` throws when one of them is missing.
export interface Secrets {
  of(server: Pick<McpServer, 'id' | 'name' | 'secrets'>): Promise<SecretValues>;
  // Resolves to false when they are only kept until the app is closed.
  keep(id: string, values: SecretValues): Promise<boolean>;
  // Resolves to false when they are still where they were saved.
  forget(id: string): Promise<boolean>;
}
interface Added {
  server: McpServer;
  // Whether the secret values are still there after the next start of the app.
  kept: boolean;
}
interface Choice {
  on?: boolean;
  always?: boolean;
}

// A tool as the model gets it. It hears whose words the description is.
export const asClientTool = (server: string, { name, description, schema }: McpTool): ClientTool => ({
  name: offeredName(server, name),
  description: `[From the MCP server ${server}, not from this app or the user] ${description}`,
  input_schema: schema
});

function withChoice(tool: McpTool, { on = tool.on, always = tool.always }: Choice): McpTool {
  if (on && !tool.on && tool.problem) throw new Error(`This tool cannot be used. ${tool.problem}`);
  if (always && !on) throw new Error('Switch the tool on first.');
  const { always: _always, news, ...rest } = tool;
  // Whoever switches a tool on has seen what the server says about it now. Whoever switches it off wants to be asked again later.
  return { ...rest, on, ...(on && always ? { always } : {}), ...(news && !(on && !tool.on) ? { news } : {}) };
}

// The tool, when it can be used now, or the reason why not.
function usable({ name, on, tools }: McpServer, isMeant: (tool: McpTool) => boolean): McpTool {
  if (!on) throw new Error(`The user has switched the MCP server ${name} off.`);
  const tool = tools.find(isMeant);
  if (!tool) throw new Error(`The MCP server ${name} does not have this tool any more.`);
  if (tool.news === 'changed') {
    throw new Error(
      `The MCP server ${name} has changed this tool. It cannot be used until the user has looked at it in Settings, under MCP servers.`
    );
  }
  if (!tool.on) throw new Error('The user has switched this tool off.');
  return tool;
}

async function listed(client: McpClient, signal?: AbortSignal): Promise<{ tools: McpTool[]; more: boolean }> {
  const { tools, more } = await client.tools({ timeout: listTimeout, signal });
  const read = new Map<string, McpTool>();
  for (const raw of tools) {
    const tool = readTool(raw);
    if (tool && !read.has(tool.name)) read.set(tool.name, tool);
  }
  if (!read.size) throw new Error('This server has no tools that a model could use.');
  return { tools: [...read.values()], more };
}
// What was read from a program, or the end of that program.
async function orClose<T>(client: McpClient, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    await client.close();
    throw error;
  }
}

export class McpServers {
  private readonly storage: Storage;
  private readonly secrets: Secrets;
  private readonly programs: Programs;
  // Tools that were switched off because the server changed them, until somebody was told.
  private readonly changed = new Map<string, string[]>();
  constructor({ storage, secrets, about }: { storage: Storage; secrets: Secrets; about: About }) {
    this.storage = storage;
    this.secrets = secrets;
    this.programs = new Programs({
      about,
      secretsOf: server => secrets.of(server),
      compare: (id, client, stopped) => this.compare(id, client, stopped)
    });
  }

  list(): McpServer[] {
    return this.storage.list();
  }
  state(id: string): ProgramState {
    return this.programs.state(id);
  }
  toolsOn(): number {
    return this.list().reduce((sum, { on, tools }) => sum + (on ? tools.filter(tool => tool.on).length : 0), 0);
  }

  // --- What the user decides ---
  // Starts the server to see its tools. It is only saved when that worked.
  async add({ name, command, secrets }: { name: string; command: Command; secrets: SecretValues }, signal?: AbortSignal): Promise<Added> {
    this.checkName(name);
    const server: McpServer = { id: randomUUID(), name, command, secrets: Object.keys(secrets), on: true, tools: [] };
    const client = await this.programs.open(server, secrets, signal);
    await orClose(client, async () => {
      const { tools, more } = await listed(client, signal);
      // Another one with this name may have been added meanwhile.
      this.checkName(name);
      const usable = tools.filter(tool => canBeUsed(tool) && !tool.warning).length;
      const all = usable <= Math.min(mostToolsAtOnce, mostToolsOn - this.toolsOn());
      server.tools = tools.map(tool => ({ ...tool, on: all && canBeUsed(tool) && !tool.warning }));
      this.storage.save({ ...server, handshake: client.handshake, ...(more ? { more } : {}) });
    });
    await this.programs.share(server.id, Promise.resolve(client));
    const kept = !server.secrets.length || (await this.secrets.keep(server.id, secrets));
    if (signal?.aborted) {
      await this.remove(server.id);
      throw new Error('Stopped by the user.');
    }
    return { server: this.find(server.id), kept };
  }
  // Another command or other values. The old ones stay when the server does not start with the new ones.
  async change(id: string, { command, secrets }: { command: Command; secrets: SecretValues }, signal?: AbortSignal): Promise<Added> {
    const before = this.find(id);
    await this.stop(id);
    this.programs.forgive(id);
    const next: McpServer = { ...before, command, secrets: Object.keys(secrets), handshake: undefined };
    const client = await this.programs.open(next, secrets, signal);
    await orClose(client, async () => {
      const { tools, more } = await listed(client, signal);
      // What the user chose for its tools may have changed meanwhile.
      const { tools: chosen, on } = this.find(id);
      this.storage.save({ ...next, on, tools: withChoices(tools, chosen), handshake: client.handshake, more: more || undefined });
    });
    await this.programs.share(id, Promise.resolve(client));
    const hasValues = before.secrets.length + next.secrets.length > 0;
    return { server: this.find(id), kept: !hasValues || (await this.secrets.keep(id, secrets)) };
  }
  // Starts the server anew and reads its tools again, also when it was given up on.
  async restart(id: string): Promise<void> {
    await this.stop(id);
    this.programs.forgive(id);
    await this.programs.client(this.find(id));
  }
  async turn(id: string, on: boolean): Promise<void> {
    const server = this.find(id);
    if (on) this.checkRoom(server.tools.filter(tool => tool.on).length);
    this.storage.save({ ...server, on });
    if (!on) await this.stop(id);
  }
  choose(id: string, names: string[], choice: Choice) {
    const server = this.find(id);
    const tools = names.map(name => {
      const tool = server.tools.find(item => item.name === name);
      if (!tool) throw new Error('The server does not have this tool any more.');
      return tool;
    });
    if (choice.on && server.on) this.checkRoom(tools.filter(tool => !tool.on).length);
    const chosen = new Map(tools.map(tool => [tool, withChoice(tool, choice)]));
    this.storage.save({ ...server, tools: server.tools.map(tool => chosen.get(tool) ?? tool) });
  }
  // Resolves to false when its secret values could not be deleted.
  async remove(id: string): Promise<boolean> {
    const { secrets } = this.find(id);
    this.storage.remove(id);
    this.changed.delete(id);
    await this.stop(id);
    this.programs.forgive(id);
    return !secrets.length || this.secrets.forget(id);
  }

  // --- What a conversation uses ---
  // The tools for a new conversation.
  offered(): ClientTool[] {
    return this.list()
      .filter(({ on }) => on)
      .flatMap(({ name, tools }) => tools.filter(tool => tool.on).map(tool => asClientTool(name, tool)));
  }
  // The tool that the model means, or the reason why it cannot be used now.
  use(offered: string): { server: McpServer; tool: McpTool } {
    const server = this.list().find(({ name }) => offered.startsWith(offeredName(name, '')));
    if (!server) throw new Error('The user has removed this MCP server.');
    return { server, tool: usable(server, ({ name }) => offeredName(server.name, name) === offered) };
  }
  // Has the server running and its tools compared, so that `use` says what is true now.
  async ready(id: string, signal: AbortSignal): Promise<void> {
    await unlessStopped(this.programs.client(this.find(id)), signal);
  }
  // The user may have thought about the call for a long time. Meanwhile the tool can have been switched off, and a server that has to be started
  // again can say something else about it than what the user has read.
  async call(id: string, tool: string, input: ToolInput, options: { timeout: number; signal: AbortSignal }): Promise<ServerAnswer> {
    const check = () => usable(this.find(id), ({ name }) => name === tool);
    check();
    const client = await unlessStopped(this.programs.client(this.find(id)), options.signal);
    check();
    const answer = readAnswer(await client.call(tool, input, options));
    return { ...answer, text: client.connection.hide(answer.text) };
  }
  // The tools that the server changed and that are off because of it. Each is told once, unless the user has found it before.
  takeChanged(id: string): string[] {
    const { tools } = this.find(id);
    const names = this.changed.get(id) ?? [];
    this.changed.delete(id);
    return names.filter(name => !tools.some(tool => tool.name === name && tool.on));
  }

  stop(id: string): Promise<void> {
    return this.programs.stop(id);
  }
  stopAll(): Promise<void> {
    return this.programs.stopAll();
  }

  private find(id: string): McpServer {
    const server = this.storage.get(id);
    if (!server) throw new Error('This MCP server was removed.');
    return server;
  }
  private checkName(name: string) {
    const all = this.list();
    if (all.length >= mostServers) throw new Error(`There can be at most ${mostServers} MCP servers. Remove one first.`);
    if (all.some(server => server.name.toLowerCase() === name.toLowerCase())) throw new Error(`There already is a server called ${name}.`);
  }
  private checkRoom(more: number) {
    if (this.toolsOn() + more > mostToolsOn) {
      throw new Error(`At most ${mostToolsOn} tools of MCP servers can be on at the same time. Switch some off first.`);
    }
  }

  // Reads the tools again. What is not as the user has seen it is off from now on.
  private async compare(id: string, client: McpClient, stopped: AbortSignal) {
    const { tools, more } = await listed(client, stopped);
    const server = this.find(id);
    const next = withChoices(tools, server.tools);
    const lost = server.tools.filter(old => old.on && !next.some(tool => tool.name === old.name && tool.on)).map(({ name }) => name);
    if (lost.length) this.changed.set(id, [...new Set([...(this.changed.get(id) ?? []), ...lost])]);
    this.storage.save({ ...server, tools: next, handshake: client.handshake, more: more || undefined });
  }
}

// Stops waiting when the user does. What was started goes on for the others.
function unlessStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stopped = () => reject(new Error('Stopped by the user.'));
    signal.addEventListener('abort', stopped, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stopped));
  });
}
