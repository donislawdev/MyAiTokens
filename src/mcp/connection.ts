// An MCP server as a running program: requests go to its input and answers come from its output, one JSON text per line. The program is somebody
// else's, so everything it can do wrong ends here with a reason: it says nothing, writes rubbish, never stops writing, or is suddenly gone.
import type { ChildProcess } from 'node:child_process';
import os from 'node:os';
import { desktopEnvironment, launch, notFound, readText, watchEnd } from '../project/commands.ts';
import { nodeCommand } from '../project/runtime.ts';
import type { Command } from '../types.ts';
import { asObject, asText, counted, errorMessage, isInteger, isObject, type JsonObject } from '../values.ts';

// A picture of 15 MB, written as text, is the longest thing that can still be used.
const longestLine = 32e6;
// Programs like to greet or log on their output. That is passed over, up to this many lines.
const mostRubbish = 1000;
// Characters that wait because the program does not read them.
const mostUnread = 32e6;
const keptErrors = 4000;
// A shorter value is more likely a word or a number that shows up anyway than something to keep secret.
const shortestSecret = 6;
// How long a program gets to end by itself once its input is closed.
const patience = 2000;

// What the server answered instead of a result.
export class ServerError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor({ code, message, data }: JsonObject, hide: (text: string) => string) {
    super(hide(asText(message)).slice(0, 2000) || 'The server gave no reason.');
    this.code = isInteger(code) ? code : 0;
    this.data = data;
  }
}

// Cuts text that arrives in pieces into lines. `tooLong` is called once a line has more characters than `limit`.
export function lineReader(use: (line: string) => void, limit: number, tooLong: () => void) {
  let pieces: string[] = [];
  let length = 0;
  const add = (piece: string) => {
    pieces.push(piece);
    length += piece.length;
  };
  return (text: string) => {
    let start = 0;
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n', start)) {
      add(text.slice(start, end));
      const line = pieces.join('');
      pieces = [];
      length = 0;
      start = end + 1;
      use(line);
    }
    add(text.slice(start));
    if (length > limit) {
      pieces = [];
      length = 0;
      tooLong();
    }
  };
}
// The messages in a line. Servers of one older version may put several into a list. Null when it is not a message at all.
export function readMessages(line: string): JsonObject[] | null {
  try {
    const value: unknown = JSON.parse(line);
    const messages = Array.isArray(value) ? value : [value];
    return messages.length && messages.every(isObject) ? messages : null;
  } catch {
    return null;
  }
}

interface Waiting {
  resolve: (result: JsonObject) => void;
  reject: (error: Error) => void;
}
interface RequestOptions {
  // In milliseconds.
  timeout: number;
  signal?: AbortSignal;
}
interface ConnectionOptions {
  command: Command;
  // Values that this server needs, such as its own access token.
  secrets?: Record<string, string>;
  // The server says that it has other tools now.
  onChange?: () => void;
}

export class ServerConnection {
  // Set once the server turned out to be one of the older kind, which may ask questions of its own and has to get an answer.
  answersRequests = false;
  // Settles when the program is over, with the reason.
  readonly over: Promise<Error>;
  private reason: Error | null = null;
  private readonly child: ChildProcess;
  private readonly ending: ReturnType<typeof watchEnd>;
  private readonly waiting = new Map<number, Waiting>();
  private readonly secrets: [string, string][];
  private readonly onChange: () => void;
  private last = 0;
  private rubbish = 0;
  private errors = '';

  constructor({ command, secrets = {}, onChange = () => {} }: ConnectionOptions) {
    this.onChange = onChange;
    // The longest first, because one can be the beginning of another.
    const long = Object.entries(secrets).filter(([, value]) => value.length >= shortestSecret);
    this.secrets = long.sort(([, a], [, b]) => b.length - a.length);
    const { executable, args } = nodeCommand(command);
    try {
      // The home folder, and never a project: npx starts what it finds in the folder where it is, before it looks anywhere else.
      this.child = launch(executable, args, {
        cwd: os.homedir(),
        env: { ...desktopEnvironment(), ...secrets },
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (error) {
      throw notFound(error, command.executable);
    }
    let settle: (reason: Error) => void = () => {};
    this.over = new Promise(resolve => {
      settle = resolve;
    });
    const end = (why?: Error) => {
      this.reason ??= why ?? new Error(this.howItEnded());
      for (const { reject } of this.waiting.values()) reject(this.reason);
      this.waiting.clear();
      settle(this.reason);
    };
    this.ending = watchEnd(this.child, end);
    this.child.on('close', () => end());
    this.child.on('error', error => {
      // A program that never started has no end of its own.
      if (this.child.pid === undefined) end(new Error(errorMessage(notFound(error, command.executable))));
    });
    const { stdin, stdout, stderr } = this.child;
    stdin?.on('error', () => {}); // It ended without reading everything. That is told when its end is known.
    const read = lineReader(
      line => this.read(line),
      longestLine,
      () => this.fail(`It wrote a line of more than ${longestLine / 1e6} MB.`)
    );
    if (stdout) {
      readText(stdout, text => {
        this.ending.heard();
        if (!this.reason) read(text);
      });
    }
    if (stderr) {
      readText(stderr, text => {
        this.errors = (this.errors + text).slice(-keptErrors);
      });
    }
  }

  get running() {
    return !this.reason;
  }
  // The text without the secret values of the server. What it writes can end up with a model or in a saved conversation.
  hide(text: string): string {
    return this.secrets.reduce((left, [name, value]) => left.replaceAll(value, `[${name}]`), text);
  }
  // The last things that the program wrote about itself, which is where most of them say what they miss.
  private lastWords(): string {
    const words = this.hide(this.errors).trim();
    return words ? ` Its last output:\n${words}` : '';
  }
  private howItEnded(): string {
    const { exitCode } = this.child;
    const how = exitCode === null ? '' : ` with exit code ${exitCode}`;
    return `The server has stopped${how}.${this.lastWords()}`;
  }
  // Something it did cannot be put right, so it is stopped.
  private fail(why: string) {
    if (this.reason) return;
    this.reason = new Error(`The server was stopped. ${why}${this.lastWords()}`);
    for (const { reject } of this.waiting.values()) reject(this.reason);
    this.waiting.clear();
    this.ending.stop();
  }

  private read(line: string) {
    if (this.reason || !line.trim()) return;
    const messages = readMessages(line);
    if (messages) for (const message of messages) this.receive(message);
    else if (++this.rubbish > mostRubbish) this.fail('It keeps writing lines that are not messages of the protocol.');
  }
  private receive(message: JsonObject) {
    if (typeof message.method === 'string') return this.hear(message.method, message.id);
    const request = isInteger(message.id) ? this.waiting.get(message.id) : undefined;
    // An answer that came too late, or to nothing.
    if (!request || !isInteger(message.id)) return;
    this.waiting.delete(message.id);
    if (isObject(message.result)) request.resolve(message.result);
    else request.reject(new ServerError(asObject(message.error), text => this.hide(text)));
  }
  // The server tells or asks something. This app offers it nothing, so the only question with an answer is whether it is still there.
  private hear(method: string, id: unknown) {
    if (method === 'notifications/tools/list_changed') this.onChange();
    if (id === undefined || id === null || !this.answersRequests) return;
    this.write(method === 'ping' ? { id, result: {} } : { id, error: { code: -32601, message: 'This client does not offer that.' } });
  }

  private write(message: JsonObject) {
    const { stdin } = this.child;
    if (this.reason || !stdin?.writable) return;
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    if (stdin.writableLength > mostUnread) this.fail('It does not read what the app sends.');
  }
  notify(method: string, params?: JsonObject) {
    this.write({ method, ...(params ? { params } : {}) });
  }
  request(method: string, params: JsonObject, { timeout, signal }: RequestOptions): Promise<JsonObject> {
    if (signal?.aborted) return Promise.reject(new Error('Stopped by the user.'));
    if (this.reason) return Promise.reject(this.reason);
    const id = ++this.last;
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stopped);
      };
      const giveUp = (reason: string) => {
        if (!this.waiting.delete(id)) return;
        done();
        this.notify('notifications/cancelled', { requestId: id, reason });
        reject(new Error(reason));
      };
      const stopped = () => giveUp('Stopped by the user.');
      const timer = setTimeout(() => giveUp(`The server did not answer within ${counted(Math.ceil(timeout / 1000), 'second')}.`), timeout);
      signal?.addEventListener('abort', stopped, { once: true });
      this.waiting.set(id, {
        resolve: result => {
          done();
          resolve(result);
        },
        reject: error => {
          done();
          reject(error);
        }
      });
      this.write({ id, method, params });
    });
  }

  // Lets the program end by itself first, so that it can save what it holds. Resolves when it is gone.
  async close(why = 'The server was stopped.'): Promise<void> {
    this.reason ??= new Error(why);
    for (const { reject } of this.waiting.values()) reject(this.reason);
    this.waiting.clear();
    this.child.stdin?.end();
    const timer = setTimeout(() => this.ending.stop(), patience);
    await this.over;
    clearTimeout(timer);
  }
}
