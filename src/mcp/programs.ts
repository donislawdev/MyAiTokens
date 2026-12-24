// The programs behind the MCP servers. One runs for a server at most, starts with the first call, and is shared by all conversations.
import type { McpServer } from '../mcp-types.ts';
import { errorMessage } from '../values.ts';
import { McpClient, type About } from './client.ts';
import { ServerConnection } from './connection.ts';

// npx downloads a server before it starts for the first time.
const startTimeout = 120000;
// A server that keeps stopping is not started again and again.
const mostStarts = 3;
const startsWithin = 5 * 60000;

export type SecretValues = Record<string, string>;
interface Program {
  client: Promise<McpClient>;
  // Ends the start, and reading the tools, when that is still going on.
  starting: AbortController;
  ready: boolean;
  // The server said that it has other tools now.
  stale: boolean;
}
export interface ProgramState {
  state: 'stopped' | 'starting' | 'running';
  // Why it stopped, or did not start.
  problem?: string;
}
interface Options {
  about: About;
  secretsOf: (server: McpServer) => Promise<SecretValues>;
  // Reads what the server says about its tools now. It is called after every start, before anybody can use the program.
  compare: (id: string, client: McpClient, signal: AbortSignal) => Promise<void>;
}

export class Programs {
  private readonly options: Options;
  private readonly programs = new Map<string, Program>();
  private readonly starts = new Map<string, number[]>();
  private readonly problems = new Map<string, string>();
  // Everything that runs, also what is only being tried out.
  private readonly connections = new Set<ServerConnection>();
  private readonly closing = new AbortController();
  constructor(options: Options) {
    this.options = options;
  }

  state(id: string): ProgramState {
    const program = this.programs.get(id);
    const problem = this.problems.get(id);
    const running = program?.ready ? 'running' : 'starting';
    return { state: program ? running : 'stopped', ...(problem ? { problem } : {}) };
  }
  // Starts a program for a server that is not saved yet, or not like this. `share` gives it to the conversations.
  open({ id, command, handshake }: McpServer, secrets: SecretValues, signal?: AbortSignal): Promise<McpClient> {
    return McpClient.open({
      start: () => {
        const connection = new ServerConnection({
          command,
          secrets,
          onChange: () => {
            const program = this.programs.get(id);
            if (program) program.stale = true;
          }
        });
        this.connections.add(connection);
        void connection.over.then(() => this.connections.delete(connection));
        return connection;
      },
      about: this.options.about,
      handshake,
      timeout: startTimeout,
      signal: signal ? AbortSignal.any([signal, this.closing.signal]) : this.closing.signal
    });
  }
  // The running program of a server. Whoever asks while it starts waits for the same one.
  client(server: McpServer): Promise<McpClient> {
    const running = this.programs.get(server.id);
    if (!running) {
      const refused = this.refusal(server);
      if (refused) return Promise.reject(refused);
      const starting = new AbortController();
      void this.share(server.id, this.start(server, starting.signal), starting);
      return this.latest(server.id);
    }
    if (running.stale) {
      running.stale = false;
      // A server that cannot say any more which tools it has is ended, and started again by the next call.
      running.client = running.client.then(client => this.compared(server.id, client, running.starting.signal));
      running.client.catch(() => {});
    }
    return this.latest(server.id);
  }
  share(id: string, client: Promise<McpClient>, starting = new AbortController()): Promise<McpClient> {
    // Another one that a conversation has started meanwhile, with the command as it was.
    void this.stop(id);
    const program: Program = { client, starting, ready: false, stale: false };
    // One that the app has stopped is not listed any more, and its end is no problem.
    const gone = (reason: unknown) => {
      if (this.programs.get(id) !== program) return;
      this.programs.delete(id);
      this.problems.set(id, errorMessage(reason));
    };
    this.programs.set(id, program);
    client.then(({ connection }) => {
      // What another one has replaced meanwhile says nothing about the server any more.
      if (this.programs.get(id) !== program) return;
      program.ready = true;
      this.problems.delete(id);
      void connection.over.then(gone);
    }, gone);
    return client;
  }
  // The user wants it to run, whatever happened before.
  forgive(id: string) {
    this.starts.delete(id);
    this.problems.delete(id);
  }
  async stop(id: string): Promise<void> {
    const program = this.programs.get(id);
    if (!program) return;
    this.programs.delete(id);
    program.starting.abort();
    const client = await program.client.catch(() => null);
    await client?.close();
  }
  // For good: nothing starts any more.
  async stopAll(): Promise<void> {
    this.closing.abort();
    this.programs.clear();
    await Promise.all([...this.connections].map(connection => connection.close()));
  }

  // Whoever waits for a program that another one replaces meanwhile gets the other one.
  private async latest(id: string): Promise<McpClient> {
    const program = this.programs.get(id);
    try {
      if (!program) throw new Error('The server was stopped.');
      return await program.client;
    } catch (error) {
      const now = this.programs.get(id);
      if (!now || now === program) throw error;
      return this.latest(id);
    }
  }
  private lately(id: string): number[] {
    return (this.starts.get(id) ?? []).filter(time => Date.now() - time < startsWithin);
  }
  // Why a server is not started again now. What stopped it stays its problem, which Settings shows.
  private refusal({ id, name }: McpServer): Error | null {
    if (this.lately(id).length < mostStarts) return null;
    const why = this.problems.get(id) ?? '';
    return new Error(
      `The MCP server ${name} has stopped too often. The user can start it again in Settings, under MCP servers. ${why}`.trim()
    );
  }
  private async start(server: McpServer, signal: AbortSignal): Promise<McpClient> {
    this.starts.set(server.id, [...this.lately(server.id), Date.now()]);
    return this.compared(server.id, await this.open(server, await this.options.secretsOf(server), signal), signal);
  }
  private async compared(id: string, client: McpClient, signal: AbortSignal): Promise<McpClient> {
    try {
      await this.options.compare(id, client, signal);
      return client;
    } catch (error) {
      await client.close(errorMessage(error));
      throw error;
    }
  }
}
